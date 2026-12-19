// The app's state lives here: one useReducer, shared through two contexts (spec section 7).
import { useRenderer } from "@opentui/react";
import type { Database } from "bun:sqlite";
import { createContext, useContext, useEffect, useMemo, useReducer, useRef, type ReactNode } from "react";
import { bufferEvents } from "../agents/buffer";
import type { TaskHost, TaskState } from "../agents/likha-mcp";
import { sessionTitle, type Agent, type AgentEvent, type AgentId, type AgentImage, type Attachment, type FormAnswer, type SavedSession } from "../agents/types";
import { handoffText } from "./handoff";
import { saveState } from "./db";
import { reducer } from "./reducer";
import { saveSettings, type Settings, isEnabled } from "./settings";
import { taskReport } from "./tasks";
import type { Action, AppState, TaskStatus, Thread } from "./types";

export type Actions = {
  dispatch: (action: Action) => void;
  /** user-message, then agent.prompt through bufferEvents. false if the thread cannot take a prompt now. */
  send: (threadId: string, text: string, images?: Attachment[]) => boolean;
  cancel: (threadId: string) => void;
  /** Adds the prompt to the thread's queue; it is sent when a turn ends with "end" (SPEC-v1 step 12). */
  queue: (threadId: string, text: string) => void;
  /** Puts the prompt into the running turn (SPEC-v1 step 13). If the agent does not take it: queued while a turn runs, else sent. */
  steer: (threadId: string, text: string) => void;
  /** Takes a queued prompt out and sends it: at once when idle, else it cancels the turn and sends it after. */
  sendNow: (threadId: string, index: number) => void;
  /** Cancels the thread's turn if one runs or waits, then thread-delete. Later events for it change nothing. */
  deleteThread: (threadId: string) => void;
  /** Plan mode on or off; does nothing for an agent without a plan mode (T3 Code: never fake a mode). */
  togglePlan: (threadId: string) => void;
  /** Applies new settings and saves them to the settings file. */
  changeSettings: (settings: Settings) => void;
  /** agent.respond, then approval-resolved. */
  respond: (threadId: string, optionId: string, answer?: FormAnswer) => void; // answer: a questionnaire's
  /** Opens an earlier agent session in a new thread with its history (SPEC-phase2 step 13); the thread is selected. */
  openSession: (projectId: string, agentId: AgentId, session: SavedSession) => void;
  /** The single exit path: flushes the buffers, stops every agent, restores the terminal. */
  quit: () => Promise<void>; // stops the agents, then closes the screen
};

const StateContext = createContext<AppState | null>(null);
const ActionsContext = createContext<Actions | null>(null);

/** How long quit waits for agents to stop before it closes the screen anyway. */
const quitTimeoutMs = 2000;

