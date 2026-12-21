// Phase 2, step 3: pure mappings from ACP messages to likha types (docs/SPEC-phase2.md, section 4).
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
import type {
  AgentEvent,
  AgentImage,
  ApprovalRequest,
  FormField,
  Model,
  PermissionMode,
  PlanEntry,
  SlashCommand,
  ToolCall,
} from "../../types";

const sameKinds = new Set<string>([
  "read",
  "edit",
  "search",
  "execute",
  "fetch",
]);

/** The Task call a subagent's update belongs to: claude-agent-acp's `_meta.claudeCode.parentToolUseId` (sdk-to-acp.js:9-16). */
export function parentToolUseId(update: { _meta?: { [key: string]: unknown } | null }): string | undefined {
  const id = (update._meta?.claudeCode as { parentToolUseId?: unknown } | undefined)?.parentToolUseId;
  return typeof id === "string" ? id : undefined;
}

/** An ACP image block with its bytes (one with only a uri is skipped by the callers). */
function toImage(block: { data: string; mimeType: string }): AgentImage {
  const ext = block.mimeType.split("/")[1]?.split("+")[0] || "png"; // image/svg+xml: svg
  return { name: `image.${ext}`, source: Uint8Array.from(Buffer.from(block.data, "base64")) };
}

/** Merges a tool_call or tool_call_update into the call kept for its id. Updates carry only changed fields. */
export function mergeToolCall(
  prev: ToolCall | undefined,
  acp: AcpToolCall | ToolCallUpdate,
): ToolCall {
  const call: ToolCall = prev
    ? { ...prev }
    : { id: acp.toolCallId, title: "", kind: "other", status: "running" };

  if (acp.title) call.title = acp.title;
  const parent = parentToolUseId(acp);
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
      c.type === "diff" ? [unifiedDiff(c.path, c.oldText ?? "", c.newText)] : [],
    );
    const images = acp.content.flatMap((c) => (c.type === "content" && c.content.type === "image" && c.content.data ? [toImage(c.content)] : []));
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
  return createTwoFilesPatch(`a/${path}`, `b/${path}`, oldText, newText, undefined, undefined, {
    headerOptions: FILE_HEADERS_ONLY,
    stripTrailingCr: true,
  }).replace(/\n$/, "");
}

/**
 * Maps one session/update to a likha event. calls keeps tool calls by id and is changed in place.
 * Returns undefined for updates likha does not show (commands, mode, usage, session info, …).
 */
export function mapUpdate(
  update: SessionUpdate,
  calls: Map<string, ToolCall>,
  modes: ModeIds = claudeModes,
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
      if (block.type === "image" && block.data && update.sessionUpdate === "agent_message_chunk")
        return { type: "image", image: toImage(block) };
      return undefined;
    }
    case "tool_call":
    case "tool_call_update": {
      const call = mergeToolCall(calls.get(update.toolCallId), update);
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
      return { type: "usage", used: update.used, size: update.size, ...(update.cost?.currency === "USD" ? { cost: update.cost.amount } : {}) };
    default:
      return undefined;
  }
}

/**
 * The session's model choice: ACP's select option of category "model" (both adapters use id "model"). Groups are flattened.
 * With category "thought_level": the reasoning effort of the session's model (claude-agent-acp's "effort", SPEC-phase2 step 18).
 */
export function modelOption(options: SessionConfigOption[] | null | undefined, category = "model"): { configId: string; current: string; models: Model[] } | undefined {
  const option = options?.find((o) => o.category === category && o.type === "select");
  if (!option || option.type !== "select") return undefined;
  const values = option.options.flatMap((o) => ("group" in o ? o.options : [o]));
  return { configId: option.id, current: option.currentValue, models: values.map((v) => ({ id: v.value, name: v.name })) };
}

export function toCommands(commands: AvailableCommand[]): SlashCommand[] {
  return commands.map((c) => ({
    name: c.name,
    description: c.description,
    ...(c.input?.hint ? { hint: c.input.hint } : {}),
  }));
}

/** requestId is likha's own id for the request; the answer goes back by optionId. */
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
export function toFormRequest(params: { message: string; toolCallId?: string | null; requestedSchema?: { properties?: Record<string, unknown> } }, requestId: string): ApprovalRequest {
  type Opt = { const: string; title?: string; description?: string };
  type Prop = { type?: string; title?: string; description?: string; oneOf?: Opt[]; enum?: string[]; items?: { anyOf?: Opt[]; enum?: string[] } };
  const options = (opts?: Opt[], values?: string[]) =>
    opts?.map((o) => ({ value: o.const, label: o.title ?? o.const, ...(o.description ? { description: o.description } : {}) })) ??
    values?.map((v) => ({ value: v, label: v })) ?? [];
  const form = Object.entries((params.requestedSchema?.properties ?? {}) as Record<string, Prop>).flatMap(([key, p]): FormField[] => {
    const head = { key, ...(p.title ? { title: p.title } : {}), ...(p.description ? { description: p.description } : {}) };
    if (p.type === "array") return [{ ...head, kind: "multi", options: options(p.items?.anyOf, p.items?.enum) }];
    if (p.type !== "string") return []; // shortcut: number and boolean fields are not shown; add them when an agent asks one
    const opts = options(p.oneOf, p.enum);
    return [{ ...head, kind: opts.length ? "single" : "text", options: opts }];
  });
  return {
    id: requestId,
    toolCallId: params.toolCallId ?? "",
    title: params.message,
    options: [{ id: "accept", label: "Send", kind: "allow" }, { id: "decline", label: "Skip", kind: "reject" }],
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

/** Each adapter's session mode id for a likha permission mode. */
export type ModeIds = Record<PermissionMode, string>;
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

/** The adapter's session mode for a likha permission mode; plan mode wins over the permission mode. */
export function sessionMode(permission: PermissionMode, plan: boolean, modes: ModeIds = claudeModes): string {
  return plan ? "plan" : modes[permission];
}

/** The reverse of sessionMode, for a mode the agent changed by itself (current_mode_update). An unknown mode gives no event. */
export function modeEvent(modeId: string, modes: ModeIds = claudeModes): AgentEvent | undefined {
  if (modeId === "plan") return { type: "mode", plan: true };
  const permission = (Object.keys(modes) as PermissionMode[]).find((p) => modes[p] === modeId);
  return permission && { type: "mode", permission, plan: false };
}

export const claudeSignIn = "Press F4 to sign in (or run `claude`, then /login)";
export const codexSignIn = "Press F4 to sign in (or run `codex login`)";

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
