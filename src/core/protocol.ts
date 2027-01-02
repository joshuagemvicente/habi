// Phase 3 background service protocol (v3): shared JSON frame types, binary-safe encoding,
// UI vs. domain action classification, and pure catch-up resume decision (SPEC-phase3 step 1).
import type { AgentInstance } from "../agents/instance";
import type {
  AgentId,
  Attachment,
  FormAnswer,
  Limit,
  Model,
  SavedSession,
  SlashCommand,
} from "../agents/types";
import { withoutMessages } from "../state/summary";
import type { Action, AppState, Message } from "../state/types";
import type { WorkspaceAnswer, WorkspaceCommand } from "../workspace/requests";

// 2: receipts, guarded queue commands and service-owned agent control; a v1 service would misread them.
// 3: workspaces, their operations and commands; a v2 service would run a thread in its project's folder.
// 3: task runs (task-update, queued and interrupted tasks); a v2 terminal has no case for them.
// 4: queued prompts with images; an older one would show and send only their text.
// 5: a snapshot's messages come after it, in parts; an older terminal would show every thread empty.
// 6: a snapshot has no messages: a terminal asks for those of the threads it shows.
export const PROTOCOL_VERSION = 6 as const;
export type ProtocolVersion = typeof PROTOCOL_VERSION;

/**
 * The largest frame a terminal may send, as UTF-8 JSON: one prompt with its text and all its files. Files travel as
 * base64 (a third larger), so habi's largest image (20 MiB) takes 26.7 MiB of it.
 */
export const MAX_CLIENT_FRAME_BYTES = 32 * 1024 * 1024;
/**
 * About the most a part of a thread's messages takes, in characters of JSON. A long thread in one frame could end the
 * link: Bun's WebSocket client refuses a message over 128 MiB, however fast the terminal is.
 */
export const MESSAGES_PART_CHARS = 8 * 1024 * 1024;
/** About how many messages the first part of a thread has: what a terminal shows when the thread opens. */
export const FIRST_PART_MESSAGES = 200;

export const DEFAULT_RING_MAX_EVENTS = 128;
export const DEFAULT_RING_MAX_BYTES = 1024 * 1024; // 1 MiB
export const DEFAULT_IDLE_GRACE_SECONDS = 60;

/** Actions that stay local to each terminal client (selection, cursor, modals, filters). */
export const UI_ACTION_TYPES = [
  "route",
  "focus",
  "focus-cycle",
  "thread-select",
  "sidebar-move",
  "sidebar-cursor",
  "filter",
  "sidebar-tab",
  "sidebar-more",
  "sidebar-menu",
  "queue-pick",
  "capabilities",
] as const;

export type UiActionType = (typeof UI_ACTION_TYPES)[number];
export type UiAction = Extract<Action, { type: UiActionType }>;
export type DomainAction = Exclude<Action, { type: UiActionType }>;

const uiActionSet = new Set<string>(UI_ACTION_TYPES);

export const isUiAction = (action: Action): action is UiAction =>
  uiActionSet.has(action.type);
export const isDomainAction = (action: Action): action is DomainAction =>
  !uiActionSet.has(action.type);

/** The shared domain slice of AppState owned by the service and sent in snapshots. Its threads have no messages. */
export type DomainState = Pick<
  AppState,
  | "projects"
  | "repositories"
  | "workspaces"
  | "operations"
  | "overlapWarnings"
  | "threads"
  | "settings"
  | "groups"
  | "ungroupedCollapsed"
  | "queues"
>;

export function toDomainState(state: AppState): DomainState {
  return {
    projects: state.projects,
    repositories: state.repositories,
    workspaces: state.workspaces,
    operations: state.operations,
    overlapWarnings: state.overlapWarnings,
    threads: state.threads.map(withoutMessages),
    settings: state.settings,
    groups: state.groups,
    ungroupedCollapsed: state.ungroupedCollapsed,
    queues: state.queues,
  };
}

/** Live runtime metadata synced from daemon-owned agents to connected terminal clients. */
export type AgentMeta = {
  id: AgentId;
  commands: SlashCommand[];
  models: Model[];
  efforts: Model[];
  limits: Limit[];
  canSteer: boolean;
};

