// Phase 3 Part A (Step 4): client-side store adapter speaking the v3 service protocol over a ClientLink.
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
import {
  type Action,
  type AppState,
  type SidebarCursor,
  queuedText,
  queuedImages,
} from "../state/types";
import type { EngineActions } from "./engine";
import {
  encodeFrame,
  isUiAction,
  MAX_CLIENT_FRAME_BYTES,
  PROTOCOL_VERSION,
  type AgentMeta,
  type Command,
  type DomainAction,
  type DomainState,
  type Receipt,
  type ServiceFrame,
} from "./protocol";
import type { ClientLink } from "./service";
import type { AgentInstance } from "../agents/instance";
import type { Settings } from "./settings";
import type { WorkspaceAnswer, WorkspaceCommand } from "../workspace/requests";

export type ServiceClientOptions = {
  link: ClientLink;
  initialState: AppState;
  clientId?: string;
  /** Optional local agents (used in tests / in-memory mode so agent getter updates trigger re-renders). */
  agents?: Agent[];
  /** Called when a thread the user is not looking at asks for something, finishes, or fails. */
  onNotify?: (message: string) => void;
  /** False while the terminal says its window is not the active one: then the open thread alerts too. */
  isFocused?: () => boolean;
  /** Called when the active thread changes (used to warm up sessions in in-memory mode). */
  onOpenThread?: (threadId: string) => void;
  /** Called when quit() finishes closing this client (and optional owned service). */
  onQuit?: () => void;
  /** Optional teardown hook for an owned in-memory service (tests). Not set for external daemon links. */
  stopOwnedService?: () => Promise<void>;
  /** The folder habi was started in: after the first sync, its latest thread opens, else none. */
  openPath?: string;
  /** Reconnects (or restarts) the background service after the link drops. Not set: a dropped link stays dropped. */
  reconnect?: () => Promise<ClientLink>;
};

/** lost: the link closed before the answer, so the service may or may not have run the command. */
export type AckResult = {
  commandId: string;
  ok: boolean;
  error?: string;
  lost?: boolean;
  receipts?: Record<string, Receipt | null>;
  sessions?: SavedSession[];
  projectId?: string;
  workspace?: WorkspaceAnswer;
};

/** Why the service would refuse a frame of this prompt's size; undefined: it fits. */
function tooLarge(cmd: Command, commandId: string, files: number) {
  const bytes = Buffer.byteLength(
    encodeFrame({ v: PROTOCOL_VERSION, type: "command", commandId, cmd }),
  );
  if (bytes <= MAX_CLIENT_FRAME_BYTES) return;
  const MiB = 1024 * 1024;
  const size = (Math.ceil((bytes / MiB) * 10) / 10).toFixed(1); // up: never "32.0" for one byte over
  const limit = `This message is ${size} MiB when sent; the limit is ${MAX_CLIENT_FRAME_BYTES / MiB} MiB`;
  return files
    ? `${limit} for the text and all files together. Remove a file (click × or Backspace) or use a smaller one.`
    : `${limit}. Shorten the text.`;
}

/** A prompt that left the composer and is not known to be accepted. It is never sent again by itself. */
export type Unsent = {
  id: string; // its command's id
  threadId: string;
  text: string;
  images?: Attachment[];
  /** taken: a queued prompt the user asked to edit, now out of the queue. */
  state: "sending" | "checking" | "not-sent" | "unknown" | "taken";
  note: string;
};
type Tracked = Unsent & { take: boolean; seq: number; serviceId?: string };

const MAX_FAILED_TRIES = 5;
const RECONNECTING = "Reconnecting… Your draft is safe.";
const UNKNOWN =
  "Connection lost before confirmation. Check the conversation before retrying.";

export type ServiceClient = Omit<
  EngineActions,
  "send" | "queue" | "steer" | "openSession" | "sendNow" | "steerQueued"
