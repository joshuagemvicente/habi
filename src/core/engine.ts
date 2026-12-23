// Headless orchestrator engine (0 React, 0 OpenTUI): owns state transitions, turn buffering,
// folder-level edit serialization, delegation claims, queues/steers, persistence, and clean shutdown.
import type { Database } from "bun:sqlite";
import { bufferEvents } from "../agents/buffer";
import {
  reviewEnforcement,
  type HostError,
  type TaskHost,
  type TaskState,
} from "../agents/mcp/habi-server";
import {
  permissionModes,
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
import {
  addRun,
  dropQueued,
  runsOf,
  startRun,
  taskActive,
  TASK_LIMITS,
  taskPrompt,
  promptBody,
  taskReport,
} from "../state/tasks";
import {
  operationEnded,
  type Action,
  type AppState,
  type QueueReason,
  type Thread,
} from "../state/types";
import {
  findReceipt,
  openDb,
  saveReceipt,
  saveState,
  type TaskReceipt,
} from "./db";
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
  /** True while a turn runs or a prompt/task waits to start. */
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
  /** How long cancel_task waits for the agent to confirm before it answers "cancelling". */
  cancelTimeoutMs?: number;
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
    cancelTimeoutMs = 10_000,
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
  // Waiting tool calls (wait, cancel_task) that claim a child's result instead of waking the parent.
  const claims = new Set<{
    taskId: string;
    take: (state: TaskState | null) => void;
  }>();
  // One editing turn per folder (SPEC-v2 step 10): thread id → folder. Queued runs are in the threads' tasks.
  const editing = new Map<string, string>();
  // Without a prompt: the thread's queue has it, so a prompt that waits is saved and shown there.
  let forFolder: { thread: Thread; prompt?: string }[] = [];
  const held = new Set<string>(); // checkouts git is changing now
  // Children told to stop whose agent has not ended the turn yet.
  const cancelling = new Set<string>();
  const receipts = db ?? openDb(":memory:"); // what agents' calls became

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

  const apply = (action: Action, next: AppState) => {
    const prevActive = state.activeThreadId;
    state = next;
    persist(savedState, state);
    onAction?.(action);
    if (state.activeThreadId !== prevActive) openActive();
    emitChange();
  };
  const dispatch = (action: Action) => {
    const next = reducer(state, action);
    if (next !== state) apply(action, next);
  };

  /** Accepts an agent's call: the change and its receipt are saved together first. false: not saved, so nothing happened. */
  const admit = (action: Action, receipt: TaskReceipt): boolean => {
    const next = reducer(state, action);
    try {
      receipts.transaction(() => {
        saveReceipt(receipts, receipt);
        if (db) saveState(db, savedState, next);
      })();
    } catch (error) {
      console.error("habi: could not save the task", error);
      return false;
    }
    if (db) savedState = next;
    apply(action, next);
    return true;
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
  // from: the state a task that is not accepted yet would give; its worktree can be new to habi.
  const whereIs = (threadId: string, added?: Thread, from = state) => {
    const thread = find(threadId).thread ?? added!;
    const place = placeOf(from, thread);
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
  const rootOf = (thread: Thread, from = state) => {
    const now = find(thread.id).thread ?? thread;
    const { root } = placeOf(from, now);
    return realPath(root) ?? root;
  };
  const folderBusy = (thread: Thread, from = state) => {
    const root = rootOf(thread, from);
    return (
      held.has(root) || (edits(thread) && [...editing.values()].includes(root))
    );
  };

  const start = (
    threadId: string,
    text: string,
    images?: Attachment[],
    id?: string,
    run?: number, // the queued run of the thread's task that this prompt is; none = the user's own prompt
  ): boolean => {
    const { agent, ...found } = find(threadId);
    let { thread } = found;
    if (
      !thread ||
      !agent ||
      (!text.trim() && !images?.length) ||
      turns.has(threadId)
    )
      return false;
    attach(threadId);
    const { workspace } = placeOf(state, find(threadId).thread ?? thread);
    if (workspace) observe(workspace.id);
    const { cwd, error } = whereIs(threadId);
    if (error || held.has(rootOf(thread))) return false;
    if (thread.task) {
      const task = run ? thread.task : addRun(thread.task, text, Date.now());
      const parent = state.threads.find((t) => t.id === thread!.parentId);
      // The parent may have entered plan mode while this edit run waited for its checkout.
      if (run && parent?.plan && thread.task.mode === "edit") return false;
      dispatch({
        type: "task-update",
        threadId,
        task: startRun(task, run ?? runsOf(task).length),
        ...(run && parent ? boundsOf(parent, agent, thread) : {}),
      });
      thread = find(threadId).thread!;
    }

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
        cancelling.delete(threadId);
        for (const claim of [...claims])
          if (find(claim.taskId).thread?.parentId === threadId)
            claim.take(null);
        // A turn that the quit stopped is interrupted: the next start says so (loadState).
        if (quitting && ended !== "end") return;
        const report = endTask(threadId, ended, failure, reply);
        startWaiting(); // before the parent wakes: its turn can take the folder that an edit child waits for
        if (report) wake(thread.parentId!, report);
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

  /** Ends the run of a child's turn. Returns the report for the parent, unless a tool call takes the result or it was cancelled. */
  const endTask = (
    threadId: string,
    ended: "end" | "cancelled" | "error",
    failure: string,
    reply: string,
  ): string | null => {
    if (!find(threadId).thread?.task) return null;
    const status: TaskStatus =
      ended === "end" ? "done" : ended === "error" ? "failed" : "cancelled";
    const result =
      ended === "error" ? failure || "The turn failed." : reply.trim();
    dispatch({ type: "task-end", threadId, status, result });
    const dropped = status === "done" ? 0 : dropWaiting(threadId);
    const claimed = [...claims].filter((c) => c.taskId === threadId);
    const child = find(threadId).thread!;
    claimed.forEach((c) => c.take(stateOf(child))); // now: a queued follow-up can start next and clear the result
    return child.parentId && status !== "cancelled" && !claimed.length
      ? taskReport(child, dropped)
      : null;
  };

  const activeChildren = () =>
    state.threads.filter((t) => t.parentId && turns.has(t.id));

  /** What keeps the child's next run from starting now. */
  const blockedBy = (child: Thread, from = state): QueueReason | undefined => {
    if (
      held.has(rootOf(child, from)) ||
      (child.task!.mode === "edit" &&
        (folderBusy(child, from) ||
          forFolder.some((w) => rootOf(w.thread) === rootOf(child, from))))
    )
      return "folder-busy";
    const active = activeChildren();
    const count = (same: (t: Thread) => boolean) => active.filter(same).length;
    if (
      count((t) => t.parentId === child.parentId) >=
      TASK_LIMITS.runningPerThread
    )
      return "thread-limit";
    if (
      count((t) => t.agentId === child.agentId) >= TASK_LIMITS.runningPerAgent
    )
      return "agent-limit";
    return active.length >= TASK_LIMITS.runningTotal
      ? "service-limit"
      : undefined;
  };

  const queuedRun = (t: Thread) =>
    t.task?.runs?.findIndex((r) => r.status === "queued") ?? -1;

  const runError = (child: Thread) =>
    whereIs(child.id).error ??
    (child.task?.mode === "edit" &&
    state.threads.some((t) => t.id === child.parentId && t.plan)
      ? "The parent thread entered plan mode. This edit run was not started. Leave plan mode before requesting another edit run."
      : undefined);

  /** Starts every queued run that may start. The parent with the fewest working children goes first, then the oldest run. */
  function startWaiting() {
    if (quitting) return;
    for (const waiting of [...forFolder]) {
      const { id } = waiting.thread;
      if (!find(id).thread) {
        forFolder = forFolder.filter((w) => w !== waiting);
        continue;
      }
      if (!folderBusy(waiting.thread)) {
        forFolder = forFolder.filter((w) => w !== waiting);
        dispatch({ type: "checkout-wait", threadId: id, on: false });
        const text = state.queues[id]?.[0];
        if (text === undefined || turns.has(id)) continue; // the user took it out
        if (whereIs(id).error) continue; // it stays in the queue
        dispatch({ type: "queue-remove", threadId: id, index: 0 });
        if (!start(id, text)) queueFirst(id, text);
      }
    }
    const waiting = () => {
      const active = activeChildren();
      const load = (t: Thread) =>
        active.filter((a) => a.parentId === t.parentId).length;
      const since = (t: Thread) => t.task!.runs![queuedRun(t)]!.at;
      return state.threads
        .filter((t) => queuedRun(t) >= 0 && !turns.has(t.id))
        .sort((a, b) => load(a) - load(b) || since(a) - since(b));
    };
    for (
      let next = waiting().find((t) => runError(t) || !blockedBy(t));
      next;
      next = waiting().find((t) => runError(t) || !blockedBy(t))
    ) {
      const { id, parentId, task } = next;
      const at = queuedRun(next);
      const { prompt } = task!.runs![at]!;
      if (
        isEnabled(state.settings, next.agentId) &&
        start(id, prompt!, undefined, undefined, at + 1)
      )
        continue;
      dispatch({
        type: "task-update",
        threadId: id,
        task: startRun(task!, at + 1),
      });
      const report = endTask(
        id,
        "error",
        runError(next) ?? "The agent is not available.",
        "",
      );
      if (report && parentId) wake(parentId, report);
    }
    for (const child of waiting()) {
      const waitingFor = blockedBy(child);
      if (child.task!.waitingFor !== waitingFor)
        dispatch({
          type: "task-update",
          threadId: child.id,
          task: { ...child.task!, waitingFor },
        });
    }
    onTurnChange?.();
  }

  /** Cancels a child's queued runs; how many there were. */
  const dropWaiting = (threadId: string): number => {
    const checkoutWait = forFolder.some((w) => w.thread.id === threadId);
    forFolder = forFolder.filter((w) => w.thread.id !== threadId);
    if (checkoutWait) dispatch({ type: "checkout-wait", threadId, on: false });
    const task = find(threadId).thread?.task;
    const count = task?.runs?.filter((r) => r.status === "queued").length ?? 0;
    if (count) {
      dispatch({ type: "task-update", threadId, task: dropQueued(task!) });
      onTurnChange?.(); // the service may be idle now
    }
    return count;
  };

  /** Stops the turn; a child's queued runs go too, or the next one would start at once. */
  const cancelTurn = (threadId: string) => {
    dropWaiting(threadId);
    const { thread, agent } = find(threadId);
    if (thread?.task && turns.has(threadId)) cancelling.add(threadId);
    agent?.cancel(threadId);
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
    quitting
      ? queueFirst(parentId, text)
      : turns.has(parentId)
        ? steer(parentId, text)
        : startOrQueue(parentId, text);

  /** The most a run may do that `parent` asks for now: never more than the parent, and never more than the child had. */
  const boundsOf = (
    parent: Thread,
    agent: Agent,
    child: Pick<Thread, "permission" | "plan"> & {
      task?: { mode: "review" | "edit" };
    },
  ) => {
    const review = child.task?.mode === "review";
    const rank = (t: Pick<Thread, "permission">) =>
      permissionModes.findIndex((m) => m.id === t.permission);
    const { permission } = rank(child) < rank(parent) ? child : parent;
    return {
      permission:
        (review && !agent.planMode) || !agent.permissions.includes(permission)
          ? ("supervised" as const)
          : permission,
      plan: agent.planMode && (review || child.plan),
    };
  };

  const parentOf = (sessionId: string) => {
    const known = sessionThreads.get(sessionId);
    return state.threads.find((t) =>
      known ? t.id === known : t.sessionId === sessionId,
    );
  };

  const fail = (code: HostError["code"], error: string): HostError => ({
    code,
    error,
  });

  /** The calling thread, when it may use the task tools. */
  const callerOf = (sessionId: string): Thread | HostError => {
    if (quitting) return fail("stopping", "habi is stopping.");
    const parent = parentOf(sessionId);
    if (!parent)
      return fail("unknown_caller", "This session is not a habi thread.");
    return parent.parentId
      ? fail(
          "child_thread",
          "A child thread cannot delegate or manage tasks (depth 1).",
        )
      : parent;
  };

  /** A thread's own child. The parent comes from the session, never from the call's input. */
  const taskOf = (parent: Thread, taskId: string): Thread | HostError =>
    state.threads.find(
      (t) => t.id === taskId && t.parentId === parent.id && t.task,
    ) ??
    fail(
      "unknown_task",
      `Unknown task "${taskId}": not a task of this thread. list_tasks gives this thread's tasks.`,
    );

  const stateOf = (child: Thread): TaskState => {
    const task = child.task!;
    const agent = agents.find((a) => a.id === child.agentId);
    const running = task.status === "running";
    const status = !running
      ? task.status
      : cancelling.has(child.id)
        ? "cancelling"
        : child.status === "waiting"
          ? "waiting-approval"
          : "running";
    return {
      taskId: child.id,
      status,
      ...(task.result !== undefined ? { result: task.result } : {}),
      ...(task.status === "queued" ? { waitingFor: task.waitingFor } : {}),
      ...(status === "waiting-approval"
        ? { waitingOn: "The user has to answer a request in habi." }
        : {}),
      title: task.title,
      run: task.run ?? 1,
      runs: runsOf(task).map((r, i) => ({
        run: i + 1,
        status: r.status,
        ...(r.at ? { acceptedAt: new Date(r.at).toISOString() } : {}),
      })),
      agent: child.agentId,
      model: child.model,
      effort: child.effort,
      mode: task.mode,
      ...(task.mode === "review" && agent
        ? { reviewEnforcement: reviewEnforcement(agent) }
        : {}),
      folder: whereIs(child.id, child).cwd,
    };
  };

  /** The task's state when its current run ends; null after ms, or when the parent's turn ends first. */
  const claim = (taskId: string, ms: number) =>
    new Promise<TaskState | null>((resolve) => {
      const entry = {
        taskId,
        take: (ended: TaskState | null) => {
          clearTimeout(timer);
          claims.delete(entry);
          resolve(ended);
        },
      };
      const timer = setTimeout(() => entry.take(null), ms);
      claims.add(entry);
    });

  const intentOf = (tool: string, input: object) =>
    new Bun.CryptoHasher("sha256")
      .update(JSON.stringify([tool, Object.entries(input).sort()]))
      .digest("hex");

  /** What an earlier call with this requestId became, or null for a new request. */
  const replay = (parent: Thread, requestId: string, intent: string) => {
    const receipt = findReceipt(receipts, parent.id, requestId);
    if (!receipt) return null;
    if (receipt.intent !== intent)
      return fail(
        "request_conflict",
        `requestId "${requestId}" was already used for another call. Use a new requestId for new work.`,
      );
    const child = taskOf(parent, receipt.taskId);
    return "error" in child
      ? fail(
          "task_deleted",
          `This request already started task ${receipt.taskId}, and that task was deleted since. Nothing was started now.`,
        )
      : {
          ...stateOf(child),
          acceptedRun: receipt.run,
          duplicate: true as const,
        };
  };

  /** Too much waits already. Only a run that cannot start at once needs a place in the queue. */
  const queueFull = (parent: Thread): HostError | null => {
    const queued = (own: boolean) =>
      state.threads
        .filter((t) => !own || t.parentId === parent.id)
        .flatMap(
          (t) => t.task?.runs?.filter((r) => r.status === "queued") ?? [],
        ).length;
    const full =
      queued(true) >= TASK_LIMITS.queuedPerThread
        ? `This thread already has ${TASK_LIMITS.queuedPerThread} queued runs`
        : queued(false) >= TASK_LIMITS.queuedTotal
          ? `habi already has ${TASK_LIMITS.queuedTotal} queued runs`
          : null;
    return full
      ? fail(
          "queue_full",
          `${full}. Nothing was started. End your turn and try again when a task ends, or cancel one with cancel_task.`,
        )
      : null;
  };

  const notSaved = () =>
    fail(
      "not_saved",
      "habi could not save the request, so nothing was started. It is safe to repeat it with the same requestId.",
    );

  if (tasks) {
    tasks.agents = () => agents.filter((a) => isEnabled(state.settings, a.id));
    tasks.context = (sessionId) => {
      const parent = parentOf(sessionId);
      if (!parent)
        return fail("unknown_caller", "This session is not a habi thread.");
      const children = state.threads.filter((t) => t.parentId === parent.id);
      attach(parent.id);
      const place = whereIs(parent.id);
      const folder = place.cwd;
      return {
        thread: {
          id: parent.id,
          title: parent.title,
          agent: parent.agentId,
          model: parent.model,
          effort: parent.effort,
          permissionMode: parent.permission,
          planMode: parent.plan,
          isChildTask: Boolean(parent.parentId),
        },
        workspace: {
          folder,
          root: place.root,
          id: place.workspace?.id,
          branch: place.workspace?.branch,
          state: place.workspace?.state,
          changed: place.workspace?.changed,
          error: place.error,
          otherTurnsEditingHere: [...editing].filter(
            ([id, at]) => id !== parent.id && at === rootOf(parent),
          ).length,
        },
        tasks: {
          running: children.filter((t) => t.task?.status === "running").length,
          queued: children.filter((t) => t.task?.status === "queued").length,
          total: children.length,
        },
      };
    };
    tasks.wait = async (sessionId, taskId, ms) => {
      const parent = callerOf(sessionId);
      const child = "error" in parent ? parent : taskOf(parent, taskId);
      if ("error" in child) return child;
      return (
        (taskActive(child) && (await claim(taskId, ms))) ||
        tasks.status(sessionId, taskId)
      );
    };
    tasks.status = (sessionId, taskId) => {
      const parent = callerOf(sessionId);
      const child = "error" in parent ? parent : taskOf(parent, taskId);
      return "error" in child ? child : stateOf(child);
    };
    tasks.list = (sessionId) => {
      const parent = callerOf(sessionId);
      return "error" in parent
        ? parent
        : state.threads
            .filter((t) => t.parentId === parent.id && t.task)
            .map(stateOf)
            .reverse();
    };
    tasks.cancel = async (sessionId, taskId) => {
      const parent = callerOf(sessionId);
      const child = "error" in parent ? parent : taskOf(parent, taskId);
      if ("error" in child) return child;
      const ended = turns.has(taskId) && claim(taskId, cancelTimeoutMs);
      if (ended || queuedRun(child) >= 0) cancelTurn(taskId);
      return (await ended) || tasks.status(sessionId, taskId);
    };
    tasks.delegate = (sessionId, { requestId, wait, ...input }) => {
      const parent = callerOf(sessionId);
      if ("error" in parent) return parent;
      const intent = intentOf("delegate_task", input);
      const earlier = replay(parent, requestId, intent);
      if (earlier) return earlier;
      if (wait && input.mode === "edit")
        return fail(
          "invalid_input",
          'wait is only for mode "review": an edit task waits for the folder while this turn runs.',
        );
      const agentId = input.agent ?? parent.agentId;
      const on = tasks.agents();
      const agent = on.find((a) => a.id === agentId);
      if (!agent)
        return fail(
          "unknown_agent",
          `Unknown agent "${agentId}". Valid ids: ${on.map((a) => a.id).join(", ")}.`,
        );
      const model =
        input.model ?? (agentId === parent.agentId ? parent.model : undefined);
      if (
        model &&
        agent.models.length &&
        !agent.models.some((m) => m.id === model)
      )
        return fail(
          "unknown_model",
          `Unknown model "${model}" for ${agentId}. Valid ids: ${agent.models.map((m) => m.id).join(", ")}.`,
        );
      // Only the levels of the last model used are known; for another model the agent itself decides, with a notice.
      if (
        input.effort &&
        model &&
        model === agent.effortsModel &&
        agent.efforts?.length &&
        !agent.efforts.some((e) => e.id === input.effort)
      )
        return fail(
          "unknown_effort",
          `Unknown effort "${input.effort}" for ${model}. Valid ids: ${agent.efforts.map((e) => e.id).join(", ")}.`,
        );
      const worktree =
        input.worktree && worktreeOf(whereIs(parent.id).root, input.worktree);
      if (worktree === null)
        return fail(
          "invalid_worktree",
          `"${input.worktree}" is not a git worktree of this project. Make one first: git worktree add <path> -b <branch>.`,
        );
      const there = worktree ? attachmentOf(state, worktree) : undefined;
      const workspaceId = there?.workspace.id ?? parent.workspaceId;
      const recorded = () =>
        state.workspaces.some(
          (w) =>
            w.id === workspaceId &&
            (!there || w.repositoryId === there.workspace.repositoryId),
        );
      if (recorded()) observe(workspaceId!);
      const review = input.mode === "review" || parent.plan;
      const mode = review ? ("review" as const) : ("edit" as const);
      const title = input.title.slice(0, 60);
      const at = Date.now();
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
        ...boundsOf(parent, agent, {
          permission: parent.permission,
          plan: false,
          task: { mode },
        }),
        model,
        effort: input.effort ?? parent.effort,
        parentId: parent.id,
        task: {
          title,
          mode,
          ...(worktree ? { worktree } : {}),
          status: "queued",
          run: 1,
          runs: [
            {
              status: "queued",
              at,
              prompt: taskPrompt(input.prompt, { review }),
            },
          ],
        },
        // The parent's own workspace and folder, also when that is a worktree.
        workspaceId,
        subdir: there?.subdir ?? parent.subdir,
      };
      // Records that are new are saved with the task, so a refused call leaves none.
      const action: Action = {
        type: "task-start",
        thread: child,
        at,
        ...(there && !recorded()
          ? {
              workspaces: [there.workspace],
              repositories: there.repository && [there.repository],
            }
          : {}),
      };
      const accepted = reducer(state, action);
      const { error } = whereIs(child.id, child, accepted);
      if (error) return fail("invalid_worktree", error);
      const full = blockedBy(child, accepted) && queueFull(parent);
      if (full) return full;
      const receipt = { parentId: parent.id, requestId, intent };
      if (!admit(action, { ...receipt, taskId: child.id, run: 1 }))
        return notSaved();
      startWaiting();
      return stateOf(find(child.id).thread!);
    };
    tasks.send = (sessionId, { requestId, taskId, prompt }) => {
      const parent = callerOf(sessionId);
      if ("error" in parent) return parent;
      const intent = intentOf("send_to_task", { taskId, prompt });
      const earlier = replay(parent, requestId, intent);
      if (earlier) return earlier;
      const child = taskOf(parent, taskId);
      if ("error" in child) return child;
      const task = child.task!;
      if (cancelling.has(taskId))
        return fail(
          "task_cancelling",
          "This task is being cancelled and its agent has not confirmed it. Nothing was sent. Check task_status, then send again.",
        );
      if (!tasks.agents().some((a) => a.id === child.agentId))
        return fail(
          "agent_unavailable",
          `The task's agent "${child.agentId}" is turned off or gone, so the task cannot go on. Nothing was sent.`,
        );
      if (parent.plan && task.mode === "edit")
        return fail(
          "plan_mode",
          "This thread is in plan mode, so it cannot continue an edit task. Nothing was sent.",
        );
      const full = (turns.has(taskId) || blockedBy(child)) && queueFull(parent);
      if (full) return full;
      const label = agents.find((a) => a.id === parent.agentId)?.label;
      const text = taskPrompt(prompt, {
        review: task.mode === "review",
        followUpFrom: label ?? parent.agentId,
        // Its agent never started: without the first prompt, the follow-up alone would make no sense to it.
        unsent:
          child.messages.length || task.status === "queued"
            ? undefined
            : task.mode === "review"
              ? promptBody(runsOf(task)[0]!.prompt ?? "") || undefined
              : runsOf(task)[0]!.prompt, // an edit prompt has no lines of habi's: a "---" in it is its own
      });
      const next = addRun(task, text, Date.now());
      const run = runsOf(next).length;
      if (
        !admit(
          { type: "task-update", threadId: taskId, task: next },
          { parentId: parent.id, requestId, intent, taskId, run },
        )
      )
        return notSaved();
      startWaiting();
      return { ...stateOf(find(taskId).thread!), acceptedRun: run };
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
    hasActiveTurns: () =>
      turns.size > 0 ||
      forFolder.length > 0 ||
      state.threads.some((t) => queuedRun(t) >= 0),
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
        start(threadId, text, images, id)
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
    cancel: cancelTurn,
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
      onTurnChange?.(); // a queued task went with it: the service may be idle now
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
