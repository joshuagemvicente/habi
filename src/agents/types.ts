import type { ProviderAuth } from "./auth";
import type { InstallSpec } from "./install";
import type { AgentInstance } from "./instance";
import type { TaskHost } from "./mcp/habi-server";
// Coding agents ("harnesses") that habi runs: Codex, Claude Code, Gemini CLI, Antigravity, pi, …

export type AgentId = string; // "claude", "codex", or an instance id from settings.json

/** How habi connects to a provider: generic ACP or a provider-native SDK / RPC adapter. */
export type TransportKind = "acp" | "native";

export type ProviderCreateOptions = {
  tasks?: TaskHost;
  instance?: AgentInstance;
  transport?: TransportKind;
};

/** Self-describing harness registration: adding a new provider is one folder + one entry in catalog.ts. */
export type ProviderDefinition = {
  readonly id: string;
  readonly label: string;
  readonly how: string;
  readonly phase: number;
  readonly binary: string;
  readonly configDirEnv?: string; // e.g. CLAUDE_CONFIG_DIR, CODEX_HOME
  readonly supportsInstances: boolean;
  readonly transports: readonly TransportKind[];
  readonly defaultTransport: TransportKind;
  readonly install?: InstallSpec;
  readonly create: (options?: ProviderCreateOptions) => Agent;
};

/**
 * How a delegated child task stands (SPEC-v2 section 4). task_status reports "waiting-approval" from the thread's status.
 * queued: accepted, its agent has not got it. interrupted: habi stopped under it, which is not the agent's failure.
 */
export type TaskStatus =
  "queued" | "running" | "done" | "failed" | "cancelled" | "interrupted";

/** The message of a listModels that needs a sign-in first. */
export const NOT_SIGNED_IN = "Not signed in";

/** A model the agent offers (ACP's "model" config option): id is what habi sends back, name is shown. */
export type Model = { id: string; name: string };

export type ToolCall = {
  id: string;
  title: string; // the target: a path, a command, a search pattern or a URL
  kind: "read" | "edit" | "search" | "execute" | "fetch" | "other"; // ACP's tool kinds; delete, move, think and switch_mode show as "other"
  status: "pending" | "running" | "done" | "failed" | "rejected";
  summary?: string; // short result for the row, e.g. "84 lines", "6 matches", "exit 0 · 0:02"
  output?: string; // full text output (execute, fetch, failures); the UI folds it, keeping the tail
  diff?: string; // unified diff text, for kind "edit"
  parentId?: string; // a subagent's call: the id of the Task call that started it (ACP _meta.claudeCode.parentToolUseId)
  images?: AgentImage[]; // images in the result, e.g. Claude's Read of a PNG
};

/** An image the agent shows. source is a file path or the image bytes (OpenTUI's ImageSource subset). */
export type AgentImage = {
  name: string;
  source: string | Uint8Array;
  width?: number;
  height?: number;
  at?: number; // where its "[Image #1]" starts in the prompt's text (state/image-blocks.ts)
};
/** A paste of 32 KiB or more (SPEC-phase2 step 19): an attachment, sent as an embedded text resource. */
export type PastedText = { name: string; text: string };
/** What waits in the composer and goes with a prompt; the field is still called images. */
export type Attachment = AgentImage | PastedText;
export const isPastedText = (a: Attachment): a is PastedText => "text" in a;
/** An attachment's row label: a pasted text with its size. */
export const attachmentName = (a: Attachment) =>
  isPastedText(a)
    ? `${a.name} · ${Math.round(new TextEncoder().encode(a.text).length / 1000)} KB`
    : a.name;

/** How much the agent may do without asking; `sessionMode` in acp.ts maps it to each adapter's session mode. */
export type PermissionMode = "supervised" | "auto-edits" | "auto" | "full";
export const permissionModes: {
  id: PermissionMode;
  label: string;
  short: string;
  description: string;
}[] = [
  {
    id: "supervised",
    label: "Supervised",
    short: "supervised",
    description: "Ask before commands and file changes.",
  },
  {
    id: "auto-edits",
    label: "Auto-accept edits",
    short: "auto-edits",
    description: "Auto-approve edits, ask before other actions.",
  },
  {
    id: "auto",
    label: "Auto",
    short: "auto",
    description:
      "Supported providers approve routine actions; others still ask.",
  },
  {
    id: "full",
    label: "Full access",
    short: "full",
    description: "Allow commands and edits without prompts.",
  },
];