/** Side-effectful orchestrator commands executed by the service beyond pure reducer actions. */
export type ServiceCommand =
  | { type: "send"; threadId: string; text: string; images?: Attachment[] }
  | { type: "steer"; threadId: string; text: string }
  /** text: the queued prompt the user saw at index; another one there now is refused. */
  | { type: "send-now"; threadId: string; index: number; text?: string }
  | { type: "steer-queued"; threadId: string; index: number; text?: string }
  /** After a lost link: what became of these commands? seq: the last event the client had when it sent them. */
  | { type: "receipts"; commands: { id: string; seq: number }[] }
  | {
      type: "open-session";
      threadId: string; // made by the client, so it knows which new thread is its own
      projectId: string;
      agentId: AgentId;
      session: SavedSession;
      workspaceId?: string; // none = the project's folder
      subdir?: string;
    }
  /** start: the user begins a prompt, so the agent's session is made ready. */
  | { type: "open-thread"; threadId: string; start?: boolean }
  /** Registers a folder as a project, once however it is written. The ack carries the project's id. */
  | { type: "open-folder"; path: string }
  /** The ack carries the sessions. */
  | { type: "list-sessions"; agentId: AgentId; cwd: string }
  /** The models come as agent-meta; the ack says that the agent answered, or why not. */
  | { type: "list-models"; agentId: AgentId; cwd: string }
  /** Refused with AGENT_BUSY while a turn of the agent runs, unless force. */
  | { type: "restart-agent"; agentId: AgentId; force?: boolean }
  | { type: "provider-add"; instance: AgentInstance }
  | { type: "provider-remove"; id: string }
  | {
      type: "respond";
      threadId: string;
      requestId: string;
      optionId: string;
      answer?: FormAnswer;
    }
  | { type: "cancel"; threadId: string };

export type Command = DomainAction | ServiceCommand | WorkspaceCommand;

/** The error of a restart that would stop a running turn: the user has to say so. */
export const AGENT_BUSY = "A turn of this agent is running.";

export type Receipt = { ok: boolean; error?: string };

/** Client-to-service WebSocket frames (every frame carries v: 6). */
export type ClientFrame =
  | { v: ProtocolVersion; type: "hello"; clientId: string }
  | { v: ProtocolVersion; type: "subscribe"; afterSeq?: number }
  /** Asks for a thread's messages. */
  | { v: ProtocolVersion; type: "load"; threadId: string }
  | { v: ProtocolVersion; type: "command"; commandId: string; cmd: Command };

/** Service-to-client WebSocket frames (every frame carries v: 6). */
export type ServiceFrame =
  | {
      v: ProtocolVersion;
      type: "welcome";
      serviceId: string;
      pid: number;
      /** The service's habi version, and how many of its threads work or wait: a newer habi replaces an idle one. */
      app?: string;
      busy?: number;
      agents?: AgentMeta[];
    }
  /** Its threads have no messages: one with some has a summary, and "load" gets them. */
  | { v: ProtocolVersion; type: "snapshot"; seq: number; state: DomainState }
  /**
   * The answer to "load": the messages from seq `from` on. The newest part comes first, then each part before it, down
   * to seq 0. No event comes between the parts, so with each one the thread is as it is now, from that seq on.
   */
  | {
      v: ProtocolVersion;
      type: "messages";
      threadId: string;
      from: number;
      messages: Message[];
    }
  | { v: ProtocolVersion; type: "event"; seq: number; action: DomainAction }
  | { v: ProtocolVersion; type: "synced" }
  | { v: ProtocolVersion; type: "agent-meta"; agents: AgentMeta[] }
  | {
      v: ProtocolVersion;
      type: "ack";
      commandId: string;
      ok: boolean;
      error?: string;
      /** The answer to "receipts"; null: the service no longer knows. */
      receipts?: Record<string, Receipt | null>;
      sessions?: SavedSession[];
      projectId?: string;
      /** The answer to a workspace command. */
      workspace?: WorkspaceAnswer;
    };

export type ProtocolFrame = ClientFrame | ServiceFrame;

export type SequencedEvent = {
  seq: number;
  action: DomainAction;
};

export type ResumeInput = {
  afterSeq: number | undefined;
  currentSeq: number;
  ring: readonly SequencedEvent[];
};

export type ResumeDecision =
  | { kind: "replay"; events: SequencedEvent[] }
  | {
      kind: "snapshot";
      reason: "initial" | "invalid-cursor" | "cursor-ahead" | "gap";
    };

/**
 * Pure catch-up decision (T3 Code's decideThreadResume pattern):
 * - No cursor → initial snapshot.
 * - Invalid or ahead cursor → snapshot (e.g. service restarted with seq reset).
 * - Caught up (`afterSeq === currentSeq`) → empty replay (just `synced`).
 * - Behind and every missed seq `afterSeq + 1 .. currentSeq` is contiguous in `ring` → replay.
 * - Otherwise → snapshot due to gap.
 */
export function decideResume(input: ResumeInput): ResumeDecision {
  const { afterSeq, currentSeq, ring } = input;
  if (afterSeq === undefined) return { kind: "snapshot", reason: "initial" };
  if (!Number.isInteger(afterSeq) || afterSeq < 0)
    return { kind: "snapshot", reason: "invalid-cursor" };
  if (afterSeq > currentSeq)
    return { kind: "snapshot", reason: "cursor-ahead" };
  if (afterSeq === currentSeq) return { kind: "replay", events: [] };

  const startSeq = afterSeq + 1;
  const startIdx = ring.findIndex((e) => e.seq === startSeq);
  if (startIdx === -1) return { kind: "snapshot", reason: "gap" };

  const expectedCount = currentSeq - afterSeq;
  if (ring.length - startIdx !== expectedCount)
    return { kind: "snapshot", reason: "gap" };

  const events = ring.slice(startIdx);
  for (let i = 0; i < events.length; i++) {
    if (events[i]!.seq !== startSeq + i)
      return { kind: "snapshot", reason: "gap" };
  }
  return { kind: "replay", events };
}

