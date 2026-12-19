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
import type {
  AgentEvent,
  ApprovalRequest,
  Model,
  PermissionMode,
  PlanEntry,
  SlashCommand,
  ToolCall,
} from "./types";

const sameKinds = new Set<string>([
  "read",
  "edit",
  "search",
  "execute",
  "fetch",
]);

/** Merges a tool_call or tool_call_update into the call kept for its id. Updates carry only changed fields. */
export function mergeToolCall(
  prev: ToolCall | undefined,
  acp: AcpToolCall | ToolCallUpdate,
): ToolCall {
  const call: ToolCall = prev
    ? { ...prev }
    : { id: acp.toolCallId, title: "", kind: "other", status: "running" };

  if (acp.title) call.title = acp.title;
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

  if (acp.content) {
    const text = acp.content.flatMap((c) =>
      c.type === "content" && c.content.type === "text" ? [c.content.text] : [],
    );
    if (text.length) call.output = text.join("\n");
    const diff = acp.content.find((c) => c.type === "diff");
    if (diff?.type === "diff")
      call.diff = unifiedDiff(diff.path, diff.oldText ?? "", diff.newText);
  }
  
  return call;
}

// shortcut: one hunk with every old line "-" and every new line "+"; use a real diff (e.g. the `diff` package) if long edits get hard to read.
export function unifiedDiff(
  path: string,
  oldText: string,
  newText: string,
): string {
  const lines = (text: string) =>
    text === "" ? [] : text.replace(/\n$/, "").split("\n");
  const old = lines(oldText);
  const now = lines(newText);
  return [
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -1,${old.length} +1,${now.length} @@`,
    ...old.map((l) => `-${l}`),
    ...now.map((l) => `+${l}`),
  ].join("\n");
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
      if (
        block.type === "image" &&
        block.data &&
        update.sessionUpdate === "agent_message_chunk"
      ) {
        const ext = block.mimeType.split("/")[1] ?? "png";
        return {
          type: "image",
          image: {
            name: `image.${ext}`,
            source: Uint8Array.from(Buffer.from(block.data, "base64")),
          },
        };
      }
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
    default:
      return undefined;
  }
}

/** The session's model choice: ACP's select option of category "model" (both adapters use id "model"). Groups are flattened. */
export function modelOption(options: SessionConfigOption[] | null | undefined): { configId: string; current: string; models: Model[] } | undefined {
  const option = options?.find((o) => o.category === "model" && o.type === "select");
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

export const claudeSignIn = "Run `claude`, then /login";
export const codexSignIn = "Run `codex login`";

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