/** The highest mode in `allowed` that does not exceed `permission` (never escalates). Empty `allowed` keeps `permission`. If every allowed mode is higher, the answer is `supervised`. */
export function fitPermission(
  permission: PermissionMode,
  allowed?: readonly PermissionMode[],
): PermissionMode {
  if (!allowed?.length || allowed.includes(permission)) return permission;
  const at = permissionModes.findIndex((m) => m.id === permission);
  for (let i = at - 1; i >= 0; i--) {
    const mode = permissionModes[i]!.id;
    if (allowed.includes(mode)) return mode;
  }
  // Nothing at or below: a higher mode would give the agent more than the user set.
  return "supervised";
}

export type ApprovalOption = {
  id: string;
  label: string;
  kind: "allow" | "reject";
};
/** A form an agent asks the user to fill (ACP form elicitation, e.g. Claude's AskUserQuestion; SPEC-phase2 step 14). */
export type FormField = {
  key: string;
  kind: "single" | "multi" | "text";
  title?: string;
  description?: string;
  options: { value: string; label: string; description?: string }[];
};
export type FormAnswer = Record<string, string | string[]>;
/** form: set for a questionnaire; then options are "accept" (send the answer) and "decline" (the user skipped). */
export type ApprovalRequest = {
  id: string;
  toolCallId: string;
  title: string;
  options: ApprovalOption[];
  form?: FormField[];
};

/** One step of the agent's plan (ACP's "plan" update). */
export type PlanEntry = {
  text: string;
  status: "pending" | "running" | "done";
};

/** A command the agent offers; the composer suggests it after "/" and sends the text as typed. */
export type SlashCommand = { name: string; description: string; hint?: string };

export type AgentEvent =
  | { type: "text"; delta: string }
  | { type: "thought"; delta: string } // the agent's thinking, shown folded
  | { type: "image"; image: AgentImage }
  | { type: "tool-call"; call: ToolCall } // sent again with the same call.id when its status changes
  | { type: "plan"; entries: PlanEntry[] } // the whole plan, sent again when a step changes
  | { type: "approval-request"; request: ApprovalRequest }
  | { type: "mode"; permission?: PermissionMode; plan: boolean } // the agent changed its own mode; no permission means keep the thread's
  | { type: "session"; sessionId: string } // the thread has a new agent session; saved, so a restart can resume it
  | { type: "model"; model: string } // the session's model, when it is not the one the request asked for
  | { type: "notice"; text: string } // a line in the transcript; does not end the turn
  | { type: "user"; text: string } // a loaded session's replayed user message (a chunk of it); only from load()
  | { type: "resuming"; on: boolean } // the turn waits for the agent to open the thread's saved session again
  | { type: "context-sent" } // the prompt that carries the request's context was sent (the handoff is delivered)
  | { type: "usage"; used: number; size: number; cost?: number } // context tokens used of size; cost: the session's USD so far
  // NOTE: on "done" and "error" the UI marks tool calls still pending or running as failed, so no spinner outlives the turn.
  | { type: "done"; reason: "end" | "cancelled" }
  | { type: "error"; message: string; kind: "usage-limit" | "auth" | "other" }; // ends the turn; no "done" follows

/** An agent session that habi may not have started (SPEC-phase2 step 13). */
export type SavedSession = {
  sessionId: string;
  title?: string;
  updatedAt?: string;
};
export const sessionTitle = (s: SavedSession) => s.title ?? "Untitled session";

/** One usage limit of the account, as T3 Code's rate-limit row (SPEC-phase2 step 16). */
export type Limit = {
  label: string;
  pool?: string; // the provider's id of what is limited: the whole account, or one model
  window?: string; // how long it counts, as an ISO 8601 duration: "PT5H", "P7D"
  usedPercent?: number;
  resetsAt?: string;
};