const U8_KEY = "$habi_u8";

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const encode = (value: unknown): string =>
  JSON.stringify(value, (_, v: unknown) =>
    v instanceof Uint8Array
      ? { [U8_KEY]: Buffer.from(v).toString("base64") }
      : v,
  );

/** Encodes a protocol frame to JSON, preserving Uint8Array payloads (e.g. image attachments). */
export const encodeFrame = (frame: ProtocolFrame): string => encode(frame);

/**
 * A thread's messages as frames, the newest part first: a terminal shows that one at once, and the parts before it
 * follow, each of about partChars. The first part ends at a prompt once it has firstPart messages, so the blocks a
 * terminal makes of it stay as they are when the rest arrives. A message is encoded once, to measure and to send it;
 * a part is made only when the one before is sent.
 */
export function* messageFrames(
  threadId: string,
  messages: Message[],
  partChars = MESSAGES_PART_CHARS,
  firstPart = FIRST_PART_MESSAGES,
): Generator<[frame: ServiceFrame, data: string]> {
  const v = PROTOCOL_VERSION;
  /** The part that starts at `from`; json holds its messages from the last one back. */
  const part = (from: number, json: string[]): [ServiceFrame, string] => [
    {
      v,
      type: "messages",
      threadId,
      from,
      messages: messages.slice(from, from + json.length),
    },
    `{"v":${v},"type":"messages","threadId":${JSON.stringify(threadId)},"from":${from},"messages":[${json.reverse().join(",")}]}`,
  ];
  let chars = 0;
  let json: string[] = [];
  let first = true;
  for (let i = messages.length - 1; i >= 0; i--) {
    const one = encode(messages[i]);
    const next = messages[i + 1];
    const full =
      chars + one.length > partChars ||
      (first &&
        json.length >= firstPart &&
        next?.role === "user" &&
        !next.steer);
    if (json.length && full) {
      yield part(i + 1, json);
      chars = 0;
      json = [];
      first = false;
    }
    json.push(one);
    chars += one.length;
  }
  yield part(0, json);
}

export type DecodeResult =
  | { ok: true; frame: ProtocolFrame }
  | { ok: false; reason: "invalid-json" | "invalid-frame" }
  | {
      ok: false;
      reason: "version-mismatch";
      found: number;
      expected: ProtocolVersion;
    };

function isValidFrameShape(raw: Record<string, unknown>): boolean {
  switch (raw.type) {
    case "hello":
      return typeof raw.clientId === "string" && raw.clientId.length > 0;
    case "subscribe":
      return raw.afterSeq === undefined || typeof raw.afterSeq === "number";
    case "command":
      return (
        typeof raw.commandId === "string" &&
        raw.commandId.length > 0 &&
        isRecord(raw.cmd) &&
        typeof raw.cmd.type === "string"
      );
    case "welcome":
      return typeof raw.serviceId === "string" && typeof raw.pid === "number";
    case "snapshot":
      return typeof raw.seq === "number" && isRecord(raw.state);
    case "messages":
      return (
        typeof raw.threadId === "string" &&
        typeof raw.from === "number" &&
        Array.isArray(raw.messages)
      );
    case "load":
      return typeof raw.threadId === "string";
    case "event":
      return (
        typeof raw.seq === "number" &&
        isRecord(raw.action) &&
        typeof raw.action.type === "string"
      );
    case "synced":
      return true;
    case "agent-meta":
      return Array.isArray(raw.agents);
    case "ack":
      return (
        typeof raw.commandId === "string" &&
        typeof raw.ok === "boolean" &&
        (raw.error === undefined || typeof raw.error === "string")
      );
    default:
      return false;
  }
}

/** Decodes and validates a JSON protocol frame, restoring Uint8Array payloads and checking version. */
export function decodeFrame(raw: string): DecodeResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw, (_, value: unknown) => {
      if (
        isRecord(value) &&
        typeof value[U8_KEY] === "string" &&
        Object.keys(value).length === 1
      ) {
        return Uint8Array.from(Buffer.from(value[U8_KEY], "base64"));
      }
      return value;
    });
  } catch {
    return { ok: false, reason: "invalid-json" };
  }

  if (!isRecord(parsed) || typeof parsed.v !== "number") {
    return { ok: false, reason: "invalid-frame" };
  }
  if (parsed.v !== PROTOCOL_VERSION) {
    return {
      ok: false,
      reason: "version-mismatch",
      found: parsed.v,
      expected: PROTOCOL_VERSION,
    };
  }
  if (!isValidFrameShape(parsed)) {
    return { ok: false, reason: "invalid-frame" };
  }
  return { ok: true, frame: parsed as ProtocolFrame };
}
