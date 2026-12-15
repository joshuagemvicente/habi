// Coding agents ("harnesses") that likha runs: Codex, Claude Code, Antigravity, opencode, …
// Phase 1 uses a fake agent; real ones are added here in Phase 2 (see docs/PLAN.md).

export type AgentId = "mock" | "agy" | "claude" | "codex" | "opencode";

export type Model = {
  name: string;
  contextWindow: string;
  tokens: string;
};

export type Provider = {
  id: AgentId;
  models: Model[];
};
