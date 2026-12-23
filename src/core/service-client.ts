// Phase 3 Part A (Step 4): client-side store adapter speaking the v1 service protocol over a ClientLink.
// UI actions stay local per terminal (focus, route, sidebarCursor, filters, capabilities);
// domain actions and orchestrator commands go to the service as `command` frames;
// incoming `snapshot` and `event` frames advance local state through the same pure reducer.
import type {
  Agent,
  AgentEvent,
  AgentId,
  Attachment,
  FormAnswer,
  SavedSession,
} from "../agents/types";
import { reducer } from "../state/reducer";
import type { Action, AppState, SidebarCursor } from "../state/types";
import type { EngineActions } from "./engine";
import {
  isUiAction,
  PROTOCOL_VERSION,
  type AgentMeta,
  type Command,
  type DomainAction,
  type DomainState,
  type ServiceFrame,
} from "./protocol";
import type { ClientLink } from "./service";
import type { Settings } from "./settings";

export type ServiceClientOptions = {
  link: ClientLink;
  initialState: AppState;
  clientId?: string;
  /** Optional local agents (used in tests / in-memory mode so agent getter updates trigger re-renders). */
  agents?: Agent[];
  /** Called when a background thread emits an approval request or finishes/fails. */
  onNotify?: (message: string) => void;
  /** Called when the active thread changes (used to warm up sessions in in-memory mode). */
  onOpenThread?: (threadId: string) => void;
  /** Called when quit() finishes closing this client (and optional owned service). */
  onQuit?: () => void;
  /** Optional teardown hook for an owned in-memory service (tests). Not set for external daemon links. */
  stopOwnedService?: () => Promise<void>;
  /** Reconnects (or restarts) the background service after the link drops. Not set: a dropped link stays dropped. */
  reconnect?: () => Promise<ClientLink>;
};

export type AckResult = { commandId: string; ok: boolean; error?: string };

export type ServiceClient = EngineActions & {
  readonly clientId: string;
  getState: () => AppState;
  getAgentMeta: () => Readonly<Record<AgentId, AgentMeta>>;
  getLastSeq: () => number | undefined;
  isSynced: () => boolean;
  subscribe: (listener: () => void) => () => void;
  openActive: () => void;
  /** Sends a raw protocol command and resolves with the service's ack frame. */
  sendCommand: (cmd: Command, commandId?: string) => Promise<AckResult>;
  /** Restarts an agent's process after a sign-in change. Rejects with what to do when the service cannot. */
  restartAgent: (agentId: AgentId) => Promise<void>;
  detach: () => void;
};

function reconcileCursor(
  cursor: SidebarCursor,
  state: AppState,
): SidebarCursor {
  if (
    cursor.kind === "thread" &&
    state.threads.some((t) => t.id === cursor.threadId)
  )
    return cursor;
  if (
    cursor.kind === "group" &&
    (cursor.groupId === null ||
      state.groups.some((g) => g.id === cursor.groupId))
  )
    return cursor;
  const active = state.activeThreadId;
  return active
    ? { kind: "thread", threadId: active }
    : { kind: "group", groupId: null };
}

function mergeSnapshot(prev: AppState, domain: DomainState): AppState {
  const activeStillExists =
    prev.activeThreadId !== null &&
    domain.threads.some((t) => t.id === prev.activeThreadId);
  const activeThreadId = activeStillExists
    ? prev.activeThreadId
    : (domain.threads[0]?.id ?? null);
  const merged: AppState = {
    ...prev,
    ...domain,
    activeThreadId,
  };
  return {
    ...merged,
    sidebarCursor: reconcileCursor(prev.sidebarCursor, merged),
  };
}

