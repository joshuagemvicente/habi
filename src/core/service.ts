// Phase 3 Part A (Steps 2, 3, 7): transport-agnostic background service core.
// Owns the single domain Engine (agents, queues, delegate_task, SQLite), assigns monotonic sequence
// numbers to every domain action, keeps a bounded in-memory event ring for catch-up replay,
// deduplicates commands by commandId, enforces single-answer approvals, drops slow consumers,
// and exits cleanly after an idle grace period when no client is connected and no turn runs.
import type { Database } from "bun:sqlite";
import { realpathSync } from "node:fs";
import { basename } from "node:path";
import type { TaskHost } from "../agents/mcp/habi-server";
import type { AgentInstance } from "../agents/instance";
import type { Agent, SavedSession } from "../agents/types";
import pkg from "../../package.json";
import { threadWorks } from "../state/tasks";
import { queuedText, type AppState } from "../state/types";
import { resolveFolder } from "../workspace/projects";
import { workspaceCommand, type WorkspaceAnswer } from "../workspace/requests";
import { loadModels, saveModels } from "./db";
import { createEngine, type Engine } from "./engine";
import { instanceIdOk, instances, keepInstances } from "./settings";
import { createWorkspaces, type WorkspacesOptions } from "./workspaces";
import {
  AGENT_BUSY,
  decideResume,
  decodeFrame,
  DEFAULT_RING_MAX_BYTES,
  DEFAULT_RING_MAX_EVENTS,
  encodeFrame,
  isDomainAction,
  PROTOCOL_VERSION,
  messageFrames,
  toDomainState,
  type AgentMeta,
  type ClientFrame,
  type Command,
  type DomainAction,
  type Receipt,
  type SequencedEvent,
  type ServiceFrame,
} from "./protocol";

/** Server-side handle for one connected terminal client (WebSocket or in-memory link). */
export type ServicePeer = {
  /** data: the frame's JSON, if it is made already. Returns false when the peer's send buffer is full or closed (slow-consumer disconnect). */
  send: (frame: ServiceFrame, data?: string) => boolean;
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
  /** Makes the agent of an account a terminal adds. Not set: it is only saved (tests). */
  createAgent?: (instance: AgentInstance) => Agent;
  /** How long an agent may take to list its earlier sessions. */
  listTimeoutMs?: number;
  settingsPath?: string | null;
  handoffDir?: string | null;
  reviewDir?: string | null;
  imageDir?: string | null;
  db?: Database | null;
  serviceId?: string;
  /** The habi version to name, for tests; this habi's own otherwise. */
  appVersion?: string;
  maxRingEvents?: number;
  maxRingBytes?: number;
  maxReceipts?: number;
  /** Idle grace duration in ms (0 or undefined disables auto-exit, e.g. in tests). */
  idleGraceMs?: number;
  /** Called when the service stops due to idle grace timeout. */
  onIdleShutdown?: () => void;
  quitTimeoutMs?: number;
  /** When sessions without a turn close (tests). */
  restMs?: { idle: number; viewed: number };
  /** How the git work of workspaces runs (tests). */
  workspaces?: Pick<WorkspacesOptions, "timeoutMs" | "write">;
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
  /** Creates a zero-socket in-memory client link speaking the exact protocol frames. */
  connectInMemory: (options?: { serialize?: boolean }) => ClientLink;
  /** Cleanly cancels active turns, saves DB, disposes agents, and closes all connected peers. */
  stop: () => Promise<void>;
};

type RingEntry = SequencedEvent & { bytes: number };
type PeerState = {
  clientId?: string;
  subscribed: boolean;
  viewing?: string; // the thread it opened last
};

/** What an ack says; the extras answer one question and are not kept as a receipt. */
type Answer = Receipt & {
  receipts?: Record<string, Receipt | null>;
  sessions?: SavedSession[];
  projectId?: string;
  workspace?: WorkspaceAnswer;
};

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
/** Without symlinks; a folder that is gone keeps its name. */
const realPath = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};
const refuse = (error: string): Answer => ({ ok: false, error });