> & {
  /** true: it left the composer (getUnsent has it until the service answers). false or why not: keep it there. */
  send: (
    threadId: string,
    text: string,
    images?: Attachment[],
  ) => boolean | string;
  queue: (
    threadId: string,
    text: string,
    images?: Attachment[],
  ) => boolean | string;
  steer: (threadId: string, text: string) => boolean | string;
  /** Both resolve with why it stays in the queue; undefined: it goes, or waits for its folder. */
  sendNow: (threadId: string, index: number) => Promise<string | undefined>;
  steerQueued: (threadId: string, index: number) => Promise<string | undefined>;
  /** Takes a queued prompt out to edit it: it comes back through getUnsent once the service agrees. */
  takeQueued: (threadId: string, index: number) => void;
  getUnsent: () => readonly Unsent[];
  // Agent control: the service does it, these resolve with why it did not (undefined: done).
  openSession: (
    projectId: string,
    agentId: AgentId,
    session: SavedSession,
    at?: { workspaceId?: string; subdir?: string },
  ) => Promise<string | undefined>;
  /** AGENT_BUSY: a turn runs; force stops it. */
  restartAgent: (id: AgentId, force?: boolean) => Promise<string | undefined>;
  addProvider: (instance: AgentInstance) => Promise<string | undefined>;
  removeProvider: (id: string) => Promise<string | undefined>;
  /** Asks about workspaces or changes one. unknown: no answer came, so ask again with the same request id. */
  workspace: (
    cmd: WorkspaceCommand,
    ms?: number,
  ) => Promise<WorkspaceAnswer & { unknown?: boolean }>;
  /** Rejects with why the agent could not list them. */
  listSessions: (agentId: AgentId, cwd: string) => Promise<SavedSession[]>;
  /** Asks an agent for its models, which come as agent meta. Resolves with why there are none, if so. */
  listModels: (agentId: AgentId, cwd: string) => Promise<string | undefined>;
  /** The user has the prompt back, or does not want it. */
  dismiss: (id: string) => void;
  /** Why prompts cannot be sent now; empty while connected. */
  getConnection: () => string;
  readonly clientId: string;
  getState: () => AppState;
  getAgentMeta: () => Readonly<Record<AgentId, AgentMeta>>;
  getLastSeq: () => number | undefined;
  isSynced: () => boolean;
  subscribe: (listener: () => void) => () => void;
  openActive: () => void;
  /** Sends a raw protocol command and resolves with the service's ack frame. */
  sendCommand: (cmd: Command, commandId?: string) => Promise<AckResult>;
  detach: () => void;
};