export function createServiceClient(
  options: ServiceClientOptions,
): ServiceClient {
  const {
    agents = [],
    onNotify,
    onOpenThread,
    onQuit,
    stopOwnedService,
    reconnect,
  } = options;
  let link = options.link;
  let quitting = false;
  let down = false; // the link closed and no new one is attached yet: a command sent now would never be acked
  const clientId = options.clientId ?? crypto.randomUUID();

  let state = options.initialState;
  let agentMeta: Readonly<Record<AgentId, AgentMeta>> = {};
  let lastSeq: number | undefined;
  let synced = false;
  let lastOpenedThreadId: string | null = null;
  let expectingSessionThread = false;

  const listeners = new Set<() => void>();
  const ownCreatedThreads = new Set<string>();
  const pendingAcks = new Map<string, (ack: AckResult) => void>();

  const emitChange = () => listeners.forEach((l) => l());

  const openActive = () => {
    const activeId = state.activeThreadId;
    if (!activeId || activeId === lastOpenedThreadId) return;
    lastOpenedThreadId = activeId;
    if (onOpenThread) {
      onOpenThread(activeId);
    } else {
      void sendCommand({ type: "open-thread", threadId: activeId });
    }
  };

  const notifyForEvents = (threadId: string, events: AgentEvent[]) => {
    if (!onNotify) return;
    if (threadId === state.activeThreadId && state.route.name === "main")
      return;
    const title =
      state.threads.find((t) => t.id === threadId)?.title ?? "A thread";
    for (const e of events) {
      const message =
        e.type === "approval-request" && state.settings.notifyApprovals
          ? `${title} needs approval`
          : e.type === "done" &&
              e.reason === "end" &&
              state.settings.notifyTurnEnd
            ? `${title} finished`
            : e.type === "error" && state.settings.notifyTurnEnd
              ? `${title} failed`
              : null;
      if (message) onNotify(message);
    }
  };

  const applyDomainEvent = (action: DomainAction) => {
    if (action.type === "agent-events")
      notifyForEvents(action.threadId, action.events);

    const prev = state;
    const next = reducer(prev, action);
    if (next === prev) return;

    const isOwnCreate =
      action.type === "thread-create" &&
      (ownCreatedThreads.delete(action.id) ||
        (expectingSessionThread && ((expectingSessionThread = false), true)));

    if (isOwnCreate) {
      state = next;
    } else {
      // Preserve this terminal's local UI state when domain events arrive (especially from other terminals).
      const prevActiveStillExists =
        prev.activeThreadId !== null &&
        next.threads.some((t) => t.id === prev.activeThreadId);
      const activeThreadId = prevActiveStillExists
        ? prev.activeThreadId
        : next.activeThreadId;
      const merged: AppState = {
        ...next,
        activeThreadId,
        route: prev.route,
        focus: prev.focus,
        sidebarFilter: prev.sidebarFilter,
        sidebarMenu: prev.sidebarMenu,
        queuePick: prev.queuePick,
        capabilities: prev.capabilities,
      };
      state = {
        ...merged,
        sidebarCursor: reconcileCursor(prev.sidebarCursor, merged),
      };
    }

    if (state.activeThreadId !== prev.activeThreadId) openActive();
    emitChange();
  };

  const handleServiceFrame = (frame: ServiceFrame) => {
    switch (frame.type) {
      case "welcome":
        if (frame.agents) {
          const next: Record<AgentId, AgentMeta> = {};
          for (const a of frame.agents) next[a.id] = a;
          agentMeta = next;
          emitChange();
        }
        return;

      case "snapshot":
        lastSeq = frame.seq;
        state = mergeSnapshot(state, frame.state);
        emitChange();
        return;

      case "event":
        if (lastSeq !== undefined && frame.seq <= lastSeq) return; // already applied
        if (lastSeq !== undefined && frame.seq > lastSeq + 1) {
          // Gap detected: ask the service to replay missed events or send a fresh snapshot.
          synced = false;
          link.send({
            v: PROTOCOL_VERSION,
            type: "subscribe",
            afterSeq: lastSeq,
          });
          return;
        }
        lastSeq = frame.seq;
        applyDomainEvent(frame.action);
        return;

      case "synced":
        synced = true;
        openActive();
        return;

      case "agent-meta": {
        const next: Record<AgentId, AgentMeta> = {};
        for (const a of frame.agents) next[a.id] = a;
        agentMeta = next;
        emitChange();
        return;
      }

      case "ack": {
        const resolve = pendingAcks.get(frame.commandId);
        if (resolve) {
          pendingAcks.delete(frame.commandId);
          resolve({
            commandId: frame.commandId,
            ok: frame.ok,
            error: frame.error,
          });
        }
        return;
      }
    }
  };

  let unsubFrame = link.onFrame(handleServiceFrame);
  let unsubClose: (() => void) | undefined;

  // The service went away (crash, stop, restart): fail the commands it will never ack, then connect again
  // and take a fresh snapshot, so the screen never sits on a dead socket.
  const onLinkClosed = (reason?: string) => {
    if (quitting) return;
    synced = false;
    down = true;
    for (const [id, resolve] of pendingAcks)
      resolve({
        commandId: id,
        ok: false,
        error: `Service disconnected (${reason ?? "closed"}).`,
      });
    pendingAcks.clear();
    // A version mismatch would close every new link too: say so once instead of looping.
    if (!reconnect || reason?.includes("version mismatch"))
      return void onNotify?.(
        `habi service disconnected: ${reason ?? "closed"}`,
      );
    onNotify?.("habi service disconnected; reconnecting");
    void (async () => {
      for (let wait = 250; !quitting; wait = Math.min(wait * 2, 5000)) {
        try {
          const next = await reconnect();
          if (quitting) return next.close();
          unsubFrame();
          unsubClose?.();
          link = next;
          down = false;
          unsubFrame = link.onFrame(handleServiceFrame);
          unsubClose = link.onClose?.(onLinkClosed);
          lastSeq = undefined; // a new service counts from 0 again: take its snapshot, not a replay
          lastOpenedThreadId = null; // the new service has no session open yet
          link.send({ v: PROTOCOL_VERSION, type: "hello", clientId });
          link.send({ v: PROTOCOL_VERSION, type: "subscribe" });
          return;
        } catch {
          await Bun.sleep(wait);
        }
      }
    })();
  };
  unsubClose = link.onClose?.(onLinkClosed);
  const agentUnsubs = agents.map((agent) =>
    agent.onChange?.(() => {
      state = { ...state };
      emitChange();
    }),
  );

  const sendCommand = (
    cmd: Command,
    commandId: string = crypto.randomUUID(),
  ): Promise<AckResult> => {
    if (down || quitting)
      return Promise.resolve({
        commandId,
        ok: false,
        error: "Service disconnected.",
      });
    if (cmd.type === "thread-create") ownCreatedThreads.add(cmd.id);
    if (cmd.type === "open-session") expectingSessionThread = true;
    return new Promise<AckResult>((resolve) => {
      pendingAcks.set(commandId, resolve);
      link.send({ v: PROTOCOL_VERSION, type: "command", commandId, cmd });
    });
  };

  // Handshake and initial catch-up subscription immediately on creation.
  link.send({ v: PROTOCOL_VERSION, type: "hello", clientId });
  link.send({ v: PROTOCOL_VERSION, type: "subscribe" });

  const dispatch = (action: Action) => {
    if (isUiAction(action)) {
      const prev = state;
      const next = reducer(prev, action);
      if (next === prev) return;
      state = next;
      if (state.activeThreadId !== prev.activeThreadId) openActive();
      emitChange();
      return;
    }
    void sendCommand(action);
  };

  return {
    clientId,
    getState: () => state,
    getAgentMeta: () => agentMeta,
    getLastSeq: () => lastSeq,
    isSynced: () => synced,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    openActive,
    sendCommand,
    detach() {
      quitting = true; // a reconnect loop already running must not attach the next link to a torn-down client
      unsubFrame();
      unsubClose?.();
      agentUnsubs.forEach((off) => off?.());
      for (const [id, resolve] of pendingAcks)
        resolve({ commandId: id, ok: false, error: "Client detached." });
      pendingAcks.clear();
    },
    dispatch,
    send(threadId, text, images) {
      const thread = state.threads.find((t) => t.id === threadId);
      if (!thread || thread.status === "running" || thread.status === "waiting")
        return false;
      if (!text.trim() && !images?.length) return false;
      void sendCommand({ type: "send", threadId, text, images });
      return true;
    },
    queue(threadId, text) {
      void sendCommand({ type: "queue-add", threadId, text });
    },
    steer(threadId, text) {
      if (!text.trim()) return;
      void sendCommand({ type: "steer", threadId, text });
    },
    sendNow(threadId, index) {
      void sendCommand({ type: "send-now", threadId, index });
    },
    cancel(threadId) {
      void sendCommand({ type: "cancel", threadId });
    },
    openSession(projectId, agentId, session) {
      void sendCommand({ type: "open-session", projectId, agentId, session });
    },
    deleteThread(threadId) {
      void sendCommand({ type: "thread-delete", threadId });
    },
    changeSettings(settings: Settings) {
      void sendCommand({ type: "settings", settings });
    },
    async restartAgent(agentId) {
      const ack = agentMeta[agentId]?.canRestart
        ? await sendCommand({
            type: "restart-agent",
            agentId,
            threadId: state.activeThreadId ?? undefined,
          })
        : { ok: false };
      if (!ack.ok)
        throw new Error("Run `habi service restart` to use the new sign-in.");
    },
    togglePlan(threadId) {
      void sendCommand({ type: "plan-toggle", threadId });
    },
    respond(threadId, optionId, answer, expectedRequestId) {
      const requestId =
        expectedRequestId ??
        state.threads.find((t) => t.id === threadId)?.approval?.id;
      if (!requestId) return false;
      void sendCommand({
        type: "respond",
        threadId,
        requestId,
        optionId,
        answer,
      });
      return true;
    },
    async quit() {
      quitting = true;
      unsubFrame();
      unsubClose?.();
      agentUnsubs.forEach((off) => off?.());
      link.close();
      if (stopOwnedService) await stopOwnedService();
      onQuit?.();
    },
  };
}
