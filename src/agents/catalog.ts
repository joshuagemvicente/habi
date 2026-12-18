// The agents likha plans to run, and how each one connects (docs/PLAN.md). Shown in Settings ›
// Providers; Phase 2 made Claude Code real (agents/claude.ts), Phase 4 adds the others.
import type { AgentId } from "./types";

export type CatalogEntry = {
  id: AgentId;
  label: string;
  how: string; // how likha starts and talks to it
  phase: number; // the phase in which it works (1 = now)
};

export const agentCatalog: CatalogEntry[] = [
  {
    id: "claude",
    label: "Claude Code",
    how: "Through ACP with @agentclientprotocol/claude-agent-acp, on your signed-in claude CLI.",
    phase: 2,
  },
  { id: "codex", label: "Codex", how: "Through ACP with @agentclientprotocol/codex-acp, on your signed-in codex CLI (codex app-server).", phase: 2 }, // pulled forward by SPEC-v2 step 2
  { id: "mock", label: "Mock", how: "The scripted agent of Phase 1, for trying the UI at no cost. Pick it on the new-thread screen.", phase: 1 },
  { id: "opencode", label: "OpenCode", how: "Through ACP with `opencode acp`, which runs a private opencode server.", phase: 4 },
];
