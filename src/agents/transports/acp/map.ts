// Phase 2, step 3: pure mappings from ACP messages to habi types (docs/SPEC-phase2.md, section 4).
// No process and no connection here: createAcpAgent (step 4) calls these.
import type {
  AvailableCommand,
  RequestPermissionRequest,
  SessionConfigOption,
  SessionUpdate,
  StopReason,
  ToolCall as AcpToolCall,
  ToolCallUpdate,
} from "@agentclientprotocol/sdk/unstable"; // the same entry as acp-agent.ts
import { createTwoFilesPatch, FILE_HEADERS_ONLY } from "diff";
import {
  fitPermission,
  type AgentEvent,
  type AgentImage,
  type ApprovalRequest,
  type FormField,
  type Model,
  type PermissionMode,
  type PlanEntry,
  type SlashCommand,
  type ToolCall,
} from "../../types";

const sameKinds = new Set<string>([
  "read",
  "edit",
  "search",
  "execute",
  "fetch",
]);

export type ParentIdExtractor = (update: {
  _meta?: { [key: string]: unknown } | null;
}) => string | undefined;

/** Claude's tools that go on after their turn. */
const KEEPS_RUNNING = ["Monitor", "Workflow", "CronCreate", "ScheduleWakeup"];

/** Whether the update tells of work that goes on after the turn. Claude says so; Codex leaves the call running. */
export function startsBackground(update: {
  rawInput?: unknown;
  _meta?: { [key: string]: unknown } | null;
}): boolean {
  const { toolName, toolResponse } = (update._meta?.claudeCode ?? {}) as {
    toolName?: string;
    toolResponse?: { backgroundTaskId?: unknown; isAsync?: unknown } | null;
  };
  const input = update.rawInput as
    { run_in_background?: unknown } | null | undefined;
  return (
    Boolean(toolResponse?.backgroundTaskId) ||
    toolResponse?.isAsync === true ||
    input?.run_in_background === true ||
    KEEPS_RUNNING.includes(toolName ?? "")
  );
}

/** The Task call a subagent's update belongs to: claude-agent-acp's `_meta.claudeCode.parentToolUseId` (sdk-to-acp.js:9-16). */
export function parentToolUseId(update: {
  _meta?: { [key: string]: unknown } | null;
}): string | undefined {
  const id = (
    update._meta?.claudeCode as { parentToolUseId?: unknown } | undefined
  )?.parentToolUseId;
  return typeof id === "string" ? id : undefined;
}

/** An ACP image block with its bytes (one with only a uri is skipped by the callers). */
function toImage(block: { data: string; mimeType: string }): AgentImage {
  const ext = block.mimeType.split("/")[1]?.split("+")[0] || "png"; // image/svg+xml: svg
  return {
    name: `image.${ext}`,
    source: Uint8Array.from(Buffer.from(block.data, "base64")),
  };
}

/** Merges a tool_call or tool_call_update into the call kept for its id. Updates carry only changed fields. */
export function mergeToolCall(
  prev: ToolCall | undefined,
  acp: AcpToolCall | ToolCallUpdate,
  extractParentId: ParentIdExtractor = parentToolUseId,
): ToolCall {
  const call: ToolCall = prev
    ? { ...prev }
    : { id: acp.toolCallId, title: "", kind: "other", status: "running" };

  if (acp.title) call.title = acp.title;
  const parent = extractParentId(acp);
  if (parent) call.parentId = parent;
  if (acp.kind)
    call.kind = sameKinds.has(acp.kind)
      ? (acp.kind as ToolCall["kind"])
      : "other";

  // A rejected call stays rejected: the adapter reports it as failed after the user says no.
  if (acp.status && call.status !== "rejected") {
    call.status =
      acp.status === "completed"
        ? "done"
        : acp.status === "failed"
          ? "failed"
          : "running";
  }

  // content replaces the whole collection (ACP v1), so output and diff come from it alone (REVIEW-acp C3).
  if (acp.content) {
    const text = acp.content.flatMap((c) =>
      c.type === "content" && c.content.type === "text" ? [c.content.text] : [],
    );
    const diffs = acp.content.flatMap((c) =>
      c.type === "diff"
        ? [unifiedDiff(c.path, c.oldText ?? "", c.newText)]
        : [],
    );
    const images = acp.content.flatMap((c) =>
      c.type === "content" && c.content.type === "image" && c.content.data
        ? [toImage(c.content)]
        : [],
    );
    call.output = text.length ? text.join("\n") : undefined;
    call.images = images.length ? images : undefined;
    call.diff = diffs.length ? diffs.join("\n") : undefined; // one patch per file
  }

  return call;
}

/** A unified diff of one file, 3 lines of context, CRLF read as LF; no final newline. */
export function unifiedDiff(
  path: string,
  oldText: string,
  newText: string,
): string {
  return createTwoFilesPatch(
    `a/${path}`,
    `b/${path}`,
    oldText,
    newText,
    undefined,
    undefined,
    {
      headerOptions: FILE_HEADERS_ONLY,
      stripTrailingCr: true,
    },
  ).replace(/\n$/, "");
}

