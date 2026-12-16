// The agents likha plans to run, and how each one connects (docs/PLAN.md). Shown in Settings ›
// Providers as a preview; Phase 2 and 4 turn entries into real agents (agents/acp.ts, registry).
import type { AgentId } from "./types";

export type CatalogEntry = {
  id: AgentId;
  label: string;
  how: string; // how likha starts and talks to it
  phase: number; // the phase in which it works (1 = now)
};

export const agentCatalog: CatalogEntry[] = [
  { id: "mock", label: "Mock", how: "The scripted agent of Phase 1. Every new thread uses it now.", phase: 1 },
  {
    id: "claude",
    label: "Claude Code",
    how: "Through ACP with @agentclientprotocol/claude-agent-acp, on your signed-in claude CLI.",
    phase: 2,
  },
  { id: "codex", label: "Codex", how: "Through ACP with @agentclientprotocol/codex-acp, which runs codex app-server.", phase: 4 },
  { id: "opencode", label: "OpenCode", how: "Through ACP with `opencode acp`, which runs a private opencode server.", phase: 4 },
];
