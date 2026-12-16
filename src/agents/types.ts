// Coding agents ("harnesses") that likha runs: Codex, Claude Code, Antigravity, opencode, …
// Phase 1 uses a fake agent; real ones are added here in Phase 2 (see docs/PLAN.md).
// TODO: [phase 1, step 2] AgentEvent and the Agent interface (spec section 8).

export type AgentId = "mock" | "gemini" | "agy" | "claude" | "codex" | "opencode" | "omp" | "pi";

export type Model = {
  name: string;
  contextWindow: string;
  tokens: string;
};

export type Provider = {
  id: AgentId;
  models: Model[];
};

export type ToolCall = {
  id: string;
  title: string; // the target: a path, a command, a search pattern or a URL
  kind: "read" | "edit" | "search" | "execute" | "fetch" | "other"; // ACP's tool kinds; delete, move, think and switch_mode show as "other"
  status: "pending" | "running" | "done" | "failed" | "rejected";
  summary?: string; // short result for the row, e.g. "84 lines", "6 matches", "exit 0 · 0:02"
  output?: string; // full text output (execute, fetch, failures); the UI folds it, keeping the tail
  diff?: string; // unified diff text, for kind "edit"
};

/** An image the agent shows. source is a file path or the image bytes (OpenTUI's ImageSource subset). */
export type AgentImage = { name: string; source: string | Uint8Array; width?: number; height?: number };

/** How much the agent may do without asking. Passed to the agent session in Phase 2; UI only for now. */
// TODO: [phase 2] map each mode to the agent's own setting. WARN: which modes each agent supports is unverified ("auto" is provider-dependent).
export type PermissionMode = "supervised" | "auto-edits" | "auto" | "full";
export const permissionModes: { id: PermissionMode; label: string; short: string; description: string }[] = [
  { id: "supervised", label: "Supervised", short: "supervised", description: "Ask before commands and file changes." },
  { id: "auto-edits", label: "Auto-accept edits", short: "auto-edits", description: "Auto-approve edits, ask before other actions." },
  { id: "auto", label: "Auto", short: "auto", description: "Supported providers approve routine actions; others still ask." },
  { id: "full", label: "Full access", short: "full", description: "Allow commands and edits without prompts." },
];

export type ApprovalOption = { id: string; label: string; kind: "allow" | "reject" };
export type ApprovalRequest = { id: string; toolCallId: string; title: string; options: ApprovalOption[] };
