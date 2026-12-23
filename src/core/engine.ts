// Headless orchestrator engine (0 React, 0 OpenTUI): owns state transitions, turn buffering,
// folder-level edit serialization, delegation claims, queues/steers, persistence, and clean shutdown.
import type { Database } from "bun:sqlite";
import { bufferEvents } from "../agents/buffer";
import type { TaskHost, TaskState } from "../agents/mcp/habi-server";
import {
  sessionTitle,
  type Agent,
  type AgentEvent,
  type AgentId,
  type Attachment,
  type FormAnswer,
  type SavedSession,
  type TaskStatus,
} from "../agents/types";
import { handoffText } from "../state/handoff";
import { reducer } from "../state/reducer";
import { taskReport } from "../state/tasks";
import {
  operationEnded,
  type Action,
  type AppState,
  type Thread,
} from "../state/types";
import { saveState } from "./db";
import {
  attachmentOf,
  branchLabel,
  goneText,
  locate,
  observed,
  placeOf,
  realPath,
  savedPath,
} from "../workspace/context";
import { worktreeOf } from "../workspace/worktree";
import { isEnabled, saveSettings, type Settings } from "./settings";

export type EngineActions = {
  dispatch: (action: Action) => void;
  /** user-message, then agent.prompt through bufferEvents. false if the thread cannot take a prompt now. */
  send: (
    threadId: string,
    text: string,
    images?: Attachment[],
    id?: string,
  ) => boolean; // id: the command's, kept in the message
  cancel: (threadId: string) => void;
  /** Adds the prompt to the thread's queue; it is sent when a turn ends with "end" (SPEC-v1 step 12). */
  queue: (threadId: string, text: string) => void;
  /** Puts the prompt into the running turn (SPEC-v1 step 13). If the agent does not take it: queued while a turn runs, else sent. */
  steer: (threadId: string, text: string) => void;
  /** Takes a queued prompt out and sends it: at once when idle, else it cancels the turn and sends it after. */
  sendNow: (threadId: string, index: number) => void;
  /** Takes a queued prompt out and steers it; not taken: back to the front of the queue, or sent when idle. */
  steerQueued: (threadId: string, index: number) => void;
  /** Cancels the thread's turn if one runs or waits, then thread-delete. Later events for it change nothing. */
  deleteThread: (threadId: string) => void;
  /** Plan mode on or off; does nothing for an agent without a plan mode (T3 Code: never fake a mode). */
  togglePlan: (threadId: string) => void;
  /** Applies new settings and saves them to the settings file. */
  changeSettings: (settings: Settings) => void;
  /** agent.respond, then approval-resolved. Returns false if no matching approval is open. */
  respond: (
    threadId: string,
    optionId: string,
    answer?: FormAnswer,
    expectedRequestId?: string,
  ) => boolean; // answer: a questionnaire's
  /** Opens an earlier agent session in a new thread with its history (SPEC-phase2 step 13); the thread is selected. */
  openSession: (
    projectId: string,
    agentId: AgentId,
    session: SavedSession,
    threadId?: string,
    at?: { workspaceId?: string; subdir?: string }, // where it works; none = the project's folder
  ) => void;
  /** The single exit path: flushes the buffers, saves state, stops every agent, calls onQuit. */
  quit: () => Promise<void>;
};

export type Engine = EngineActions & {
  getState: () => AppState;
  /** Subscribe to state or agent capability changes. Returns the unsubscribe function. */
  subscribe: (listener: () => void) => () => void;
  /** Opens the active thread's session without a prompt so / commands and models arrive early. */
  openActive: () => void;
  /** Opens a specific thread's session without a prompt (used by the background service). */
  openThread: (threadId: string) => void;
  /** True while any turn is running/waiting or one waits for its checkout. */
  hasActiveTurns: () => boolean;
  /** dispatch, but saved first: throws, and changes nothing, when it cannot be saved. */
  commit: (action: Action) => void;
  /** Why no agent can work in the thread's folder now; undefined: one can. */
  whyNotHere: (threadId: string) => string | undefined;
  /** Gives the thread the workspace its folder is in, if it has none yet. */
  attach: (threadId: string) => void;
  /** Reads the checkout's branch again. own: a turn of habi just ran there, so a switch is not someone else's. */
  observe: (workspaceId: string, own?: boolean) => void;
  /** Threads with a turn that runs in this checkout. */
  turnsIn: (root: string) => string[];
  /** Keeps every turn out of the checkout until the returned function is called. Null: a turn runs there. */
  hold: (root: string) => (() => void) | null;
  /** True while a turn of this agent runs or waits, or it opens an earlier session. */
  agentBusy: (id: AgentId) => boolean;
  addAgent: (agent: Agent) => void;
  /** Disposes the agent; the caller has checked that no thread uses it. */
  removeAgent: (id: AgentId) => void;
  /** Detaches agent onChange listeners (called when a UI provider unmounts). */
  detach: () => void;
};