export type PromptRequest = {
  threadId: string;
  cwd: string;
  text: string;
  images?: Attachment[]; // pasted into the prompt: ACP image blocks (a pasted text: a resource block) after the text
  context?: string; // a handoff from the thread's earlier agent (SPEC-phase2 step 25): its own text block before the text
  fullContext?: string; // the whole history: sent in place of context when the session is new (a resume failed; audit finding 3)
  permission: PermissionMode;
  plan: boolean; // plan mode: the agent proposes a plan and changes no files
  sessionId?: string; // the thread's saved agent session, resumed when the agent has none in memory
  model?: string; // the thread's model id; none = the agent's default (SPEC-v2 step 3)
  effort?: string; // the thread's reasoning effort id; none = the agent's default (SPEC-phase2 step 18)
  goal?: boolean; // the thread has a goal that is not finished: the agent may go on with it after this prompt
  tools?: boolean; // declare habi's MCP server to the session (SPEC-v2 step 5); false for a child thread (depth 1)
};

export interface Agent {
  readonly id: AgentId;
  readonly label: string;
  /** The permission modes this agent enforces itself. The UI offers only these; habi never fakes one by answering approvals. */
  readonly permissions: PermissionMode[];
  /** Whether the agent has a plan mode. The UI hides the plan toggle otherwise. */
  readonly planMode: boolean;
  readonly commands: SlashCommand[];
  /** The models the agent offers; empty until a session has listed them (after the first turn). */
  readonly models: Model[];
  /** Whether steer() can put a prompt into a running turn (SPEC-v1 step 13). Known once the agent has started. */
  readonly canSteer: boolean;
  /** Sets up the thread's session without a prompt, so its commands and models are known before the first turn. Never rejects. */
  open?(request: Omit<PromptRequest, "text">): Promise<void>;
  /** Asks for the models in a session of its own, which is not kept, and puts them in `models`. Rejects with the reason. */
  listModels?(cwd: string): Promise<void>;
  /** The effort levels of the last session's model (ACP thought_level select); empty when it has none (SPEC-phase2 step 18). */
  readonly efforts?: Model[];
  /** The model id `efforts` belongs to: another model can have other levels. */
  readonly effortsModel?: string;
  /** The account's limits (ACP quota/status_update), for every thread of the agent; empty until the agent reports them. */
  readonly limits?: Limit[];
  /** The folder's earlier sessions, also ones started outside habi (ACP session/list); [] when the agent cannot list them (SPEC-phase2 step 13). Rejects with the reason when it fails. */
  listSessions?(cwd: string): Promise<SavedSession[]>;
  /**
   * Opens the request's sessionId in the thread (ACP session/load): emits its replayed history, then resolves; the next prompt
   * goes on in it. A failure emits one "error" event. Never rejects.
   */
  load?(
    request: Omit<PromptRequest, "text">,
    emit: (event: AgentEvent) => void,
  ): Promise<void>;
  /** Calls listener when commands, models or limits change; returns the unsubscribe. */
  onChange?(listener: () => void): () => void;
  /** Runs one turn. Emits events, the last one is "done" or "error", then the promise resolves. Never rejects. */
  prompt(
    request: PromptRequest,
    emit: (event: AgentEvent) => void,
  ): Promise<void>;
  /**
   * Puts a prompt into the thread's running turn, without a cancel; its reply streams in that turn.
   * Resolves false when the agent did not take it (no running turn, or it cannot steer); never rejects.
   */
  steer(threadId: string, text: string): Promise<boolean>;
  /** Answers the pending approval request of a thread. Ignored if requestId is not the pending one. */
  respond(
    threadId: string,
    requestId: string,
    optionId: string,
    answer?: FormAnswer,
  ): void; // answer: a form's, with "accept"
  /**
   * Stops the running turn of a thread; the turn then emits { type: "done", reason: "cancelled" }.
   * Safe at any time, also before the agent has registered the prompt (an early ACP cancel can strand a session).
   */
  cancel(threadId: string): void;
  /** The thread was deleted: drop its session, so no agent process is kept for it. */
  forget(threadId: string): void;
  /**
   * Closes the thread's session, which stops its process and tools; the next prompt resumes it. Resolves false, and closes
   * nothing, when the agent cannot do that or something still runs in the session.
   */
  release?(threadId: string): Promise<boolean>;
  /** Stops everything, without further events. Called once from quit(). */
  dispose(): void | Promise<void>;
  auth?: ProviderAuth; // sign-in status and methods
  apiKey?: {
    save: (key: string) => Promise<void>;
    remove: () => Promise<unknown>;
    saved: () => Promise<boolean>;
  }; // Claude's keychain key
  restart?(): Promise<void>; // stop the agent's process; the next prompt starts a new one (after a sign-in change)
}
