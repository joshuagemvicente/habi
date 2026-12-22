// Self-describing Codex provider entry (ready to host native app-server.ts alongside acp.ts in Phase 7).
import { installSpecs } from "../../install";
import type { ProviderDefinition } from "../../types";
import { createCodexAgent } from "./acp";

export { createCodexAgent } from "./acp";

export const codexProvider: ProviderDefinition = {
  id: "codex",
  label: "Codex",
  how: "Through ACP with @agentclientprotocol/codex-acp, on your signed-in codex CLI (codex app-server).",
  phase: 2,
  binary: "codex",
  configDirEnv: "CODEX_HOME",
  supportsInstances: true,
  transports: ["acp"],
  defaultTransport: "acp",
  install: installSpecs.codex,
  create: (options) => createCodexAgent(options?.instance, options?.tasks),
};
