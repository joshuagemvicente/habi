// The app's state lives here: one useReducer, shared through two contexts (spec section 7).
import { useRenderer } from "@opentui/react";
import type { Database } from "bun:sqlite";
import { createContext, useContext, useEffect, useMemo, useReducer, useRef, type ReactNode } from "react";
import { bufferEvents } from "../agents/buffer";
import type { Agent, AgentEvent } from "../agents/types";
import { saveState } from "./db";
import { reducer } from "./reducer";
import { saveSettings, type Settings } from "./settings";
import type { Action, AppState } from "./types";

export type Actions = {
  dispatch: (action: Action) => void;
  /** user-message, then agent.prompt through bufferEvents. false if the thread cannot take a prompt now. */
  send: (threadId: string, text: string) => boolean;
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
  respond: (threadId: string, optionId: string) => void;
  /** The single exit path: flushes the buffers, stops every agent, restores the terminal. */
  quit: () => Promise<void>; // stops the agents, then closes the screen
};

const StateContext = createContext<AppState | null>(null);
const ActionsContext = createContext<Actions | null>(null);

/** How long quit waits for agents to stop before it closes the screen anyway. */
const quitTimeoutMs = 2000;

/** settingsPath and db null: nothing is saved (tests). */
export function AppProvider(props: { agents: Agent[]; initialState: AppState; settingsPath: string | null; db: Database | null; children: ReactNode }) {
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
    const start = (threadId: string, text: string): boolean => {
      const { thread, agent } = find(threadId);
      if (!thread || !agent || !text.trim() || turns.current.has(threadId)) return false;
      const cwd = latest.current.projects.find((p) => p.id === thread.projectId)?.path ?? process.cwd();
      dispatch({ type: "user-message", threadId, text, at: Date.now() });
      const buffer = bufferEvents((events) => {
        notify(threadId, events);
        dispatch({ type: "agent-events", threadId, events, at: Date.now() });
      });
      turns.current.set(threadId, buffer);
      let ended: "end" | "cancelled" | "error" = "error"; // a prompt that resolves without done counts as failed
      const emit = (event: AgentEvent) => {
        if (event.type === "done") ended = event.reason;
        if (event.type === "error") ended = "error";
        buffer.push(event);
      };
      void agent.prompt({ threadId, cwd, text, permission: thread.permission, plan: thread.plan, sessionId: thread.sessionId, model: thread.model, tools: !thread.parentId }, emit).then(() => {
        buffer.stop();
        turns.current.delete(threadId);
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
    return {
      dispatch,
      send(threadId, text) {
        const { thread } = find(threadId);
        if (thread?.status === "running" || thread?.status === "waiting") return false;
        return start(threadId, text);
      },
      queue(threadId, text) {
        dispatch({ type: "queue-add", threadId, text });
      },
      steer(threadId, text) {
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
      },
      sendNow(threadId, index) {
        const text = latest.current.queues[threadId]?.[index];
        if (text === undefined) return;
        dispatch({ type: "queue-remove", threadId, index });
        if (!turns.current.has(threadId)) return void start(threadId, text);
        afterCancel.current.set(threadId, text); // a second Send now before the turn ends replaces the first
        find(threadId).agent?.cancel(threadId);
      },
      cancel(threadId) {
        find(threadId).agent?.cancel(threadId);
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
      respond(threadId, optionId) {
        const { thread, agent } = find(threadId);
        const request = thread?.approval;
        if (!thread || !request) return;
        agent?.respond(threadId, request.id, optionId);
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
  }, [props.agents, props.settingsPath, props.db, renderer]);

  return (
    <ActionsContext.Provider value={actions}>
      <StateContext.Provider value={state}>{props.children}</StateContext.Provider>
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