/** settingsPath and db null: nothing is saved (tests). */
/** tasks: the likha MCP server's host (SPEC-v2 step 6); the provider fills its delegate. */
export function AppProvider(props: { agents: Agent[]; tasks?: TaskHost; initialState: AppState; settingsPath: string | null; db: Database | null; children: ReactNode }) {
  const renderer = useRenderer();
  const [state, dispatch] = useReducer(reducer, props.initialState);
  // NOTE: actions read the latest state through a ref, so their identity never changes.
  const latest = useRef(state);
  latest.current = state;
  // Each new state writes what changed since the last one (SPEC-v1 section 5).
  const saved = useRef(state);
  useEffect(() => {
    if (!props.db || saved.current === state) return;
    try {
      saveState(props.db, saved.current, state);
      saved.current = state;
    } catch (error) {
      console.error("likha: could not save the threads", error);
    }
  }, [state, props.db]);
  // One buffer per running turn. It also marks the turn as live before the reducer has rendered "running".
  const turns = useRef(new Map<string, ReturnType<typeof bufferEvents>>());
  // Settings writes run one after another, so a fast second change can never be overwritten by the first.
  const saving = useRef(Promise.resolve());
  // Thread id → the prompt that Send now sends when the cancelled turn has ended.
  const afterCancel = useRef(new Map<string, string>());
  // Session id → thread, set as the event comes: a tool call can come before the state with the new id has rendered.
  const sessionThreads = useRef(new Map<string, string>());
  // Task id → a tool call (wait, cancel_task) that takes the child's result instead of a wake-up (SPEC-v2 step 7).
  // A parent's turn end drops its claims (null), so a child that ends later wakes the parent.
  const claims = useRef(new Map<string, (state: TaskState | null) => void>());
  // One turn that can edit per folder (SPEC-v2 step 10): thread id → folder of each running turn that can edit,
  // and the edit children that wait for their folder, in order, with their prompt.
  const editing = useRef(new Map<string, string>());
  const forFolder = useRef<{ thread: Thread; prompt: string }[]>([]);

  // The active thread's session opens with no prompt, so its / commands and models show before the first turn
  // (PLAN-inline-subagents phase 1). A new list from any agent redraws the screens.
  const [agentsChanged, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const offs = props.agents.map((agent) => agent.onChange?.(bump));
    return () => offs.forEach((off) => off?.());
  }, [props.agents]);
  useEffect(() => {
    const thread = state.threads.find((t) => t.id === state.activeThreadId);
    const agent = props.agents.find((a) => a.id === thread?.agentId);
    if (!thread || !agent || turns.current.has(thread.id)) return;
    const cwd = state.projects.find((p) => p.id === thread.projectId)?.path ?? process.cwd();
    void agent.open?.({ threadId: thread.id, cwd, permission: thread.permission, plan: thread.plan, sessionId: thread.sessionId, model: thread.model, effort: thread.effort, tools: !thread.parentId });
  }, [state.activeThreadId, props.agents]); // once per thread switch, not on every state change
  // NOTE: a new object only when an agent changed, so the screens read agent.commands again; saving still sees `state`.
  const shown = useMemo(() => (agentsChanged ? { ...state } : state), [state, agentsChanged]);

  const actions = useMemo<Actions>(() => {
    const find = (threadId: string) => {
      const thread = latest.current.threads.find((t) => t.id === threadId);
      return { thread, agent: props.agents.find((a) => a.id === thread?.agentId) };
    };
    // Alerts for a thread the user is not looking at (E-03), as the settings allow.
    const notify = (threadId: string, events: AgentEvent[]) => {
      const { activeThreadId, route, settings, threads } = latest.current;
      if (threadId === activeThreadId && route.name === "main") return;
      const title = threads.find((t) => t.id === threadId)?.title ?? "A thread";
      for (const e of events) {
        const message =
          e.type === "approval-request" && settings.notifyApprovals ? `${title} needs approval`
          : e.type === "done" && e.reason === "end" && settings.notifyTurnEnd ? `${title} finished`
          : e.type === "error" && settings.notifyTurnEnd ? `${title} failed`
          : null;
        if (message) renderer.triggerNotification(message, "likha");
      }
    };
    // send without the status check: after a turn, latest may not have rendered "idle" yet, but the
    // reducer applies the turn's "done" before this user-message, so the reducer's own check still holds.
    // thread: a child that task-start added this moment, before latest has rendered it.
    const start = (threadId: string, text: string, added?: Thread, images?: Attachment[]): boolean => {
      const found = find(threadId);
      const thread = found.thread ?? added;
      const agent = found.agent ?? props.agents.find((a) => a.id === added?.agentId);
      if (!thread || !agent || (!text.trim() && !images?.length) || turns.current.has(threadId)) return false;
      const cwd = folderOf(thread);
      // SPEC-phase2 step 25: after a switch, the first prompt carries what the new agent missed. The agent switched
      // away from last is the one that saw the most messages.
      // It stays pending until the agent says the prompt with it was sent (audit finding 2).
      let context: string | undefined;
      let fullContext: string | undefined;
      if (thread.handoffFrom !== undefined) {
        const last = Object.entries(thread.agentSessions ?? {}).sort((a, b) => b[1].seen - a[1].seen)[0]?.[0];
        const label = (id?: string) => props.agents.find((a) => a.id === id)?.label ?? id ?? "another agent";
        const opts = { from: label(last), to: agent.label, cwd };
        context = handoffText(thread.messages.slice(thread.handoffFrom), opts) ?? undefined;
        // A resume can fail and give a new session: that one needs it all (audit finding 3).
        if (thread.handoffFrom > 0) fullContext = handoffText(thread.messages, opts) ?? undefined;
      }
      dispatch({ type: "user-message", threadId, text, at: Date.now(), images });
      const buffer = bufferEvents((events) => {
        notify(threadId, events);
        dispatch({ type: "agent-events", threadId, events, at: Date.now() });
      });
      turns.current.set(threadId, buffer);
      if (!thread.plan && thread.task?.mode !== "review") editing.current.set(threadId, cwd);
      let ended: "end" | "cancelled" | "error" = "error"; // a prompt that resolves without done counts as failed
      let reply = ""; // a child's result: its last reply, after its last tool call
      let failure = "";
      const emit = (event: AgentEvent) => {
        if (event.type === "done") ended = event.reason;
        if (event.type === "error") (ended = "error"), (failure = event.message);
        if (event.type === "session") sessionThreads.current.set(event.sessionId, threadId);
        if (event.type === "context-sent") return dispatch({ type: "handoff-sent", threadId });
        if (event.type === "text") reply += event.delta;
        if (event.type === "tool-call" && (event.call.status === "pending" || event.call.status === "running") && reply) reply = "";
        buffer.push(event);
      };
      void agent.prompt({ threadId, cwd, text, images, context, permission: thread.permission, plan: thread.plan, sessionId: thread.sessionId, model: thread.model, effort: thread.effort, tools: !thread.parentId, fullContext }, emit).then(() => {
        buffer.stop();
        turns.current.delete(threadId);
        editing.current.delete(threadId);
        // This turn's waiting tool calls are gone (Esc, Send now, an error): nobody reads their result.
        for (const [taskId, take] of claims.current) if (find(taskId).thread?.parentId === threadId) take(null);
        startWaiting();
        if (thread.parentId && thread.task) {
          const status: TaskStatus = ended === "end" ? "done" : ended === "cancelled" ? "cancelled" : "failed";
          const result = ended === "error" ? failure || "The turn failed." : reply.trim();
          dispatch({ type: "task-end", threadId, status, result });
          const claim = claims.current.get(threadId);
          claims.current.delete(threadId);
          claim?.({ taskId: threadId, status, result });
          const child = find(threadId).thread ?? thread; // the model event may have named the model by now
          // Someone stopped it on purpose (Esc, cancel_task): no wake-up; the child's card and thread show "cancelled".
          const cancelled = status === "cancelled";
          // A waiting tool call (wait, cancel_task) got the result. A parent's turn end drops its claims, so a claim is a live call.
          const readByToolCall = Boolean(claim);
          if (!cancelled && !readByToolCall) wake(thread.parentId, taskReport({ ...child, task: { ...thread.task, status, result } }));
        }
        // Send now's prompt goes first; else a turn that ended well sends the queue's first. Esc or an error keeps the queue.
        const next = afterCancel.current.get(threadId);
        afterCancel.current.delete(threadId);
        if (next !== undefined) return void start(threadId, next);
        const queued = latest.current.queues[threadId]?.[0];
        if (ended !== "end" || queued === undefined) return;
        dispatch({ type: "queue-remove", threadId, index: 0 });
        start(threadId, queued);
      });
      return true;
    };
    const folderOf = (thread: Thread) => latest.current.projects.find((p) => p.id === thread.projectId)?.path ?? process.cwd();
    const folderBusy = (thread: Thread) => [...editing.current.values()].includes(folderOf(thread));
    // Starts each waiting edit child whose folder is free, in order; a deleted one is dropped.
    function startWaiting() {
      for (const waiting of [...forFolder.current]) {
        if (!find(waiting.thread.id).thread) forFolder.current = forFolder.current.filter((w) => w !== waiting);
        else if (!folderBusy(waiting.thread)) {
          forFolder.current = forFolder.current.filter((w) => w !== waiting);
          start(waiting.thread.id, waiting.prompt, waiting.thread);
        }
      }
    }
    // A waiting edit child that is cancelled leaves the line and ends as cancelled, without a turn.
    const dropWaiting = (threadId: string) => {
      const waiting = forFolder.current.find((w) => w.thread.id === threadId);
      if (!waiting) return false;
      forFolder.current = forFolder.current.filter((w) => w !== waiting);
      dispatch({ type: "task-end", threadId, status: "cancelled", result: "" });
      return true;
    };
    // Into the running turn when the agent can steer it, else queued; an idle thread gets it as a prompt.
    const steer = (threadId: string, text: string) => {
      const { agent } = find(threadId);
      if (!text.trim()) return;
      if (!agent?.canSteer) return dispatch({ type: "queue-add", threadId, text });
      void agent.steer(threadId, text).then((taken) => {
        if (taken) {
          turns.current.get(threadId)?.stop(); // flushes the events so far, so the prompt shows after them
          return dispatch({ type: "user-steer", threadId, text, at: Date.now() });
        }
        if (turns.current.has(threadId)) dispatch({ type: "queue-add", threadId, text });
        else start(threadId, text); // the turn ended meanwhile
      });
    };
    // A child's report wakes its parent (SPEC-v2 section 6): at once when idle, into the turn while it runs.
    const wake = (parentId: string, text: string) => (turns.current.has(parentId) ? steer(parentId, text) : start(parentId, text));
    const parentOf = (sessionId: string) => {
      const known = sessionThreads.current.get(sessionId);
      return latest.current.threads.find((t) => (known ? t.id === known : t.sessionId === sessionId));
    };
    const taskOf = (sessionId: string, taskId: string): Thread | { error: string } => {
      const parent = parentOf(sessionId);
      const child = parent && latest.current.threads.find((t) => t.id === taskId && t.parentId === parent.id);
      return child ?? { error: `Unknown task "${taskId}": not a task of this thread.` };
    };
    const stateOf = (child: Thread): TaskState => {
      const status = child.task!.status === "running" && child.status === "waiting" ? "waiting-approval" : child.task!.status;
      return { taskId: child.id, status, ...(child.task!.result !== undefined ? { result: child.task!.result } : {}) };
    };
    // Resolves with the task's state when it ends within ms, else null; a later end then wakes the parent as usual.
    const claim = (taskId: string, ms: number) =>
      new Promise<TaskState | null>((resolve) => {
        const timer = setTimeout(() => (claims.current.delete(taskId), resolve(null)), ms);
        claims.current.set(taskId, (state) => (clearTimeout(timer), claims.current.delete(taskId), resolve(state)));
      });
    if (props.tasks) {
      // SPEC-providers step 6: an agent turned off in its provider dialog is not offered to the agent either.
      props.tasks.agents = () => props.agents.filter((a) => isEnabled(latest.current.settings, a.id));
      props.tasks.wait = (taskId, ms) => (turns.current.has(taskId) ? claim(taskId, ms) : Promise.resolve(null));
      props.tasks.status = (sessionId, taskId) => {
        const child = taskOf(sessionId, taskId);
        return "error" in child ? child : stateOf(child);
      };
      props.tasks.cancel = async (sessionId, taskId) => {
        const child = taskOf(sessionId, taskId);
        if ("error" in child) return child;
        if (dropWaiting(taskId)) return { taskId, status: "cancelled", result: "" };
        if (!turns.current.has(taskId)) return stateOf(child);
        const ended = claim(taskId, 10_000);
        find(taskId).agent?.cancel(taskId);
        return (await ended) ?? { taskId, status: "running" };
      };
      props.tasks.delegate = (sessionId, input) => {
        const parent = parentOf(sessionId);
        if (!parent) return { error: "This session is not a likha thread." };
        if (parent.parentId) return { error: "A child thread cannot delegate (depth 1)." };
        if (input.wait && input.mode === "edit") return { error: 'wait is only for mode "review": an edit task waits for the folder while this turn runs.' };
        const agentId = input.agent ?? parent.agentId;
        const on = props.tasks!.agents();
        const agent = on.find((a) => a.id === agentId);
        if (!agent) return { error: `Unknown agent "${agentId}". Valid ids: ${on.map((a) => a.id).join(", ")}.` };
        const model = input.model ?? (agentId === parent.agentId ? parent.model : undefined);
        if (model && agent.models.length && !agent.models.some((m) => m.id === model))
          return { error: `Unknown model "${model}" for ${agentId}. Valid ids: ${agent.models.map((m) => m.id).join(", ")}.` };
        // Never wider than the parent: a parent in plan mode only gets review children (SPEC-v2 section 4).
        const review = input.mode === "review" || parent.plan;
        const permission = review && !agent.planMode ? "supervised" : agent.permissions.includes(parent.permission) ? parent.permission : "supervised";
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
          effort: parent.effort,
          parentId: parent.id,
          task: { title, mode: review ? "review" : "edit", status: "running" },
        };
        dispatch({ type: "task-start", thread: child, at: Date.now() });
        // An edit child waits while another turn edits in its folder (its card says so); review children run at once.
        if (!review && folderBusy(child)) forFolder.current.push({ thread: child, prompt: input.prompt });
        else start(child.id, input.prompt, child);
        return { taskId: child.id, status: "running" };
      };
    }
    return {
      dispatch,
      send(threadId, text, images) {
        const { thread } = find(threadId);
        if (thread?.status === "running" || thread?.status === "waiting") return false;
        return start(threadId, text, undefined, images);
      },
      queue(threadId, text) {
        dispatch({ type: "queue-add", threadId, text });
      },
      steer,
      sendNow(threadId, index) {
        const text = latest.current.queues[threadId]?.[index];
        if (text === undefined) return;
        dispatch({ type: "queue-remove", threadId, index });
        if (!turns.current.has(threadId)) return void start(threadId, text);
        // A second Send now before the turn ends: the first prompt goes back to the queue's front, so it runs next.
        const earlier = afterCancel.current.get(threadId);
        if (earlier !== undefined) dispatch({ type: "queue-add", threadId, text: earlier, front: true });
        afterCancel.current.set(threadId, text);
        find(threadId).agent?.cancel(threadId);
      },
      cancel(threadId) {
        if (!dropWaiting(threadId)) find(threadId).agent?.cancel(threadId);
      },
      openSession(projectId, agentId, saved) {
        const agent = props.agents.find((a) => a.id === agentId);
        if (!agent?.load) return;
        const threadId = crypto.randomUUID();
        dispatch({ type: "thread-create", id: threadId, projectId, agentId });
        dispatch({ type: "thread-rename", threadId, title: sessionTitle(saved) });
        dispatch({ type: "agent-events", threadId, events: [{ type: "session", sessionId: saved.sessionId }], at: Date.now() });
        sessionThreads.current.set(saved.sessionId, threadId);
        const { settings, projects } = latest.current;
        const cwd = projects.find((p) => p.id === projectId)?.path ?? process.cwd();
        // No prompt while it loads; the replay goes in at once (one dispatch), not paced as a live reply.
        turns.current.set(threadId, { push: () => {}, stop: () => {} });
        const events: AgentEvent[] = [];
        void agent
          .load({ threadId, cwd, permission: settings.defaultPermission, plan: settings.defaultPlan && agent.planMode, sessionId: saved.sessionId, tools: true }, (e) => events.push(e))
          .then(() => {
            turns.current.delete(threadId);
            const failed = events.some((e) => e.type === "error");
            if (!failed) events.push({ type: "notice", text: "The earlier session goes on here." });
            dispatch({ type: "agent-events", threadId, events, at: Date.now() });
          });
      },
      deleteThread(threadId) {
        if (!find(threadId).thread) return;
        // Its children are deleted with it, so their turns stop too (SPEC-v2 section 7).
        const ids = [threadId, ...latest.current.threads.filter((t) => t.parentId === threadId).map((t) => t.id)];
        for (const id of ids) {
          const { thread, agent } = find(id);
          if (turns.current.has(id) || thread?.status === "running" || thread?.status === "waiting") agent?.cancel(id);
          agent?.forget(id);
        }
        dispatch({ type: "thread-delete", threadId });
      },
      changeSettings(settings) {
        dispatch({ type: "settings", settings });
        const path = props.settingsPath;
        if (!path) return;
        saving.current = saving.current
          .then(() => saveSettings(settings, path))
          .catch((error) => console.error("likha: could not save the settings", error));
      },
      togglePlan(threadId) {
        if (find(threadId).agent?.planMode) dispatch({ type: "plan-toggle", threadId });
      },
      respond(threadId, optionId, answer) {
        const { thread, agent } = find(threadId);
        const request = thread?.approval;
        if (!thread || !request) return;
        agent?.respond(threadId, request.id, optionId, answer);
        dispatch({ type: "approval-resolved", threadId });
      },
      async quit() {
        for (const buffer of turns.current.values()) buffer.stop();
        try {
          if (props.db) saveState(props.db, null, latest.current, true); // also the running threads; they load as ended
        } catch (error) {
          console.error("likha: could not save the threads", error);
        }
        // Wait until every agent has stopped its processes (Phase 2: no orphan process), but not forever.
        const stopped = Promise.allSettled(props.agents.map((agent) => agent.dispose()));
        await Promise.race([stopped, Bun.sleep(quitTimeoutMs)]);
        // A clean close moves the write-ahead log into likha.db and deletes likha.db-wal (feedback.md E1).
        props.db?.close();
        renderer.destroy();
      },
    };
  }, [props.agents, props.tasks, props.settingsPath, props.db, renderer]);

  return (
    <ActionsContext.Provider value={actions}>
      <StateContext.Provider value={shown}>{props.children}</StateContext.Provider>
    </ActionsContext.Provider>
  );
}

export function useAppState(): AppState {
  const state = useContext(StateContext);
  if (!state) throw new Error("useAppState needs <AppProvider>");
  return state;
}

export function useActions(): Actions {
  const actions = useContext(ActionsContext);
  if (!actions) throw new Error("useActions needs <AppProvider>");
  return actions;
}
