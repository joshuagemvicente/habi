// Data-driven provider registry (docs/PLAN.md): adding a new harness is one folder under
// src/agents/providers/<id>/ and one entry in `providerRegistry`.
import { findInstallSpec, type InstallSpec } from "./install";
import type { AgentInstance } from "./instance";
import type { TaskHost } from "./mcp/habi-server";
import { antigravityProvider } from "./providers/antigravity";
import { claudeProvider } from "./providers/claude";
import { codexProvider } from "./providers/codex";
import { geminiProvider } from "./providers/gemini";
import { opencodeProvider } from "./providers/opencode";
import { piProvider } from "./providers/pi";
import type { Agent, AgentId, ProviderDefinition } from "./types";

export type CatalogEntry = {
  id: AgentId;
  label: string;
  how: string; // how habi starts and talks to it
  phase: number; // the phase in which it works (1 = now)
  install?: InstallSpec;
};

/** Registered real providers, in the order shown in New Thread and Settings › Providers. */
export const providerRegistry: readonly ProviderDefinition[] = [
  claudeProvider,
  codexProvider,
  antigravityProvider,
  piProvider,
  geminiProvider,
  opencodeProvider,
];

export const findProvider = (id: string): ProviderDefinition | undefined =>
  providerRegistry.find((p) => p.id === id);

/** The name to show for an agent id: "Antigravity", never "antigravity" or "agy". An added account keeps its id. */
export const agentLabel = (id: string): string => findProvider(id)?.label ?? id;

/** Providers that support adding extra accounts / instances in F2 › Providers. */
export const instanceProviders = (): readonly ProviderDefinition[] =>
  providerRegistry.filter((p) => p.supportsInstances);

/** Resolves the install spec for a built-in provider, catalog entry, or user-configured instance. */
export function installSpecFor(
  id: string,
  instanceAgent?: string,
): InstallSpec | undefined {
  const provider =
    findProvider(id) ??
    (instanceAgent ? findProvider(instanceAgent) : undefined);
  return (
    provider?.install ??
    findInstallSpec(id) ??
    (instanceAgent ? findInstallSpec(instanceAgent) : undefined)
  );
}

/** Creates an Agent for a configured provider instance via the registry. */
export function createAgentForInstance(
  instance: AgentInstance,
  tasks?: TaskHost,
): Agent {
  const provider = findProvider(instance.agent);
  if (!provider)
    throw new Error(
      `Unknown provider "${instance.agent}" for instance "${instance.id}".`,
    );
  return provider.create({ tasks, instance });
}

/** Full catalog shown in Settings › Providers (the registered providers). */
export const agentCatalog: CatalogEntry[] = [
  ...providerRegistry.map(({ id, label, how, phase, install }) => ({
    id,
    label,
    how,
    phase,
    install,
  })),
];