export type EngineOptions = {
  agents: Agent[];
  initialState: AppState;
  tasks?: TaskHost;
  settingsPath?: string | null;
  db?: Database | null;
  /** Called synchronously after every state-changing action (used by ServiceCore to sequence and broadcast events). */
  onAction?: (action: Action) => void;
  /** Called whenever a turn starts or finishes (used by ServiceCore for idle grace shutdown). */
  onTurnChange?: () => void;
  /** Called when the agents, or what they offer (commands, models, limits), change. */
  onAgentsChange?: () => void;
  /** Called for background thread notifications (e.g. OSC 9/777 in the TUI). */
  onNotify?: (message: string) => void;
  /** Called at the end of quit() after buffers flush, db closes, and agents dispose. */
  onQuit?: () => void;
  quitTimeoutMs?: number;
};

export function createEngine(options: EngineOptions): Engine {
  const {
    agents,
    tasks,
    settingsPath = null,
    db = null,
    onAction,
    onTurnChange,
    onAgentsChange,
    onNotify,
    onQuit,
    quitTimeoutMs = 2000,
  } = options;

  let state = options.initialState;
  let savedState = state;
  let lastOpenedThreadId: string | null = null;
  const listeners = new Set<() => void>();
  const emitChange = () => listeners.forEach((l) => l());

  // One buffer per running turn. Also marks the turn live before subscribers re-render.
  const turns = new Map<string, ReturnType<typeof bufferEvents>>();
  // Settings writes run sequentially so a fast second change can never be overwritten by the first.
  let saving = Promise.resolve();
  // Thread id → prompt that Send now sends once the cancelled turn finishes.
  const afterCancel = new Map<string, string>();
  // Steers the agent has not answered yet: in no queue and no history, so quit puts them back.
  const steering = new Set<{ threadId: string; text: string }>();
  let quitting = false;
  // Session id → thread, set as the event arrives (before a UI render).
  const sessionThreads = new Map<string, string>();
  // Task id → a waiting tool call (wait, cancel_task) that claims the child's result instead of waking the parent.
  const claims = new Map<string, (state: TaskState | null) => void>();
  // One editing turn per folder (SPEC-v2 step 10): thread id → folder, plus waiting edit children in FIFO order.
  const editing = new Map<string, string>();
  // Without a prompt: the thread's queue has it, so a prompt that waits is saved and shown there.
  let forFolder: { thread: Thread; prompt?: string }[] = [];
  const held = new Set<string>(); // checkouts git is changing now

  const persist = (prev: AppState, next: AppState) => {
    if (!db || prev === next) return;
    try {
      saveState(db, prev, next);
      savedState = next;
    } catch (error) {
      console.error("habi: could not save the threads", error);
    }
  };

  const openThread = (threadId: string) => {
    const thread = state.threads.find((t) => t.id === threadId);
    const agent = agents.find((a) => a.id === thread?.agentId);
    if (!thread || !agent || turns.has(thread.id)) return;
    attach(thread.id);
    const { cwd, error } = whereIs(thread.id);
    if (error) return; // the conversation stays readable; a send says why it cannot go on
    void agent.open?.({
      threadId: thread.id,
      cwd,
      permission: thread.permission,
      plan: thread.plan,
      sessionId: thread.sessionId,
      model: thread.model,
      effort: thread.effort,
      tools: !thread.parentId,
    });
  };

  const openActive = () => {
    const activeId = state.activeThreadId;
    if (!activeId || activeId === lastOpenedThreadId) return;
    lastOpenedThreadId = activeId;
    openThread(activeId);
  };

  const dispatch = (action: Action) => {
    const next = reducer(state, action);
    if (next === state) return;
    const prevSaved = savedState;
    const prevActive = state.activeThreadId;
    state = next;
    persist(prevSaved, state);
    onAction?.(action);
    if (state.activeThreadId !== prevActive) openActive();
    emitChange();
  };

  const commit = (action: Action) => {
    const next = reducer(state, action);
    if (next === state) return;
    if (db) {
      saveState(db, savedState, next);
      savedState = next;
    }
    state = next;
    onAction?.(action);
    emitChange();
  };

  // Subscribe to agent command/model/limit updates; shallow-clone state so selectors re-read agent getters.
  const agentUnsubs = new Map<AgentId, (() => void) | undefined>();
  const agentChanged = () => {
    state = { ...state };
    onAgentsChange?.();
    emitChange();
  };
  const watch = (agent: Agent) =>
    agentUnsubs.set(agent.id, agent.onChange?.(agentChanged));
  agents.forEach(watch);

  const find = (threadId: string) => {
    const thread = state.threads.find((t) => t.id === threadId);
    return { thread, agent: agents.find((a) => a.id === thread?.agentId) };
  };

  const notify = (threadId: string, events: AgentEvent[]) => {
    if (!onNotify) return;
    const { activeThreadId, route, settings, threads } = state;
    if (threadId === activeThreadId && route.name === "main") return;
    const title = threads.find((t) => t.id === threadId)?.title ?? "A thread";
    for (const e of events) {
      const message =
        e.type === "approval-request" && settings.notifyApprovals
          ? `${title} needs approval`
          : e.type === "done" && e.reason === "end" && settings.notifyTurnEnd
            ? `${title} finished`
            : e.type === "error" && settings.notifyTurnEnd
              ? `${title} failed`
              : null;
      if (message) onNotify(message);
    }
  };

  const attach = (threadId: string, added?: Thread) => {
    const thread = find(threadId).thread ?? added;
    const path =
      thread && !thread.workspaceId && savedPath(state.projects, thread);
    if (!path) return;
    const { workspace, repository, subdir } = attachmentOf(state, path);
    dispatch({
      type: "workspace-put",
      workspaces: [workspace],
      ...(repository ? { repositories: [repository] } : {}),
      attach: [{ threadId, workspaceId: workspace.id, subdir }],
    });
  };

  const observe = (workspaceId: string, own = false) => {
    const known = state.workspaces.find((w) => w.id === workspaceId);
    if (
      !known ||
      known.state === "removed" ||
      known.state === "needs-attention"
    )
      return;
    const at = locate(known.root);
    const same =
      at.root === known.root &&
      (known.repositoryId
        ? at.kind === "git" &&
          state.repositories.some(
            (r) => r.id === known.repositoryId && r.commonDir === at.commonDir,
          )
        : at.kind === "folder");
    // A folder that became a repository, or another one at its place, is not the workspace the threads were given.
    if (!same)
      return known.repositoryId || at.kind === "missing"
        ? known.state === "ready"
          ? dispatch({
              type: "workspace-put",
              workspaces: [
                {
                  ...known,
                  state: "unavailable",
                  error: goneText(known.root),
                  observedAt: Date.now(),
                },
              ],
            })
          : undefined
        : adopt(known.id, known.root);
    if (at.kind !== "git")
      return known.state === "ready"
        ? undefined
        : dispatch({
            type: "workspace-put",
            workspaces: [
              {
                ...known,
                state: "ready",
                error: undefined,
                observedAt: Date.now(),
              },
            ],
          });
    const now = observed(known, at);
    if (now === known) return;
    const switched =
      !own && known.branch !== undefined && known.branch !== at.branch;
    const from = known.changed?.from ?? branchLabel(known);
    const changed =
      switched || known.changed ? { from, to: branchLabel(now) } : undefined;
    dispatch({
      type: "workspace-put",
      workspaces: [
        {
          ...now,
          changed: changed?.from === changed?.to ? undefined : changed,
        },
      ],
    });
  };

  /** A folder without git got a repository: its threads go to that checkout. */
  const adopt = (workspaceId: string, root: string) => {
    const { workspace, repository, subdir } = attachmentOf(state, root);
    dispatch({
      type: "workspace-put",
      workspaces: [workspace],
      ...(repository ? { repositories: [repository] } : {}),
      attach: state.threads
        .filter((t) => t.workspaceId === workspaceId)
        .map((t) => ({
          threadId: t.id,
          workspaceId: workspace.id,
          subdir: [subdir, t.subdir].filter(Boolean).join("/"),
        })),
    });
  };

  const edits = (thread: Thread) =>
    !thread.plan && thread.task?.mode !== "review";
  const whereIs = (threadId: string, added?: Thread) => {
    const thread = find(threadId).thread ?? added!;
    const place = placeOf(state, thread);
    const operation = state.operations.find(
      (o) =>
        !operationEnded(o) &&
        o.workspaceId === thread.workspaceId &&
        o.kind !== "fetch",
    );
    const changed = place.workspace?.changed;
    const error =
      place.error ??
      (operation && !held.has(place.root)
        ? "habi has not finished a change of this checkout. Open /workspace."
        : changed && edits(thread)
          ? `Workspace branch changed externally: ${changed.from} → ${changed.to}. Open /workspace to continue on it.`
          : undefined);
    return { ...place, error };
  };
  const rootOf = (thread: Thread) => {
    const now = find(thread.id).thread ?? thread;
    const { root } = placeOf(state, now);
    return realPath(root) ?? root;
  };
  const folderBusy = (thread: Thread) => {
    const root = rootOf(thread);
    return (
      held.has(root) || (edits(thread) && [...editing.values()].includes(root))
    );
  };

  const start = (
    threadId: string,
    text: string,
    added?: Thread,
    images?: Attachment[],
    id?: string,
  ): boolean => {
    const found = find(threadId);
    const thread = found.thread ?? added;
    const agent = found.agent ?? agents.find((a) => a.id === added?.agentId);
    if (
      !thread ||
      !agent ||
      (!text.trim() && !images?.length) ||
      turns.has(threadId)
    )
      return false;
    attach(threadId, added);
    const { workspace } = placeOf(state, find(threadId).thread ?? thread);
    if (workspace) observe(workspace.id);
    const { cwd, error } = whereIs(threadId, added);
    if (error || held.has(rootOf(thread))) return false;

    // SPEC-phase2 step 25: after a switch, carry what the new agent missed.
    let context: string | undefined;
    let fullContext: string | undefined;
    if (thread.handoffFrom !== undefined) {
      const last = Object.entries(thread.agentSessions ?? {}).sort(
        (a, b) => b[1].seen - a[1].seen,
      )[0]?.[0];
      const label = (id?: string) =>
        agents.find((a) => a.id === id)?.label ?? id ?? "another agent";
      const opts = { from: label(last), to: agent.label, cwd };
      context =
        handoffText(thread.messages.slice(thread.handoffFrom), opts) ??
        undefined;
      if (thread.handoffFrom > 0)
        fullContext = handoffText(thread.messages, opts) ?? undefined;
    }

    dispatch({
      type: "user-message",
      id,
      threadId,
      text,
      at: Date.now(),
      images,
    });
    const buffer = bufferEvents((events) => {
      notify(threadId, events);
      dispatch({ type: "agent-events", threadId, events, at: Date.now() });
    });
    turns.set(threadId, buffer);
    onTurnChange?.();
    if (edits(thread)) editing.set(threadId, rootOf(thread));

    let ended: "end" | "cancelled" | "error" = "error";
    let reply = "";
    let failure = "";
    const emit = (event: AgentEvent) => {
      if (event.type === "done") ended = event.reason;
      if (event.type === "error")
        ((ended = "error"), (failure = event.message));
      if (event.type === "session")
        sessionThreads.set(event.sessionId, threadId);
      if (event.type === "context-sent")
        return dispatch({ type: "handoff-sent", threadId });
      if (event.type === "text") reply += event.delta;
      if (
        event.type === "tool-call" &&
        (event.call.status === "pending" || event.call.status === "running") &&
        reply
      )
        reply = "";
      buffer.push(event);
    };

    void agent
      .prompt(
        {
          threadId,
          cwd,
          text,
          images,
          context,
          permission: thread.permission,
          plan: thread.plan,
          sessionId: thread.sessionId,
          model: thread.model,
          effort: thread.effort,
          tools: !thread.parentId,
          fullContext,
        },
        emit,
      )
      .then(() => {
        buffer.stop();
        turns.delete(threadId);
        editing.delete(threadId);
        const ranIn = find(threadId).thread?.workspaceId;
        if (ranIn) observe(ranIn, true); // the agent may have switched the branch
        for (const [taskId, take] of claims)
          if (find(taskId).thread?.parentId === threadId) take(null);
        startWaiting();
        if (thread.parentId && thread.task) {
          const status: TaskStatus =
            ended === "end"
              ? "done"
              : ended === "cancelled"
                ? "cancelled"
                : "failed";
          const result =
            ended === "error" ? failure || "The turn failed." : reply.trim();
          dispatch({ type: "task-end", threadId, status, result });
          const claimFn = claims.get(threadId);
          claims.delete(threadId);
          claimFn?.({ taskId: threadId, status, result });
          const child = find(threadId).thread ?? thread;
          const cancelled = status === "cancelled";
          const readByToolCall = Boolean(claimFn);
          if (!cancelled && !readByToolCall)
            wake(
              thread.parentId,
              taskReport({
                ...child,
                task: { ...thread.task, status, result },
              }),
            );
        }
        if (quitting) return; // a prompt started now would be lost with the agents
        const next = afterCancel.get(threadId);
        afterCancel.delete(threadId);
        if (next !== undefined) {
          startOrQueue(threadId, next);
          return void onTurnChange?.();
        }
        const queued = state.queues[threadId]?.[0];
        if (ended !== "end" || queued === undefined)
          return void onTurnChange?.();
        dispatch({ type: "queue-remove", threadId, index: 0 });
        startOrQueue(threadId, queued);
        onTurnChange?.();
      });
    return true;
  };

  const queueFirst = (threadId: string, text: string) => {
    if (find(threadId).thread)
      dispatch({ type: "queue-add", threadId, text, front: true });
  };
  /** A prompt already out of the queue: one that cannot start goes back in, never away. */
  function startOrQueue(threadId: string, text: string) {
    if (mustWait(threadId) || !start(threadId, text))
      queueFirst(threadId, text);
    waitForCheckout(threadId);
  }

  /** Another turn edits in the thread's checkout, or came first for it. */
  const mustWait = (threadId: string) => {
    const { thread } = find(threadId);
    if (!thread || turns.has(threadId)) return false;
    attach(threadId);
    if (whereIs(threadId).error) return false; // it does not wait: it cannot run
    return (
      folderBusy(thread) ||
      (edits(thread) &&
        forFolder.some(
          (w) =>
            w.thread.id !== threadId && rootOf(w.thread) === rootOf(thread),
        ))
    );
  };
  /** The thread's first queued prompt starts when its checkout is free. */
  function waitForCheckout(threadId: string) {
    const { thread } = find(threadId);
    if (!thread || !state.queues[threadId]?.length || !mustWait(threadId))
      return;
    if (forFolder.some((w) => w.thread.id === threadId)) return;
    forFolder.push({ thread });
    dispatch({ type: "checkout-wait", threadId, on: true });
    onTurnChange?.();
  }

  function startWaiting() {
    for (const waiting of [...forFolder]) {
      if (!find(waiting.thread.id).thread)
        forFolder = forFolder.filter((w) => w !== waiting);
      else if (!folderBusy(waiting.thread)) {
        const { id } = waiting.thread;
        forFolder = forFolder.filter((w) => w !== waiting);
        if (waiting.prompt !== undefined) {
          if (start(id, waiting.prompt, waiting.thread)) continue;
          const result = whereIs(id).error ?? "The task could not start.";
          dispatch({
            type: "task-end",
            threadId: id,
            status: "failed",
            result,
          });
          const child = find(id).thread!;
          if (child.parentId) wake(child.parentId, taskReport(child));
          continue;
        }
        dispatch({ type: "checkout-wait", threadId: id, on: false });
        const text = state.queues[id]?.[0];
        if (text === undefined || turns.has(id)) continue; // the user took it out
        if (whereIs(id).error) continue; // it stays in the queue
        dispatch({ type: "queue-remove", threadId: id, index: 0 });
        if (!start(id, text)) queueFirst(id, text);
      }
    }
    onTurnChange?.();
  }

  const dropWaiting = (threadId: string) => {
    const waiting = forFolder.find((w) => w.thread.id === threadId);
    if (!waiting) return false;
    forFolder = forFolder.filter((w) => w !== waiting);
    if (waiting.prompt === undefined)
      dispatch({ type: "checkout-wait", threadId, on: false }); // its prompt stays in the queue
    else
      dispatch({ type: "task-end", threadId, status: "cancelled", result: "" });
    onTurnChange?.();
    return true;
  };

  // front: it came out of the queue, so it goes back where it was next.
  const steer = (threadId: string, text: string, front = false) => {
    const { agent } = find(threadId);
    if (!text.trim()) return;
    if (!agent?.canSteer)
      return dispatch({ type: "queue-add", threadId, text, front });
    const waiting = { threadId, text };
    steering.add(waiting);
    const answered = agent.steer(threadId, text).catch(() => false);
    void answered.then((taken) => {
      if (!steering.delete(waiting)) return; // quit put it back
      if (taken) {
        turns.get(threadId)?.stop(); // flush events so far so the steer shows after them
        return dispatch({ type: "user-steer", threadId, text, at: Date.now() });
      }
      if (turns.has(threadId))
        dispatch({ type: "queue-add", threadId, text, front });
      else startOrQueue(threadId, text);
    });
  };

  const wake = (parentId: string, text: string) =>
    turns.has(parentId) ? steer(parentId, text) : startOrQueue(parentId, text);

  const parentOf = (sessionId: string) => {
    const known = sessionThreads.get(sessionId);
    return state.threads.find((t) =>
      known ? t.id === known : t.sessionId === sessionId,
    );
  };

  const taskOf = (
    sessionId: string,
    taskId: string,
  ): Thread | { error: string } => {
    const parent = parentOf(sessionId);
    const child =
      parent &&
      state.threads.find((t) => t.id === taskId && t.parentId === parent.id);
    return (
      child ?? { error: `Unknown task "${taskId}": not a task of this thread.` }
    );
  };

  const stateOf = (child: Thread): TaskState => {
    const status =
      child.task!.status === "running" && child.status === "waiting"
        ? "waiting-approval"
        : child.task!.status;
    return {
      taskId: child.id,
      status,
      ...(child.task!.result !== undefined
        ? { result: child.task!.result }
        : {}),
    };
  };

  const claim = (taskId: string, ms: number) =>
    new Promise<TaskState | null>((resolve) => {
      const timer = setTimeout(
        () => (claims.delete(taskId), resolve(null)),
        ms,
      );
      claims.set(
        taskId,
        (s) => (clearTimeout(timer), claims.delete(taskId), resolve(s)),
      );
    });

  if (tasks) {
    tasks.agents = () => agents.filter((a) => isEnabled(state.settings, a.id));
    tasks.wait = (taskId, ms) =>
      turns.has(taskId) ? claim(taskId, ms) : Promise.resolve(null);
    tasks.status = (sessionId, taskId) => {
      const child = taskOf(sessionId, taskId);
      return "error" in child ? child : stateOf(child);
    };
    tasks.cancel = async (sessionId, taskId) => {
      const child = taskOf(sessionId, taskId);
      if ("error" in child) return child;
      if (dropWaiting(taskId))
        return { taskId, status: "cancelled", result: "" };
      if (!turns.has(taskId)) return stateOf(child);
      const ended = claim(taskId, 10_000);
      find(taskId).agent?.cancel(taskId);
      return (await ended) ?? { taskId, status: "running" };
    };
    tasks.delegate = (sessionId, input) => {
      const parent = parentOf(sessionId);
      if (!parent) return { error: "This session is not a habi thread." };
      if (parent.parentId)
        return { error: "A child thread cannot delegate (depth 1)." };
      if (input.wait && input.mode === "edit")
        return {
          error:
            'wait is only for mode "review": an edit task waits for the folder while this turn runs.',
        };
      const agentId = input.agent ?? parent.agentId;
      const on = tasks.agents();
      const agent = on.find((a) => a.id === agentId);
      if (!agent)
        return {
          error: `Unknown agent "${agentId}". Valid ids: ${on.map((a) => a.id).join(", ")}.`,
        };
      const model =
        input.model ?? (agentId === parent.agentId ? parent.model : undefined);
      if (
        model &&
        agent.models.length &&
        !agent.models.some((m) => m.id === model)
      )
        return {
          error: `Unknown model "${model}" for ${agentId}. Valid ids: ${agent.models.map((m) => m.id).join(", ")}.`,
        };
      // Only the levels of the last model used are known; for another model the agent itself decides, with a notice.
      if (
        input.effort &&
        model &&
        model === agent.effortsModel &&
        agent.efforts?.length &&
        !agent.efforts.some((e) => e.id === input.effort)
      )
        return {
          error: `Unknown effort "${input.effort}" for ${model}. Valid ids: ${agent.efforts.map((e) => e.id).join(", ")}.`,
        };
      const worktree =
        input.worktree && worktreeOf(whereIs(parent.id).root, input.worktree);
      if (worktree === null)
        return {
          error: `"${input.worktree}" is not a git worktree of this project. Make one first: git worktree add <path> -b <branch>.`,
        };
      const there = worktree ? attachmentOf(state, worktree) : undefined;
      if (there)
        dispatch({
          type: "workspace-put",
          workspaces: [there.workspace],
          ...(there.repository ? { repositories: [there.repository] } : {}),
        });
      const review = input.mode === "review" || parent.plan;
      const permission =
        review && !agent.planMode
          ? "supervised"
          : agent.permissions.includes(parent.permission)
            ? parent.permission
            : "supervised";
      const title = input.title.slice(0, 60);
      const child: Thread = {
        id: crypto.randomUUID(),
        title,
        agentId: agent.id,
        projectId: parent.projectId,
        groupId: parent.groupId,
        status: "idle",
        messages: [],
        approval: null,
        unread: false,
        turnStartedAt: null,
        permission,
        plan: review && agent.planMode,
        model,
        effort: input.effort ?? parent.effort,
        parentId: parent.id,
        task: {
          title,
          mode: review ? "review" : "edit",
          ...(worktree ? { worktree } : {}),
          status: "running",
        },
        // The parent's own workspace and folder, also when that is a worktree.
        workspaceId: there?.workspace.id ?? parent.workspaceId,
        subdir: there?.subdir ?? parent.subdir,
      };
      if (child.workspaceId) observe(child.workspaceId);
      const { error } = whereIs(child.id, child);
      if (error) return { error };
      dispatch({ type: "task-start", thread: child, at: Date.now() });
      if (mustWait(child.id))
        forFolder.push({ thread: child, prompt: input.prompt });
      else start(child.id, input.prompt, child);
      return { taskId: child.id, status: "running" };
    };
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    openActive,
    openThread,
    commit,
    attach,
    observe,
    whyNotHere: (threadId) =>
      find(threadId).thread ? whereIs(threadId).error : undefined,
    turnsIn: (root) =>
      [...turns.keys()].filter((id) => {
        const { thread } = find(id);
        return thread && rootOf(thread) === root;
      }),
    hold(root) {
      if (held.has(root) || this.turnsIn(root).length) return null;
      held.add(root);
      return () => {
        if (held.delete(root)) startWaiting();
      };
    },
    hasActiveTurns: () => turns.size > 0 || forFolder.length > 0,
    agentBusy: (id) =>
      [...turns.keys()].some((t) => find(t).agent?.id === id) ||
      state.threads.some(
        (t) =>
          t.agentId === id &&
          (t.status === "running" || t.status === "waiting"),
      ),
    addAgent(agent) {
      agents.push(agent);
      watch(agent);
      agentChanged();
    },
    removeAgent(id) {
      const at = agents.findIndex((a) => a.id === id);
      if (at < 0) return;
      const [gone] = agents.splice(at, 1);
      agentUnsubs.get(id)?.();
      agentUnsubs.delete(id);
      void gone!.dispose();
      agentChanged();
    },
    detach() {
      agentUnsubs.forEach((off) => off?.());
    },
    dispatch,
    send(threadId, text, images, id) {
      const { thread } = find(threadId);
      if (thread?.status === "running" || thread?.status === "waiting")
        return false;
      if (
        !images?.length &&
        text.trim() &&
        find(threadId).agent &&
        mustWait(threadId)
      ) {
        commit({ type: "queue-add", threadId, text }); // accepted, so a crash must not lose it
        waitForCheckout(threadId);
        return true;
      }
      return (
        !(images?.length && mustWait(threadId)) &&
        start(threadId, text, undefined, images, id)
      );
    },
    queue(threadId, text) {
      dispatch({ type: "queue-add", threadId, text });
    },
    steer: (threadId, text) => steer(threadId, text),
    steerQueued(threadId, index) {
      const text = state.queues[threadId]?.[index];
      if (text === undefined) return;
      dispatch({ type: "queue-remove", threadId, index });
      steer(threadId, text, true);
    },
    sendNow(threadId, index) {
      const text = state.queues[threadId]?.[index];
      if (text === undefined) return;
      dispatch({ type: "queue-remove", threadId, index });
      if (!turns.has(threadId)) return startOrQueue(threadId, text);
      const earlier = afterCancel.get(threadId);
      if (earlier !== undefined) queueFirst(threadId, earlier);
      afterCancel.set(threadId, text);
      find(threadId).agent?.cancel(threadId);
    },
    cancel(threadId) {
      if (!dropWaiting(threadId)) find(threadId).agent?.cancel(threadId);
    },
    openSession(
      projectId,
      agentId,
      saved,
      threadId = crypto.randomUUID(),
      at = {},
    ) {
      const agent = agents.find((a) => a.id === agentId);
      if (!agent?.load) return;
      dispatch({
        type: "thread-create",
        id: threadId,
        projectId,
        agentId,
        ...at,
      });
      attach(threadId);
      dispatch({ type: "thread-rename", threadId, title: sessionTitle(saved) });
      dispatch({
        type: "agent-events",
        threadId,
        events: [{ type: "session", sessionId: saved.sessionId }],
        at: Date.now(),
      });
      sessionThreads.set(saved.sessionId, threadId);
      const { settings } = state;
      const { cwd, error } = whereIs(threadId);
      if (error)
        return dispatch({
          type: "agent-events",
          threadId,
          events: [{ type: "error", message: error, kind: "other" }],
          at: Date.now(),
        });
      turns.set(threadId, { push: () => {}, stop: () => {} });
      onTurnChange?.();
      const events: AgentEvent[] = [];
      void agent
        .load(
          {
            threadId,
            cwd,
            permission: settings.defaultPermission,
            plan: settings.defaultPlan && agent.planMode,
            sessionId: saved.sessionId,
            tools: true,
          },
          (e) => events.push(e),
        )
        .catch((error: unknown) =>
          events.push({
            type: "error",
            message: `Could not open the earlier session: ${error instanceof Error ? error.message : String(error)}`,
            kind: "other",
          }),
        )
        .then(() => {
          turns.delete(threadId);
          onTurnChange?.();
          if (!find(threadId).thread) return agent.forget(threadId); // deleted during the load
          const failed = events.some((e) => e.type === "error");
          if (!failed)
            events.push({
              type: "notice",
              text: "The earlier session goes on here.",
            });
          dispatch({ type: "agent-events", threadId, events, at: Date.now() });
        });
    },
    deleteThread(threadId) {
      if (!find(threadId).thread) return;
      const ids = [
        threadId,
        ...state.threads
          .filter((t) => t.parentId === threadId)
          .map((t) => t.id),
      ];
      for (const id of ids) {
        const { thread, agent } = find(id);
        if (
          turns.has(id) ||
          thread?.status === "running" ||
          thread?.status === "waiting"
        )
          agent?.cancel(id);
        agent?.forget(id);
      }
      dispatch({ type: "thread-delete", threadId });
    },
    changeSettings(settings) {
      dispatch({ type: "settings", settings });
      if (!settingsPath) return;
      saving = saving
        .then(() => saveSettings(settings, settingsPath))
        .catch((error) =>
          console.error("habi: could not save the settings", error),
        );
    },
    togglePlan(threadId) {
      if (find(threadId).agent?.planMode)
        dispatch({ type: "plan-toggle", threadId });
    },
    respond(threadId, optionId, answer, expectedRequestId) {
      const { thread, agent } = find(threadId);
      const request = thread?.approval;
      if (!thread || !request) return false;
      if (expectedRequestId !== undefined && request.id !== expectedRequestId)
        return false;
      agent?.respond(threadId, request.id, optionId, answer);
      dispatch({ type: "approval-resolved", threadId });
      return true;
    },
    async quit() {
      quitting = true;
      // Prompts that wait for a cancel or for the agent's answer are in no saved list yet.
      for (const { threadId, text } of steering) queueFirst(threadId, text);
      steering.clear();
      for (const [threadId, text] of afterCancel) queueFirst(threadId, text);
      afterCancel.clear();
      for (const id of turns.keys()) find(id).agent?.cancel(id);
      for (const buffer of turns.values()) buffer.stop();
      try {
        if (db) saveState(db, null, state, true);
      } catch (error) {
        console.error("habi: could not save the threads", error);
      }
      const stopped = Promise.allSettled(
        agents.map((agent) => agent.dispose()),
      );
      await Promise.race([stopped, Bun.sleep(quitTimeoutMs)]);
      db?.close();
      onQuit?.();
    },
  };
}
