// Thin React context adapter around the Phase 3 ServiceClient (src/core/service-client.ts).
// When no external ClientLink is provided (e.g. unit/app tests), spins up an in-memory ServiceCore
// so every test exercises the exact service protocol without sockets or child processes.
import { useRenderer } from "@opentui/react";
import type { Database } from "bun:sqlite";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { TaskHost } from "../agents/mcp/habi-server";
import type { AgentInstance } from "../agents/instance";
import type { Agent, AgentId } from "../agents/types";
import type { AgentMeta } from "../core/protocol";
import { createServiceCore, type ClientLink } from "../core/service";
import {
  createServiceClient,
  type ServiceClient,
  type Unsent,
} from "../core/service-client";
import { hasNotifications, rexNotification } from "../core/terminal";
import type { AppState } from "./types";

export type Actions = Omit<ServiceClient, "subscribe">;

const StateContext = createContext<AppState | null>(null);
const ActionsContext = createContext<Actions | null>(null);
const AgentMetaContext = createContext<Readonly<Record<AgentId, AgentMeta>>>(
  {},
);

/** What this terminal sent and has no confirmation for, and why it cannot send now. */
type Delivery = { unsent: readonly Unsent[]; connection: string };
const DeliveryContext = createContext<Delivery>({ unsent: [], connection: "" });

/** settingsPath and db null: nothing is saved (tests). link: connects to a shared or background service. */
export function AppProvider(props: {
  agents: Agent[];
  tasks?: TaskHost;
  makeAgent?: (instance: AgentInstance) => Agent;
  initialState: AppState;
  settingsPath: string | null;
  db: Database | null;
  link?: ClientLink;
  openPath?: string;
  reconnect?: () => Promise<ClientLink>;
  onBell?: () => void;
  children: ReactNode;
}) {
  const renderer = useRenderer();
  const ringBell = props.onBell ?? (() => void process.stdout.write("\x07"));
  const clientRef = useRef<ServiceClient | null>(null);
  const focused = useRef(true); // until the terminal reports that it lost the focus; some never do
  if (!clientRef.current) {
    const initialState: AppState = {
      ...props.initialState,
      capabilities: props.initialState.capabilities ?? renderer.capabilities,
    };
    const ownedService = props.link
      ? null
      : createServiceCore({
          agents: props.agents,
          tasks: props.tasks,
          createAgent: props.makeAgent,
          initialState,
          settingsPath: props.settingsPath,
          db: props.db,
        });
    const link = props.link ?? ownedService!.connectInMemory();
    clientRef.current = createServiceClient({
      link,
      openPath: props.openPath,
      reconnect: props.reconnect,
      initialState,
      agents: props.agents,
      onOpenThread: ownedService
        ? (threadId) => ownedService.engine.openThread(threadId)
        : undefined,
      stopOwnedService: ownedService ? () => ownedService.stop() : undefined,
      isFocused: () => focused.current,
      onNotify: (message) => {
        const current = clientRef.current?.getState();
        const rex = rexNotification(current?.capabilities ?? null, message);
        if (rex) {
          if (!renderer.isDestroyed) process.stdout.write(rex); // nothing for the shell once the screen is closed
        } else if (hasNotifications(current?.capabilities ?? null)) {
          try {
            renderer.triggerNotification(message, "habi");
          } catch {} // throws while the terminal is not up; a missed note must not stop the reconnect that sent it
        } else if ((current?.settings.notifyFallback ?? "bell") === "bell") {
          ringBell();
        }
      },
      onQuit: () => renderer.destroy(),
    });
  }
  const client = clientRef.current;

  useEffect(() => {
    client.openActive();
    const onCapabilities = (
      capabilities: NonNullable<AppState["capabilities"]>,
    ) => {
      client.dispatch({ type: "capabilities", capabilities });
    };
    if (
      renderer.capabilities &&
      client.getState().capabilities !== renderer.capabilities
    ) {
      client.dispatch({
        type: "capabilities",
        capabilities: renderer.capabilities,
      });
    }
    renderer.on("capabilities", onCapabilities);
    const onFocus = () => void (focused.current = true);
    const onBlur = () => void (focused.current = false);
    renderer.on("focus", onFocus);
    renderer.on("blur", onBlur);
    return () => {
      renderer.off("capabilities", onCapabilities);
      renderer.off("focus", onFocus);
      renderer.off("blur", onBlur);
      client.detach();
    };
  }, [client, renderer]);

  const state = useSyncExternalStore(
    client.subscribe,
    client.getState,
    client.getState,
  );
  const agentMeta = useSyncExternalStore(
    client.subscribe,
    client.getAgentMeta,
    client.getAgentMeta,
  );

  const unsent = useSyncExternalStore(client.subscribe, client.getUnsent);
  const connection = useSyncExternalStore(
    client.subscribe,
    client.getConnection,
  );
  const delivery = useMemo(
    () => ({ unsent, connection }),
    [unsent, connection],
  );

  return (
    <ActionsContext.Provider value={client}>
      <AgentMetaContext.Provider value={agentMeta}>
        <DeliveryContext.Provider value={delivery}>
          <StateContext.Provider value={state}>
            {props.children}
          </StateContext.Provider>
        </DeliveryContext.Provider>
      </AgentMetaContext.Provider>
    </ActionsContext.Provider>
  );
}

export function useAgentMeta(): Readonly<Record<AgentId, AgentMeta>> {
  return useContext(AgentMetaContext);
}

export function useDelivery(): Delivery {
  return useContext(DeliveryContext);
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
