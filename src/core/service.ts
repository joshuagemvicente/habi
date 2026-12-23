// Phase 3 Part A (Steps 2, 3, 7): transport-agnostic background service core.
// Owns the single domain Engine (agents, queues, delegate_task, SQLite), assigns monotonic sequence
// numbers to every domain action, keeps a bounded in-memory event ring for catch-up replay,
// deduplicates commands by commandId, enforces single-answer approvals, drops slow consumers,
// and exits cleanly after an idle grace period when no client is connected and no turn runs.
import type { Database } from "bun:sqlite";
import type { TaskHost } from "../agents/mcp/habi-server";
import type { Agent } from "../agents/types";
import type { AppState } from "../state/types";
import { createEngine, type Engine } from "./engine";
import {
  decideResume,
  decodeFrame,
  DEFAULT_RING_MAX_BYTES,
  DEFAULT_RING_MAX_EVENTS,
  encodeFrame,
  isDomainAction,
  PROTOCOL_VERSION,
  toDomainState,
  type AgentMeta,
  type ClientFrame,
  type Command,
  type DomainAction,
  type SequencedEvent,
  type ServiceFrame,
} from "./protocol";

/** Server-side handle for one connected terminal client (WebSocket or in-memory link). */
export type ServicePeer = {
  /** Returns false when the peer's send buffer is full or closed (slow-consumer disconnect). */
  send: (frame: ServiceFrame) => boolean;
  close: (code?: number, reason?: string) => void;
};

/** Client-side transport link (WebSocket or in-memory link). */
export type ClientLink = {
  send: (frame: ClientFrame) => void;
  onFrame: (listener: (frame: ServiceFrame) => void) => () => void;
  onClose?: (listener: (reason?: string) => void) => () => void;
  close: () => void;
};

export type ServiceCoreOptions = {
  agents: Agent[];
  initialState: AppState;
  tasks?: TaskHost;
  settingsPath?: string | null;
  db?: Database | null;
  serviceId?: string;
  maxRingEvents?: number;
  maxRingBytes?: number;
  maxReceipts?: number;
  /** Idle grace duration in ms (0 or undefined disables auto-exit, e.g. in tests). */
  idleGraceMs?: number;
  /** Called when the service stops due to idle grace timeout. */
  onIdleShutdown?: () => void;
  quitTimeoutMs?: number;
};

export type ServiceCore = {
  readonly serviceId: string;
  readonly engine: Engine;
  getSeq: () => number;
  getRing: () => readonly SequencedEvent[];
  getClientCount: () => number;
  hasActiveTurns: () => boolean;
  attachPeer: (peer: ServicePeer) => void;
  detachPeer: (peer: ServicePeer) => void;
  handleFrame: (peer: ServicePeer, frame: ClientFrame) => void;
  /** Creates a zero-socket in-memory client link speaking the exact v1 protocol frames. */
  connectInMemory: (options?: { serialize?: boolean }) => ClientLink;
  /** Cleanly cancels active turns, saves DB, disposes agents, and closes all connected peers. */
  stop: () => Promise<void>;
};

type RingEntry = SequencedEvent & { bytes: number };
type Receipt = { ok: boolean; error?: string };
type PeerState = { clientId?: string; subscribed: boolean };

const DEFAULT_MAX_RECEIPTS = 512;