function reconcileCursor(
  cursor: SidebarCursor,
  state: AppState,
): SidebarCursor {
  if (cursor.kind === "more") return cursor;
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
  // No thread open is a choice too (the start page): another folder's thread must not take its place.
  const activeThreadId =
    activeStillExists || prev.activeThreadId === null
      ? prev.activeThreadId
      : (domain.threads[0]?.id ?? null);
  const merged: AppState = {
    ...prev,
    overlapWarnings: undefined, // a snapshot without them has none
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
    isFocused = () => true, // also for a terminal that does not report focus
    onOpenThread,
    onQuit,
    stopOwnedService,
    reconnect,
  } = options;
  let { openPath } = options;
  let link = options.link;
  let quitting = false;
  let down = false; // the link closed and no new one is attached yet: a command sent now would never be acked
  const clientId = options.clientId ?? crypto.randomUUID();

  let state = options.initialState;
  let agentMeta: Readonly<Record<AgentId, AgentMeta>> = {};
  let lastSeq: number | undefined;
  let synced = false;
  let lastOpenedThreadId: string | null = null;

  const listeners = new Set<() => void>();
  const ownCreatedThreads = new Set<string>();
  const pendingAcks = new Map<string, (ack: AckResult) => void>();
  let serviceId: string | undefined;
  let closed = ""; // the link will not come back: why
  let unsent: readonly Tracked[] = [];

  // The threads whose messages are on the way: asked for, and not all here yet.
  const loads = new Set<string>();
  const load = (threadId: string) => {
    if (loads.has(threadId) || !synced || down || quitting) return;
    loads.add(threadId);
    link.send({ v: PROTOCOL_VERSION, type: "load", threadId });
  };
  /** Asks for the messages of what the screen shows: the open thread, a diff or summary of another, an approval. */
  const loadShown = () => {
    const { activeThreadId, route } = state;
    const routed = "threadId" in route ? route.threadId : undefined;
    for (const t of state.threads)
      if (
        t.summary &&
        (t.id === activeThreadId || t.id === routed || t.approval)
      )
        load(t.id);
  };
  const emitChange = () => {
    loadShown();
    listeners.forEach((l) => l());
  };

  const settle = (id: string, to: Partial<Unsent> | null) => {
    unsent = to
      ? unsent.map((u) => (u.id === id ? { ...u, ...to } : u))
      : unsent.filter((u) => u.id !== id);
    emitChange();
  };
  const settleReceipt = (u: Tracked, receipt: Receipt) => {
    // A refused take leaves the prompt in the queue, or with whoever took it first.
    if (u.take) return settle(u.id, receipt.ok ? { state: "taken" } : null);
    if (receipt.ok) return settle(u.id, null);
    settle(u.id, {
      state: "not-sent",
      note: `Message was not sent. ${receipt.error ?? ""}`.trim(),
    });
  };
  const inQueue = (u: Unsent) =>
    state.queues[u.threadId]?.some((q) => queuedText(q) === u.text);
  const settleUnknown = (u: Tracked) =>
    settle(
      u.id,
      u.take && inQueue(u) ? null : { state: "unknown", note: UNKNOWN },
    );

  const openLaunchFolder = async () => {
    if (!openPath) return;
    const ack = await sendCommand({ type: "open-folder", path: openPath });
    if (ack.lost || !openPath) return; // the next sync asks again
    openPath = undefined;
    if (!ack.ok) return onNotify?.(ack.error ?? "The folder did not open.");
    const latest = state.threads.findLast(
      (t) => t.projectId === ack.projectId && !t.parentId,
    );
    if (latest && state.activeThreadId === null)
      dispatch({ type: "thread-select", threadId: latest.id });
  };

  /** Sends a command that carries the user's words, and keeps them until the service has answered. */
  const submit = (
    cmd: Extract<
      Command,
      { type: "send" | "queue-add" | "steer" | "queue-remove" }
    >,
    text: string,
    images?: Attachment[],
  ) => {
    const id = crypto.randomUUID();
    const refused = tooLarge(cmd, id, images?.length ?? 0);
    if (refused) return refused;
    const u: Tracked = {
      id,
      threadId: cmd.threadId,
      text,
      images,
      state: "sending",
      note: "",
      take: cmd.type === "queue-remove",
      seq: lastSeq ?? 0,
      serviceId,
    };
    unsent = [...unsent, u];
    void sendCommand(cmd, u.id).then((ack) => {
      if (!ack.lost) return settleReceipt(u, ack);
      if (closed || quitting) return settleUnknown(u);
      settle(u.id, { state: "checking" });
    });
    return true;
  };

  /** After a reconnect: which prompts without an answer did a service accept? Nothing is sent again. */
  const reconcile = async () => {
    const loaded = (u: Tracked) => {
      const waits = state.threads.some((t) => t.id === u.threadId && t.summary);
      if (waits) load(u.threadId); // it is looked at again when they are here
      return !waits;
    };
    const checking = unsent.filter((u) => u.state === "checking" && loaded(u));
    if (!checking.length) return;
    const inHistory = new Set(
      state.threads.flatMap((t) =>
        t.messages.flatMap((m) => (m.role === "user" && m.id ? [m.id] : [])),
      ),
    );
    const ask: Tracked[] = [];
    for (const u of checking)
      if (inHistory.has(u.id)) settle(u.id, null);
      else if (u.serviceId === serviceId) ask.push(u);
      else settleUnknown(u); // another service process: it never saw this one's commands
    if (!ask.length) return;
    const ack = await sendCommand({
      type: "receipts",
      commands: ask.map(({ id, seq }) => ({ id, seq })),
    });
    if (ack.lost) return; // the next reconnect asks again
    for (const u of ask) {
      const receipt = ack.receipts?.[u.id];
      if (receipt) settleReceipt(u, receipt);
      else settleUnknown(u);
    }
  };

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
    if (
      threadId === state.activeThreadId &&
      state.route.name === "main" &&
      isFocused()
    )
      return;
    const title =
      state.threads.find((t) => t.id === threadId)?.title ?? "A thread";
    for (const e of events) {
      const message =
        e.type === "approval-request" && state.settings.notifyApprovals
          ? `${title} ${e.request.form ? "has a question for you" : "needs approval"}`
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
      action.type === "thread-create" && ownCreatedThreads.delete(action.id);

    if (isOwnCreate) {
      state = next;
    } else {
      // Preserve this terminal's local UI state when domain events arrive (especially from other terminals).
      const prevActiveStillExists =
        prev.activeThreadId === null ||
        next.threads.some((t) => t.id === prev.activeThreadId);
      const activeThreadId = prevActiveStillExists
        ? prev.activeThreadId
        : next.activeThreadId;
      const merged: AppState = {
        ...next,
        activeThreadId,
        route: prev.route,
        focus: prev.focus,
        sidebarTab: prev.sidebarTab,
        sidebarShown: prev.sidebarShown,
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
        serviceId = frame.serviceId;
        if (frame.agents) {
          const next: Record<AgentId, AgentMeta> = {};
          for (const a of frame.agents) next[a.id] = a;
          agentMeta = next;
          emitChange();
        }
        return;

      case "snapshot":
        lastSeq = frame.seq;
        loads.clear();
        state = mergeSnapshot(state, frame.state);
        return; // "synced" follows: the screen is drawn once

      case "messages": {
        const { threadId, from, messages } = frame;
        if (from === 0) loads.delete(threadId);
        const earlier = from || undefined;
        state = {
          ...state,
          threads: state.threads.map((t) => {
            if (t.id !== threadId) return t;
            // The newest part shows at once; each part after it is the one before what is here.
            if (t.summary)
              return { ...t, messages, summary: undefined, earlier };
            return t.earlier === from + messages.length
              ? { ...t, messages: [...messages, ...t.messages], earlier }
              : t;
          }),
        };
        emitChange();
        void reconcile();
        return;
      }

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
        failedTries = 0;
        openActive();
        emitChange();
        void reconcile();
        void openLaunchFolder();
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
            receipts: frame.receipts,
            sessions: frame.sessions,
            projectId: frame.projectId,
            workspace: frame.workspace,
          });
        }
        return;
      }
    }
  };

  let unsubFrame = link.onFrame(handleServiceFrame);
  let unsubClose: (() => void) | undefined;

  // Links in a row that ended before "synced". Whatever ends them (a frame this terminal refuses, a service that
  // crashes) would end the next ones too, and each try makes the service load or send everything again.
  let failedTries = 0;
  const tryFailed = (reason = "closed") => {
    if (++failedTries >= MAX_FAILED_TRIES)
      closed = `habi service disconnected: ${MAX_FAILED_TRIES} tries failed (${reason}). Run "habi service restart", then open habi again.`;
  };

  // The service went away (crash, stop, restart): fail the commands it will never ack, then connect again
  // and take a fresh snapshot, so the screen never sits on a dead socket.
  const onLinkClosed = (reason?: string) => {
    if (quitting) return;
    synced = false;
    down = true;
    loads.clear();
    // A version mismatch would close every new link too: say so once instead of looping.
    if (!reconnect || reason?.includes("version mismatch"))
      closed = `habi service disconnected: ${reason ?? "closed"}`;
    else tryFailed(reason);
    for (const [id, resolve] of pendingAcks)
      resolve({
        commandId: id,
        ok: false,
        lost: true,
        error: `Service disconnected (${reason ?? "closed"}).`,
      });
    pendingAcks.clear();
    emitChange();
    if (closed || !reconnect) return void onNotify?.(closed);
    onNotify?.("habi service disconnected; reconnecting");
    void (async () => {
      while (!quitting) {
        // At once after the first failure, then 250 ms, 500 ms, 1 s.
        if (failedTries > 1) await Bun.sleep(250 * 2 ** (failedTries - 2));
        if (quitting) return;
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
        } catch (error) {
          tryFailed((error as Error).message.split("\n")[0]);
          if (closed) return (emitChange(), onNotify?.(closed));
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
    if (cmd.type === "open-session") ownCreatedThreads.add(cmd.threadId);
    return new Promise<AckResult>((resolve) => {
      pendingAcks.set(commandId, resolve);
      try {
        link.send({ v: PROTOCOL_VERSION, type: "command", commandId, cmd });
      } catch {
        pendingAcks.delete(commandId);
        resolve({
          commandId,
          ok: false,
          error: "The habi service is not connected.",
        });
      }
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

  const whyNot = async (cmd: Command) => {
    const ack = await sendCommand(cmd);
    return ack.ok ? undefined : (ack.error ?? "The habi service refused it.");
  };

  const textAt = (threadId: string, index: number) => {
    const prompt = state.queues[threadId]?.[index];
    return prompt === undefined ? undefined : queuedText(prompt);
  };

  const ready = () => synced && !down && !quitting;

  return {
    clientId,
    getUnsent: () => unsent,
    dismiss: (id) => settle(id, null),
    getConnection: () =>
      closed ||
      (down ? RECONNECTING : synced ? "" : "Connecting to the habi service…"),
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
        resolve({
          commandId: id,
          ok: false,
          lost: true,
          error: "Client detached.",
        });
      pendingAcks.clear();
    },
    dispatch,
    send(threadId, text, images) {
      const thread = state.threads.find((t) => t.id === threadId);
      if (!thread || thread.status === "running" || thread.status === "waiting")
        return false;
      if (!ready() || (!text.trim() && !images?.length)) return false;
      if (
        unsent.some(
          (u) =>
            u.threadId === threadId &&
            (u.state === "sending" || u.state === "checking"),
        )
      )
        return "The last message is still being sent.";
      return submit({ type: "send", threadId, text, images }, text, images);
    },
    queue(threadId, text, images) {
      if (!ready() || (!text.trim() && !images?.length)) return false;
      return submit(
        {
          type: "queue-add",
          threadId,
          text,
          ...(images?.length ? { images } : {}),
        },
        text,
        images,
      );
    },
    steer(threadId, text) {
      if (!ready() || !text.trim()) return false;
      return submit({ type: "steer", threadId, text }, text);
    },
    takeQueued(threadId, index) {
      const prompt = state.queues[threadId]?.[index];
      if (!ready() || prompt === undefined) return;
      const text = queuedText(prompt);
      submit(
        { type: "queue-remove", threadId, index, text },
        text,
        queuedImages(prompt),
      );
    },
    sendNow(threadId, index) {
      const text = textAt(threadId, index);
      return whyNot({ type: "send-now", threadId, index, text });
    },
    steerQueued(threadId, index) {
      const text = textAt(threadId, index);
      return whyNot({ type: "steer-queued", threadId, index, text });
    },
    cancel(threadId) {
      void sendCommand({ type: "cancel", threadId });
    },
    async workspace(cmd, ms = 30_000) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const silent = new Promise<WorkspaceAnswer & { unknown: true }>(
        (resolve) => {
          timer = setTimeout(
            () =>
              resolve({
                ok: false,
                unknown: true,
                error: "The habi service has not answered yet.",
              }),
            ms,
          );
        },
      );
      const answer = sendCommand(cmd).then(
        (ack) =>
          ack.workspace ?? { ok: false, error: ack.error, unknown: ack.lost },
      );
      return Promise.race([answer, silent]).finally(() => clearTimeout(timer));
    },
    openSession: (projectId, agentId, session, at) =>
      whyNot({
        ...at,
        type: "open-session",
        threadId: crypto.randomUUID(),
        projectId,
        agentId,
        session,
      }),
    async restartAgent(agentId, force) {
      const refused = await whyNot({ type: "restart-agent", agentId, force });
      const shown = state.threads.find((t) => t.id === state.activeThreadId);
      // The new process lists its models when a thread opens.
      if (!refused && shown?.agentId === agentId)
        void sendCommand({ type: "open-thread", threadId: shown.id });
      return refused;
    },
    addProvider: (instance) => whyNot({ type: "provider-add", instance }),
    removeProvider: (id) => whyNot({ type: "provider-remove", id }),
    async listSessions(agentId, cwd) {
      const ack = await sendCommand({ type: "list-sessions", agentId, cwd });
      if (!ack.ok) throw new Error(ack.error);
      return ack.sessions ?? [];
    },
    listModels: (agentId, cwd) => whyNot({ type: "list-models", agentId, cwd }),
    deleteThread(threadId) {
      void sendCommand({ type: "thread-delete", threadId });
    },
    changeSettings(settings: Settings) {
      void sendCommand({ type: "settings", settings });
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
