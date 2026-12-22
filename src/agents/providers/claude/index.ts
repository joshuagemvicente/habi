// Self-describing Claude Code provider entry (ready to host native sdk.ts alongside acp.ts in Phase 7).
import { installSpecs } from "../../install";
import { habiServer } from "../../transports/acp/mcp";
import type { ProviderDefinition } from "../../types";
import { createClaudeAgent } from "./acp";

export { createClaudeAgent } from "./acp";
export { claudeKey, type SecretStore } from "./key";

export const claudeProvider: ProviderDefinition = {
  id: "claude",
  label: "Claude Code",
  how: "Through ACP with @agentclientprotocol/claude-agent-acp, on your signed-in claude CLI.",
  phase: 2,
  binary: "claude",
  configDirEnv: "CLAUDE_CONFIG_DIR",
  supportsInstances: true,
  transports: ["acp"],
  defaultTransport: "acp",
  install: installSpecs.claude,
  create: (options) =>
    createClaudeAgent(
      options?.tasks ? [habiServer(options.tasks)] : [],
      undefined,
      options?.instance,
    ),
};
