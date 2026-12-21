// Data-driven provider registry (docs/PLAN.md): adding a new harness is one folder under
// src/agents/providers/<id>/ and one entry in `providerRegistry`.
import type { AgentInstance } from "./instance";
import type { TaskHost } from "./mcp/likha-server";
import { claudeProvider } from "./providers/claude";
import { codexProvider } from "./providers/codex";
import type { Agent, AgentId, ProviderDefinition } from "./types";

export type CatalogEntry = {
  id: AgentId;
  label: string;
  how: string; // how likha starts and talks to it
  phase: number; // the phase in which it works (1 = now)
};

/** Registered real providers, in the order shown in New Thread and Settings › Providers. */
export const providerRegistry: readonly ProviderDefinition[] = [claudeProvider, codexProvider];

export const findProvider = (id: string): ProviderDefinition | undefined => providerRegistry.find((p) => p.id === id);

/** Providers that support adding extra accounts / instances in F2 › Providers. */
export const instanceProviders = (): readonly ProviderDefinition[] => providerRegistry.filter((p) => p.supportsInstances);

/** Creates an Agent for a configured provider instance via the registry. */
export function createAgentForInstance(instance: AgentInstance, tasks?: TaskHost): Agent {
  const provider = findProvider(instance.agent);
  if (!provider) throw new Error(`Unknown provider "${instance.agent}" for instance "${instance.id}".`);
  return provider.create({ tasks, instance });
}

/** Full catalog shown in Settings › Providers (real providers + Mock + planned harnesses). */
export const agentCatalog: CatalogEntry[] = [
  ...providerRegistry.map(({ id, label, how, phase }) => ({ id, label, how, phase })),
  { id: "mock", label: "Mock", how: "The scripted agent of Phase 1, for trying the UI at no cost. Pick it on the new-thread screen.", phase: 1 },
  { id: "opencode", label: "OpenCode", how: "Through ACP with `opencode acp`, which runs a private opencode server.", phase: 4 },
];
