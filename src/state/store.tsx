// Thin React context adapter around the headless orchestrator engine (src/core/engine.ts).
import { useRenderer } from "@opentui/react";
import type { Database } from "bun:sqlite";
import { createContext, useContext, useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import type { TaskHost } from "../agents/mcp/likha-server";
import type { Agent } from "../agents/types";
import { createEngine, type Engine, type EngineActions } from "../core/engine";
import type { AppState } from "./types";

export type Actions = EngineActions;

const StateContext = createContext<AppState | null>(null);
const ActionsContext = createContext<Actions | null>(null);

/** settingsPath and db null: nothing is saved (tests). tasks: likha MCP server host. */
export function AppProvider(props: {
  agents: Agent[];
  tasks?: TaskHost;
  initialState: AppState;
  settingsPath: string | null;
  db: Database | null;
  children: ReactNode;
}) {
  const renderer = useRenderer();
  const engineRef = useRef<Engine | null>(null);
  if (!engineRef.current) {
    engineRef.current = createEngine({
      agents: props.agents,
      tasks: props.tasks,
      initialState: props.initialState,
      settingsPath: props.settingsPath,
      db: props.db,
      onNotify: (message) => renderer.triggerNotification(message, "likha"),
      onQuit: () => renderer.destroy(),
    });
  }
  const engine = engineRef.current;

  useEffect(() => {
    engine.openActive();
    return () => engine.detach();
  }, [engine]);

  const state = useSyncExternalStore(engine.subscribe, engine.getState, engine.getState);

  return (
    <ActionsContext.Provider value={engine}>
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