/**
 * Maps one session/update to a habi event. calls keeps tool calls by id and is changed in place.
 * Returns undefined for updates habi does not show (commands, mode, usage, session info, …).
 */
export function mapUpdate(
  update: SessionUpdate,
  calls: Map<string, ToolCall>,
  modes: ModeIds | null = claudeModes,
  extractParentId: ParentIdExtractor = parentToolUseId,
): AgentEvent | undefined {
  switch (update.sessionUpdate) {
    case "agent_message_chunk":
    case "agent_thought_chunk": {
      const block = update.content;
      if (block.type === "text")
        return {
          type:
            update.sessionUpdate === "agent_message_chunk" ? "text" : "thought",
          delta: block.text,
        };
      if (
        block.type === "image" &&
        block.data &&
        update.sessionUpdate === "agent_message_chunk"
      )
        return { type: "image", image: toImage(block) };
      return undefined;
    }
    case "tool_call":
    case "tool_call_update": {
      const call = mergeToolCall(
        calls.get(update.toolCallId),
        update,
        extractParentId,
      );
      calls.set(call.id, call);
      return { type: "tool-call", call };
    }
    case "plan":
      return {
        type: "plan",
        entries: update.entries.map((e): PlanEntry => ({
          text: e.content,
          status:
            e.status === "completed"
              ? "done"
              : e.status === "in_progress"
                ? "running"
                : "pending",
        })),
      };
    case "current_mode_update":
      return modeEvent(update.currentModeId, modes);
    case "usage_update":
      return {
        type: "usage",
        used: update.used,
        size: update.size,
        ...(update.cost?.currency === "USD"
          ? { cost: update.cost.amount }
          : {}),
      };
    default:
      return undefined;
  }
}

/**
 * The session's model choice: ACP's select option of category "model" (both adapters use id "model"). Groups are flattened.
 * With category "thought_level": the reasoning effort of the session's model (claude-agent-acp's "effort", SPEC-phase2 step 18).
 */
export function modelOption(
  options: SessionConfigOption[] | null | undefined,
  category = "model",
): { configId: string; current: string; models: Model[] } | undefined {
  const option = options?.find(
    (o) => o.category === category && o.type === "select",
  );
  if (!option || option.type !== "select") return undefined;
  const values = option.options.flatMap((o) =>
    "group" in o ? o.options : [o],
  );
  return {
    configId: option.id,
    current: option.currentValue,
    models: values.map((v) => ({ id: v.value, name: v.name })),
  };
}

export function toCommands(commands: AvailableCommand[]): SlashCommand[] {
  return commands.map((c) => ({
    name: c.name,
    description: c.description,
    ...(c.input?.hint ? { hint: c.input.hint } : {}),
  }));
}

/** requestId is habi's own id for the request; the answer goes back by optionId. */
export function toApprovalRequest(
  params: RequestPermissionRequest,
  requestId: string,
): ApprovalRequest {
  return {
    id: requestId,
    toolCallId: params.toolCall.toolCallId,
    title: params.toolCall.title ?? "",
    options: params.options.map((o) => ({
      id: o.optionId,
      label: o.name,
      kind: o.kind.startsWith("allow") ? "allow" : "reject",
    })),
  };
}

/** A form elicitation as an approval in the queue. Only string fields (single, multi or free text) are shown. */
export function toFormRequest(
  params: {
    message: string;
    toolCallId?: string | null;
    requestedSchema?: { properties?: Record<string, unknown> };
  },
  requestId: string,
): ApprovalRequest {
  type Opt = { const: string; title?: string; description?: string };
  type Prop = {
    type?: string;
    title?: string;
    description?: string;
    oneOf?: Opt[];
    enum?: string[];
    items?: { anyOf?: Opt[]; enum?: string[] };
  };
  const options = (opts?: Opt[], values?: string[]) =>
    opts?.map((o) => ({
      value: o.const,
      label: o.title ?? o.const,
      ...(o.description ? { description: o.description } : {}),
    })) ??
    values?.map((v) => ({ value: v, label: v })) ??
    [];
  const form = Object.entries(
    (params.requestedSchema?.properties ?? {}) as Record<string, Prop>,
  ).flatMap(([key, p]): FormField[] => {
    const head = {
      key,
      ...(p.title ? { title: p.title } : {}),
      ...(p.description ? { description: p.description } : {}),
    };
    if (p.type === "array")
      return [
        {
          ...head,
          kind: "multi",
          options: options(p.items?.anyOf, p.items?.enum),
        },
      ];
    if (p.type !== "string") return []; // shortcut: number and boolean fields are not shown; add them when an agent asks one
    const opts = options(p.oneOf, p.enum);
    return [{ ...head, kind: opts.length ? "single" : "text", options: opts }];
  });
  return {
    id: requestId,
    toolCallId: params.toolCallId ?? "",
    title: params.message,
    options: [
      { id: "accept", label: "Send", kind: "allow" },
      { id: "decline", label: "Skip", kind: "reject" },
    ],
    form,
  };
}