/** Events of the service, never commands: a terminal could forge who owns a folder, or what a child task may do. */
const serviceOnly = new Set<Command["type"]>([
  "workspace-put",
  "checkout-wait",
  "task-start",
  "task-update",
  "task-end",
]);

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
  const receipts = new Map<string, Receipt & { seq: number }>();
  const running = new Map<string, Promise<void>>(); // commands that are not answered yet
  let evictedSeq = -1; // every receipt after this seq is still here
  const peers = new Map<ServicePeer, PeerState>();
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  const sendToPeer = (
    peer: ServicePeer,
    frame: ServiceFrame,
    data?: string,
  ): boolean => {
    const ok = peer.send(frame, data);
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

  // The last list of each agent, so the picker is full at once after a restart.
  const savedModels = options.db ? loadModels(options.db) : {};
  const modelsOf = (a: Agent) => {
    if (!a.models.length) return savedModels[a.id] ?? [];
    if (
      options.db &&
      JSON.stringify(savedModels[a.id]) !== JSON.stringify(a.models)
    ) {
      savedModels[a.id] = a.models;
      saveModels(options.db, a.id, a.models);
    }
    return a.models;
  };
  const snapshotAgentMeta = (): AgentMeta[] =>
    options.agents.map((a) => ({
      id: a.id,
      commands: a.commands,
      models: modelsOf(a),
      efforts: a.efforts ?? [],
      limits: a.limits ?? [],
      canSteer: a.canSteer,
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

  const recordReceipt = (commandId: string, receipt: Receipt) => {
    receipts.set(commandId, { ...receipt, seq });
    if (receipts.size > maxReceipts) {
      const [id, oldest] = receipts.entries().next().value!;
      evictedSeq = oldest.seq;
      receipts.delete(id);
    }
  };

  /** What became of a command. One that never came is refused from now on, so a late copy cannot run. */
  const receiptOf = (id: string, sentAtSeq: number): Receipt | null => {
    const known = receipts.get(id);
    if (known) return { ok: known.ok, error: known.error };
    if (sentAtSeq <= evictedSeq) return null;
    const never = { ok: false, error: "The connection was lost first." };
    recordReceipt(id, never);
    return never;
  };

  const cannotPrompt = (threadId: string): Receipt | null => {
    const { threads } = engine.getState();
    const thread = threads.find((t) => t.id === threadId);
    return !thread
      ? { ok: false, error: "The thread no longer exists." }
      : !options.agents.some((a) => a.id === thread.agentId)
        ? { ok: false, error: "The thread's agent is not available." }
        : null;
  };

  const idle = (threadId: string) => {
    const t = engine.getState().threads.find((x) => x.id === threadId);
    return (
      !engine.busy(threadId) && (t?.status === "idle" || t?.status === "error")
    );
  };
  /** Why a prompt cannot run in the thread's folder now. It can still be queued. */
  const cannotRun = (threadId: string): Receipt | null => {
    const error = engine.whyNotHere(threadId);
    return error ? { ok: false, error } : null;
  };

  /** Another terminal may have changed the queue since the user chose this row. */
  const queueChanged = (cmd: {
    threadId: string;
    index: number;
    text?: string;
  }): Receipt | null =>
    cmd.text !== undefined &&
    queuedText(engine.getState().queues[cmd.threadId]?.[cmd.index] ?? "") !==
      cmd.text
      ? { ok: false, error: "The queue changed." }
      : null;

  const clearIdleTimer = () => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const scheduleIdleCheck = () => {
    if (stopped || idleGraceMs <= 0) return;
    if (peers.size > 0 || engine.hasActiveTurns() || workspaces.active()) {
      clearIdleTimer();
      return;
    }
    if (idleTimer !== null) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (
        stopped ||
        peers.size > 0 ||
        engine.hasActiveTurns() ||
        workspaces.active()
      )
        return;
      void stop().then(() => options.onIdleShutdown?.());
    }, idleGraceMs);
  };

  const engine = createEngine({
    agents: options.agents,
    initialState: options.initialState,
    tasks: options.tasks,
    settingsPath: options.settingsPath,
    handoffDir: options.handoffDir,
    reviewDir: options.reviewDir,
    imageDir: options.imageDir,
    db: options.db,
    quitTimeoutMs: options.quitTimeoutMs,
    onAction: (action) => {
      if (isDomainAction(action)) broadcastDomainAction(action);
    },
    onTurnChange: () => scheduleIdleCheck(),
    isViewed: (id) => [...peers.values()].some((p) => p.viewing === id),
    restMs: options.restMs,
    onAgentsChange: broadcastAgentMeta,
  });

  const workspaces = createWorkspaces({
    ...options.workspaces,
    engine,
    agents: options.agents,
    db: options.db,
    onActivity: scheduleIdleCheck,
  });

  const openFolder = (input: string): Answer => {
    const found = resolveFolder(input);
    if ("error" in found) return refuse(found.error);
    const { path } = found;
    const real = realPath(path);
    const known = engine
      .getState()
      .projects.find((p) => p.path === path || realPath(p.path) === real);
    if (known) return { ok: true, projectId: known.id };
    const project = { id: crypto.randomUUID(), name: basename(path), path };
    engine.dispatch({ type: "project-add", project });
    return { ok: true, projectId: project.id };
  };

  const listSessions = async (agentId: string, cwd: string) => {
    const agent = options.agents.find((a) => a.id === agentId);
    if (!agent) return refuse("This agent is not available.");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${agent.label} did not answer.`)),
        options.listTimeoutMs ?? 30_000,
      );
    });
    try {
      const list = agent.listSessions?.(cwd) ?? Promise.resolve([]);
      return { ok: true, sessions: await Promise.race([list, late]) };
    } catch (error) {
      return refuse(messageOf(error));
    } finally {
      clearTimeout(timer);
    }
  };

  const listing = new Map<string, Promise<Answer>>(); // by agent: asked in this run, unless it failed
  const listModels = (agentId: string, cwd: string): Promise<Answer> => {
    const known = listing.get(agentId);
    if (known) return known;
    const agent = options.agents.find((a) => a.id === agentId);
    if (!agent) return Promise.resolve(refuse("This agent is not available."));
    const asked = Promise.resolve(agent.listModels?.(cwd)).then(
      () => ({ ok: true }),
      (error) => {
        listing.delete(agentId); // the next look at the picker asks again
        return refuse(messageOf(error));
      },
    );
    listing.set(agentId, asked);
    return asked;
  };

  const restartAgent = async (agentId: string, force = false) => {
    const agent = options.agents.find((a) => a.id === agentId);
    if (!agent) return refuse("This agent is not available.");
    if (!force && engine.agentBusy(agentId)) return refuse(AGENT_BUSY);
    try {
      listing.delete(agentId); // another account can have other models
      await agent.restart?.();
      return { ok: true };
    } catch (error) {
      return refuse(`Could not restart ${agent.label}: ${messageOf(error)}`);
    }
  };

  const addProvider = (instance: AgentInstance): Answer => {
    const { settings } = engine.getState();
    if (!instanceIdOk(instance.id) || !instance.name)
      return refuse(`"${instance.id}" is not a valid account id.`);
    if (
      options.agents.some((a) => a.id === instance.id) ||
      settings.providers.some((p) => p.id === instance.id)
    )
      return refuse(`The id ${instance.id} is in use.`);
    let agent: Agent | undefined;
    try {
      agent = options.createAgent?.(instance);
    } catch (error) {
      return refuse(messageOf(error));
    }
    if (agent) engine.addAgent(agent); // before the settings: a terminal that sees the account can use it
    engine.changeSettings({
      ...settings,
      providers: [...settings.providers, { ...instance, enabled: true }],
    });
    return { ok: true };
  };

  const removeProvider = (id: string): Answer => {
    const { settings, threads } = engine.getState();
    if (!instances(settings).some((p) => p.id === id))
      return refuse(
        "A built-in agent cannot be deleted; turn it off with o in its dialog.",
      );
    const used = threads.filter((t) => t.agentId === id).length;
    if (used)
      return refuse(
        `${id} has ${used} thread${used > 1 ? "s" : ""}; delete them first, or turn it off.`,
      );
    engine.changeSettings({
      ...settings,
      providers: settings.providers.filter((p) => p.id !== id),
    });
    engine.removeAgent(id);
    return { ok: true };
  };

  const executeCommand = (
    cmd: Command,
    commandId: string,
  ): Answer | Promise<Answer> => {
    if (serviceOnly.has(cmd.type)) return refuse("Not a command.");
    // What goes to git is checked here, field by field, whatever the terminal is.
    if (cmd.type.startsWith("workspace-")) {
      const parsed = workspaceCommand.safeParse(cmd);
      if (!parsed.success) return refuse("The workspace request is not valid.");
      return workspaces.handle(parsed.data).then((workspace) => ({
        ok: workspace.ok,
        error: workspace.error,
        workspace,
      }));
    }
    switch (cmd.type) {
      case "list-sessions":
        return listSessions(cmd.agentId, cmd.cwd);
      case "list-models":
        return listModels(cmd.agentId, cmd.cwd);
      case "open-folder":
        return openFolder(cmd.path);
      case "restart-agent":
        return restartAgent(cmd.agentId, cmd.force);
      case "provider-add":
        return addProvider(cmd.instance);
      case "provider-remove":
        return removeProvider(cmd.id);
      case "receipts":
        // One that still runs has no receipt yet, but it did come.
        return Promise.all(cmd.commands.map(({ id }) => running.get(id))).then(
          () => ({
            ok: true,
            receipts: Object.fromEntries(
              cmd.commands.map(({ id, seq }) => [id, receiptOf(id, seq)]),
            ),
          }),
        );
      case "send":
        return engine
          .send(cmd.threadId, cmd.text, cmd.images, commandId)
          .then((sent) =>
            sent
              ? { ok: true }
              : (cannotPrompt(cmd.threadId) ??
                cannotRun(cmd.threadId) ?? {
                  ok: false,
                  error: !idle(cmd.threadId)
                    ? "This thread is busy."
                    : "It was stopped before it started.",
                }),
          );
      case "steer": {
        const refused = cannotPrompt(cmd.threadId);
        if (!refused) engine.steer(cmd.threadId, cmd.text);
        return refused ?? { ok: true };
      }
      case "queue-add": {
        const refused = cannotPrompt(cmd.threadId);
        if (!refused) engine.dispatch(cmd);
        return refused ?? { ok: true };
      }
      case "queue-remove": {
        const refused = queueChanged(cmd);
        if (!refused) engine.dispatch(cmd);
        return refused ?? { ok: true };
      }
      case "send-now": {
        const refused = queueChanged(cmd);
        if (refused) return refused;
        engine.sendNow(cmd.threadId, cmd.index);
        // Git is asked before a start, so why it could not start is known after that.
        return engine
          .settled()
          .then(
            () =>
              cannotPrompt(cmd.threadId) ??
              (idle(cmd.threadId) && engine.getState().queues[cmd.threadId]?.[0]
                ? cannotRun(cmd.threadId)
                : null) ?? { ok: true },
          );
      }
      case "steer-queued": {
        const refused = queueChanged(cmd);
        if (!refused) engine.steerQueued(cmd.threadId, cmd.index);
        return refused ?? { ok: true };
      }
      case "open-session":
        if (!options.agents.find((a) => a.id === cmd.agentId)?.load)
          return refuse("This agent cannot open earlier sessions.");
        engine.openSession(
          cmd.projectId,
          cmd.agentId,
          cmd.session,
          cmd.threadId,
          { workspaceId: cmd.workspaceId, subdir: cmd.subdir },
        );
        return { ok: true };
      case "open-thread":
        engine.openThread(cmd.threadId, cmd.start);
        return { ok: true };
      case "thread-create":
        engine.dispatch(cmd);
        engine.attach(cmd.id);
        return { ok: true };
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
        engine.changeSettings(
          keepInstances(engine.getState().settings, cmd.settings),
        );
        return { ok: true };
      case "plan-toggle":
        engine.togglePlan(cmd.threadId);
        return { ok: true };
      default:
        engine.dispatch(cmd as DomainAction);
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
          app: options.appVersion ?? pkg.version,
          busy: engine.getState().threads.filter(threadWorks).length,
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

      case "load": {
        engine.loadThread(frame.threadId);
        const thread = engine
          .getState()
          .threads.find((t) => t.id === frame.threadId);
        if (!thread) return; // deleted meanwhile: the terminal has that event
        for (const [part, data] of messageFrames(thread.id, thread.messages))
          if (!sendToPeer(peer, part, data)) return;
        return;
      }

      case "command": {
        const cached = receipts.get(frame.commandId);
        if (cached) {
          sendToPeer(peer, {
            v: PROTOCOL_VERSION,
            type: "ack",
            commandId: frame.commandId,
            ok: cached.ok,
            error: cached.error,
          });
          return;
        }
        if (running.has(frame.commandId)) return; // a copy: the first one answers
        if (frame.cmd.type === "open-thread") meta.viewing = frame.cmd.threadId;
        const answer = (result: Answer) => {
          running.delete(frame.commandId);
          const { sessions, workspace, ok, error } = result;
          if (frame.cmd.type !== "receipts" && !sessions && !workspace)
            recordReceipt(frame.commandId, { ok, error });
          if (!stopped && peers.has(peer))
            sendToPeer(peer, {
              v: PROTOCOL_VERSION,
              type: "ack",
              commandId: frame.commandId,
              ...result,
            });
        };
        const unsaved = (error: unknown) =>
          refuse(`habi could not save this: ${messageOf(error)}`);
        let result: Answer | Promise<Answer>;
        try {
          result = executeCommand(frame.cmd, frame.commandId);
        } catch (error) {
          result = unsaved(error);
        }
        if (!(result instanceof Promise)) return answer(result);
        running.set(frame.commandId, result.catch(unsaved).then(answer));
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
      send(frame, data) {
        if (closed) return false;
        let delivered = frame;
        if (serialize) {
          const decoded = decodeFrame(data ?? encodeFrame(frame));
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
    engine.detach();
    await workspaces.stop(); // its results are saved before the database closes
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
