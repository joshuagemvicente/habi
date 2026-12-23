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
import type { Action, AppState, Thread } from "../state/types";
import { saveState } from "./db";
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
  /** True while any turn is running/waiting or an edit child is queued for its folder. */
  hasActiveTurns: () => boolean;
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
  let forFolder: { thread: Thread; prompt: string }[] = [];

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
    const cwd = folderOf(thread);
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

  const folderOf = (thread: Thread) =>
    thread.task?.worktree ??
    state.projects.find((p) => p.id === thread.projectId)?.path ??
    process.cwd();
  const folderBusy = (thread: Thread) =>
    [...editing.values()].includes(folderOf(thread));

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
    const cwd = folderOf(thread);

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
    if (!thread.plan && thread.task?.mode !== "review")
      editing.set(threadId, cwd);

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
    if (!start(threadId, text)) queueFirst(threadId, text);
  }

  function startWaiting() {
    for (const waiting of [...forFolder]) {
      if (!find(waiting.thread.id).thread)
        forFolder = forFolder.filter((w) => w !== waiting);
      else if (!folderBusy(waiting.thread)) {
        forFolder = forFolder.filter((w) => w !== waiting);
        start(waiting.thread.id, waiting.prompt, waiting.thread);
      }
    }
  }

  const dropWaiting = (threadId: string) => {
    const waiting = forFolder.find((w) => w.thread.id === threadId);
    if (!waiting) return false;
    forFolder = forFolder.filter((w) => w !== waiting);
    dispatch({ type: "task-end", threadId, status: "cancelled", result: "" });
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
    turns.has(parentId) ? steer(parentId, text) : start(parentId, text);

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
        input.worktree && worktreeOf(folderOf(parent), input.worktree);
      if (worktree === null)
        return {
          error: `"${input.worktree}" is not a git worktree of this project. Make one first: git worktree add <path> -b <branch>.`,
        };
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
      };
      dispatch({ type: "task-start", thread: child, at: Date.now() });
      if (!review && folderBusy(child))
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
      return start(threadId, text, undefined, images, id);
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
    openSession(projectId, agentId, saved, threadId = crypto.randomUUID()) {
      const agent = agents.find((a) => a.id === agentId);
      if (!agent?.load) return;
      dispatch({ type: "thread-create", id: threadId, projectId, agentId });
      dispatch({ type: "thread-rename", threadId, title: sessionTitle(saved) });
      dispatch({
        type: "agent-events",
        threadId,
        events: [{ type: "session", sessionId: saved.sessionId }],
        at: Date.now(),
      });
      sessionThreads.set(saved.sessionId, threadId);
      const { settings, projects } = state;
      const cwd =
        projects.find((p) => p.id === projectId)?.path ?? process.cwd();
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
