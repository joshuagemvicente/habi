// Thin React context adapter around the headless orchestrator engine (src/core/engine.ts).
import { useRenderer } from "@opentui/react";
import type { Database } from "bun:sqlite";
import { createContext, useContext, useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import type { TaskHost } from "../agents/mcp/habi-server";
import type { Agent } from "../agents/types";
import { createEngine, type Engine, type EngineActions } from "../core/engine";
import { hasNotifications } from "../core/terminal";
import type { AppState } from "./types";

export type Actions = EngineActions;

const StateContext = createContext<AppState | null>(null);
const ActionsContext = createContext<Actions | null>(null);

/** settingsPath and db null: nothing is saved (tests). tasks: habi MCP server host. */
export function AppProvider(props: {
  agents: Agent[];
  tasks?: TaskHost;
  initialState: AppState;
  settingsPath: string | null;
  db: Database | null;
  onBell?: () => void;
  children: ReactNode;
}) {
  const renderer = useRenderer();
  const ringBell = props.onBell ?? (() => void process.stdout.write("\x07"));
  const engineRef = useRef<Engine | null>(null);
  if (!engineRef.current) {
    engineRef.current = createEngine({
      agents: props.agents,
      tasks: props.tasks,
      initialState: { ...props.initialState, capabilities: props.initialState.capabilities ?? renderer.capabilities },
      settingsPath: props.settingsPath,
      db: props.db,
      onNotify: (message) => {
        const current = engineRef.current?.getState();
        if (hasNotifications(current?.capabilities ?? null)) {
          renderer.triggerNotification(message, "habi");
        } else if ((current?.settings.notifyFallback ?? "bell") === "bell") {
          ringBell();
        }
      },
      onQuit: () => renderer.destroy(),
    });
  }
  const engine = engineRef.current;

  useEffect(() => {
    engine.openActive();
    const onCapabilities = (capabilities: NonNullable<AppState["capabilities"]>) => {
      engine.dispatch({ type: "capabilities", capabilities });
    };
    if (renderer.capabilities && engine.getState().capabilities !== renderer.capabilities) {
      engine.dispatch({ type: "capabilities", capabilities: renderer.capabilities });
    }
    renderer.on("capabilities", onCapabilities);
    return () => {
      renderer.off("capabilities", onCapabilities);
      engine.detach();
    };
  }, [engine, renderer]);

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