export function stopEvent(reason: StopReason): AgentEvent {
  if (reason === "end_turn") return { type: "done", reason: "end" };
  if (reason === "cancelled") return { type: "done", reason: "cancelled" };
  return {
    type: "error",
    kind: "other",
    message: `The turn stopped: ${reason.replaceAll("_", " ")}.`,
  };
}

/** Legacy ACP `models` block (used by Gemini CLI instead of configOptions). */
export type LegacyModelsBlock = {
  currentModelId?: string | null;
  availableModels?: Array<{ modelId: string; name?: string | null }> | null;
};

export function legacyModelOption(
  raw: unknown,
): { current?: string; models: Model[] } | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const block = raw as LegacyModelsBlock;
  if (
    !Array.isArray(block.availableModels) ||
    block.availableModels.length === 0
  )
    return undefined;
  const models = block.availableModels
    .filter((m): m is { modelId: string; name?: string | null } =>
      Boolean(m && typeof m.modelId === "string"),
    )
    .map((m) => ({ id: m.modelId, name: m.name?.trim() || m.modelId }));
  if (models.length === 0) return undefined;
  return {
    current:
      typeof block.currentModelId === "string"
        ? block.currentModelId
        : undefined,
    models,
  };
}

/** Each adapter's session mode id for a habi permission mode. Partial when an agent supports a subset. */
export type ModeIds = Partial<Record<PermissionMode, string>>;
export const claudeModes: ModeIds = {
  supervised: "default",
  "auto-edits": "acceptEdits",
  auto: "auto",
  full: "bypassPermissions",
};
// codex-acp 2.16.1's AgentMode (dist/index.js:36542-36590). Codex has no plan mode.
export const codexModes: ModeIds = {
  supervised: "read-only",
  "auto-edits": "workspace-write",
  auto: "agent",
  full: "agent-full-access",
};
// Antigravity CLI (`agy acp`): default, accept-edits, auto, plan.
export const antigravityModes: ModeIds = {
  supervised: "default",
  "auto-edits": "accept-edits",
  auto: "auto",
};
// Gemini CLI (`gemini --acp`): default, autoEdit, yolo, plan.
export const geminiModes: ModeIds = {
  supervised: "default",
  "auto-edits": "autoEdit",
  full: "yolo",
};

// OpenCode (`opencode acp`): its modes are its agents. habi declares the first two (providers/opencode/acp.ts); "build" is OpenCode's default.
export const opencodeModes: ModeIds = {
  supervised: "habi-supervised",
  "auto-edits": "habi-auto-edits",
  full: "build",
};

/** The adapter's session mode for a habi permission mode; plan mode wins over the permission mode. Returns undefined when modes is null. */
export function sessionMode(
  permission: PermissionMode,
  plan: boolean,
  modes: ModeIds | null = claudeModes,
): string | undefined {
  if (modes === null) return undefined;
  if (plan) return "plan";
  const allowed = (Object.keys(modes) as PermissionMode[]).filter(
    (k) => modes[k] !== undefined,
  );
  return modes[fitPermission(permission, allowed)] ?? modes.supervised;
}

/** The reverse of sessionMode, for a mode the agent changed by itself (current_mode_update). An unknown mode or null modes gives no event. */
export function modeEvent(
  modeId: string,
  modes: ModeIds | null = claudeModes,
): AgentEvent | undefined {
  if (modes === null) return undefined;
  if (modeId === "plan") return { type: "mode", plan: true };
  const permission = (Object.keys(modes) as PermissionMode[]).find(
    (p) => modes[p] === modeId,
  );
  return permission && { type: "mode", permission, plan: false };
}

export const claudeSignIn =
  "Press F4 to sign in (or run `claude`, then /login)";
export const codexSignIn = "Press F4 to sign in (or run `codex login`)";
export const antigravitySignIn = "Press F4 to sign in (or run `agy login`)";
export const piSignIn = "Run `pi` and `/login` in your terminal";
export const geminiSignIn = "Run `gemini` in your terminal to sign in";
export const opencodeSignIn =
  "Press F4 to connect a provider (or run `opencode auth login`)";

/** Maps a rejected ACP request (a RequestError or any thrown value) to the turn's error event. signIn: how this agent's user signs in. */
export function errorEvent(error: unknown, signIn = claudeSignIn): AgentEvent {
  const e = (error ?? {}) as {
    code?: number;
    message?: string;
    data?: { errorKind?: string; resetsAt?: string };
  };
  const message = e.message || String(error);
  if (e.code === -32003 || e.data?.errorKind === "rate_limit") {
    const at = e.data?.resetsAt ? new Date(e.data.resetsAt) : undefined;
    const reset =
      at && !Number.isNaN(at.getTime())
        ? ` It resets at ${at.toLocaleString()}.`
        : "";
    return {
      type: "error",
      kind: "usage-limit",
      message: `Usage limit reached.${reset}`,
    };
  }
  if (e.code === -32000)
    return {
      type: "error",
      kind: "auth",
      message: `Not signed in. ${signIn}, and send again.`,
    };
  return { type: "error", kind: "other", message };
}
