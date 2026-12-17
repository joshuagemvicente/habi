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
    return {
      dispatch,
      send(threadId, text) {
        const { thread, agent } = find(threadId);
        if (!thread || !agent || !text.trim() || turns.current.has(threadId)) return false;
        if (thread.status === "running" || thread.status === "waiting") return false;
        const cwd = latest.current.projects.find((p) => p.id === thread.projectId)?.path ?? process.cwd();
        dispatch({ type: "user-message", threadId, text, at: Date.now() });
        const buffer = bufferEvents((events) => {
          notify(threadId, events);
          dispatch({ type: "agent-events", threadId, events, at: Date.now() });
        });
        turns.current.set(threadId, buffer);
        void agent.prompt({ threadId, cwd, text, permission: thread.permission, plan: thread.plan, sessionId: thread.sessionId }, buffer.push).then(() => {
          buffer.stop();
          turns.current.delete(threadId);
        });
        return true;
      },
      cancel(threadId) {
        find(threadId).agent?.cancel(threadId);
      },
      deleteThread(threadId) {
        const { thread, agent } = find(threadId);
        if (!thread) return;
        if (turns.current.has(threadId) || thread.status === "running" || thread.status === "waiting") agent?.cancel(threadId);
        agent?.forget(threadId);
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