export function createServiceCore(options: ServiceCoreOptions): ServiceCore {
  const serviceId = options.serviceId ?? crypto.randomUUID();
  const maxRingEvents = options.maxRingEvents ?? DEFAULT_RING_MAX_EVENTS;
  const maxRingBytes = options.maxRingBytes ?? DEFAULT_RING_MAX_BYTES;
  const maxReceipts = options.maxReceipts ?? DEFAULT_MAX_RECEIPTS;
  const idleGraceMs = options.idleGraceMs ?? 0;

  let seq = 0;
  let ringBytes = 0;
  const ring: RingEntry[] = [];
  const receipts = new Map<string, Receipt>();
  const peers = new Map<ServicePeer, PeerState>();
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  const sendToPeer = (peer: ServicePeer, frame: ServiceFrame): boolean => {
    const ok = peer.send(frame);
    if (!ok) {
      peers.delete(peer);
      try {
        peer.close(1008, "Slow consumer");
      } catch {}
      scheduleIdleCheck();
    }
    return ok;
  };

  const pushRing = (action: DomainAction): SequencedEvent => {
    const nextSeq = ++seq;
    const bytes = Buffer.byteLength(
      encodeFrame({ v: PROTOCOL_VERSION, type: "event", seq: nextSeq, action }),
      "utf8",
    );
    ring.push({ seq: nextSeq, action, bytes });
    ringBytes += bytes;
    while (
      ring.length > maxRingEvents ||
      (ring.length > 0 && ringBytes > maxRingBytes)
    ) {
      const dropped = ring.shift()!;
      ringBytes -= dropped.bytes;
    }
    return { seq: nextSeq, action };
  };

  const broadcastDomainAction = (action: DomainAction) => {
    const event = pushRing(action);
    const frame: ServiceFrame = {
      v: PROTOCOL_VERSION,
      type: "event",
      seq: event.seq,
      action: event.action,
    };
    for (const [peer, meta] of [...peers.entries()]) {
      if (!meta.subscribed) continue;
      sendToPeer(peer, frame);
    }
  };

  const snapshotAgentMeta = (): AgentMeta[] =>
    options.agents.map((a) => ({
      id: a.id,
      commands: a.commands,
      models: a.models,
      efforts: a.efforts ?? [],
      limits: a.limits ?? [],
      canSteer: a.canSteer,
      canRestart: true,
    }));

  const broadcastAgentMeta = () => {
    const frame: ServiceFrame = {
      v: PROTOCOL_VERSION,
      type: "agent-meta",
      agents: snapshotAgentMeta(),
    };
    for (const [peer, meta] of [...peers.entries()]) {
      if (!meta.subscribed) continue;
      sendToPeer(peer, frame);
    }
  };

  const agentMetaUnsubs = options.agents.map((agent) =>
    agent.onChange?.(broadcastAgentMeta),
  );

  const recordReceipt = (commandId: string, receipt: Receipt) => {
    receipts.set(commandId, receipt);
    if (receipts.size > maxReceipts) {
      const oldest = receipts.keys().next().value;
      if (oldest !== undefined) receipts.delete(oldest);
    }
  };

  const clearIdleTimer = () => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const scheduleIdleCheck = () => {
    if (stopped || idleGraceMs <= 0) return;
    if (peers.size > 0 || engine.hasActiveTurns()) {
      clearIdleTimer();
      return;
    }
    if (idleTimer !== null) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (stopped || peers.size > 0 || engine.hasActiveTurns()) return;
      void stop().then(() => options.onIdleShutdown?.());
    }, idleGraceMs);
  };

  const engine = createEngine({
    agents: options.agents,
    initialState: options.initialState,
    tasks: options.tasks,
    settingsPath: options.settingsPath,
    db: options.db,
    quitTimeoutMs: options.quitTimeoutMs,
    onAction: (action) => {
      if (isDomainAction(action)) broadcastDomainAction(action);
    },
    onTurnChange: () => scheduleIdleCheck(),
  });

  const executeCommand = (cmd: Command): Receipt => {
    switch (cmd.type) {
      case "send": {
        const started = engine.send(cmd.threadId, cmd.text, cmd.images);
        return started
          ? { ok: true }
          : { ok: false, error: "Thread cannot accept a prompt right now." };
      }
      case "steer":
        engine.steer(cmd.threadId, cmd.text);
        return { ok: true };
      case "send-now":
        engine.sendNow(cmd.threadId, cmd.index);
        return { ok: true };
      case "open-session":
        engine.openSession(cmd.projectId, cmd.agentId, cmd.session);
        return { ok: true };
      case "open-thread":
        engine.openThread(cmd.threadId);
        return { ok: true };
      case "restart-agent": {
        const agent = options.agents.find((a) => a.id === cmd.agentId);
        if (!agent) return { ok: false, error: "Unknown agent." };
        void agent
          .restart?.()
          .then(() => cmd.threadId && engine.openThread(cmd.threadId));
        return { ok: true };
      }
      case "respond": {
        const answered = engine.respond(
          cmd.threadId,
          cmd.optionId,
          cmd.answer,
          cmd.requestId,
        );
        return answered
          ? { ok: true }
          : {
              ok: false,
              error: "Approval already answered or no longer pending.",
            };
      }
      case "cancel":
        engine.cancel(cmd.threadId);
        return { ok: true };
      case "thread-delete":
        engine.deleteThread(cmd.threadId);
        return { ok: true };
      case "settings":
        engine.changeSettings(cmd.settings);
        return { ok: true };
      case "plan-toggle":
        engine.togglePlan(cmd.threadId);
        return { ok: true };
      default:
        engine.dispatch(cmd);
        return { ok: true };
    }
  };

  const attachPeer = (peer: ServicePeer) => {
    if (stopped) {
      peer.close(1001, "Service shutting down");
      return;
    }
    peers.set(peer, { subscribed: false });
    clearIdleTimer();
  };

  const detachPeer = (peer: ServicePeer) => {
    if (peers.delete(peer)) scheduleIdleCheck();
  };

  const handleFrame = (peer: ServicePeer, frame: ClientFrame) => {
    if (stopped) return;
    let meta = peers.get(peer);
    if (!meta) {
      meta = { subscribed: false };
      peers.set(peer, meta);
      clearIdleTimer();
    }

    switch (frame.type) {
      case "hello":
        meta.clientId = frame.clientId;
        sendToPeer(peer, {
          v: PROTOCOL_VERSION,
          type: "welcome",
          serviceId,
          pid: process.pid,
          agents: snapshotAgentMeta(),
        });
        return;

      case "subscribe": {
        const decision = decideResume({
          afterSeq: frame.afterSeq,
          currentSeq: seq,
          ring,
        });
        if (decision.kind === "snapshot") {
          if (
            !sendToPeer(peer, {
              v: PROTOCOL_VERSION,
              type: "snapshot",
              seq,
              state: toDomainState(engine.getState()),
            })
          )
            return;
        } else {
          for (const ev of decision.events) {
            if (
              !sendToPeer(peer, {
                v: PROTOCOL_VERSION,
                type: "event",
                seq: ev.seq,
                action: ev.action,
              })
            )
              return;
          }
        }
        meta.subscribed = true;
        sendToPeer(peer, { v: PROTOCOL_VERSION, type: "synced" });
        return;
      }

      case "command": {
        const cached = receipts.get(frame.commandId);
        if (cached) {
          sendToPeer(peer, {
            v: PROTOCOL_VERSION,
            type: "ack",
            commandId: frame.commandId,
            ...cached,
          });
          return;
        }
        const receipt = executeCommand(frame.cmd);
        recordReceipt(frame.commandId, receipt);
        sendToPeer(peer, {
          v: PROTOCOL_VERSION,
          type: "ack",
          commandId: frame.commandId,
          ...receipt,
        });
        return;
      }
    }
  };

  const connectInMemory = (linkOpts?: { serialize?: boolean }): ClientLink => {
    const serialize = linkOpts?.serialize ?? false;
    const frameListeners = new Set<(frame: ServiceFrame) => void>();
    const closeListeners = new Set<(reason?: string) => void>();
    let closed = false;

    const peer: ServicePeer = {
      send(frame) {
        if (closed) return false;
        let delivered = frame;
        if (serialize) {
          const decoded = decodeFrame(encodeFrame(frame));
          if (!decoded.ok) return false;
          delivered = decoded.frame as ServiceFrame;
        }
        for (const listener of [...frameListeners]) listener(delivered);
        return true;
      },
      close(_code, reason) {
        if (closed) return;
        closed = true;
        for (const listener of [...closeListeners]) listener(reason);
      },
    };

    attachPeer(peer);

    return {
      send(frame) {
        if (closed) return;
        let inbound = frame;
        if (serialize) {
          const decoded = decodeFrame(encodeFrame(frame));
          if (!decoded.ok) return;
          inbound = decoded.frame as ClientFrame;
        }
        handleFrame(peer, inbound);
      },
      onFrame(listener) {
        frameListeners.add(listener);
        return () => void frameListeners.delete(listener);
      },
      onClose(listener) {
        closeListeners.add(listener);
        return () => void closeListeners.delete(listener);
      },
      close() {
        if (closed) return;
        closed = true;
        detachPeer(peer);
        for (const listener of [...closeListeners]) listener("closed");
      },
    };
  };

  const stop = async () => {
    if (stopped) return;
    stopped = true;
    clearIdleTimer();
    for (const peer of [...peers.keys()]) {
      peers.delete(peer);
      try {
        peer.close(1001, "Service shutting down");
      } catch {}
    }
    agentMetaUnsubs.forEach((off) => off?.());
    engine.detach();
    await engine.quit();
  };

  return {
    serviceId,
    engine,
    getSeq: () => seq,
    getRing: () => ring.map(({ seq: s, action }) => ({ seq: s, action })),
    getClientCount: () => peers.size,
    hasActiveTurns: () => engine.hasActiveTurns(),
    attachPeer,
    detachPeer,
    handleFrame,
    connectInMemory,
    stop,
  };
}
