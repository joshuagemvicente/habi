// Claude Code through the pinned claude-agent-acp adapter (docs/SPEC-phase2.md, section 5; checked by probe runs 1 and 2).
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { claudeAuth } from "../../auth";
import { instanceSetup, type AgentInstance } from "../../instance";
import { createAcpAgent } from "../../transports/acp/client";
import type { ToolServer } from "../../transports/acp/mcp";
import type { Agent } from "../../types";
import { claudeKey, type SecretStore } from "./key";

/** servers: habi's MCP server (SPEC-v2 step 5); instance: a second account (SPEC-providers step 7). */
export function createClaudeAgent(
  servers: ToolServer[] = [],
  secrets?: SecretStore,
  instance?: AgentInstance,
): Agent {
  const adapter = join(
    dirname(
      createRequire(import.meta.url).resolve(
        "@agentclientprotocol/claude-agent-acp/package.json",
      ),
    ),
    "dist/index.js",
  );
  // The user's own signed-in claude; resolved dynamically on start too so an in-app install works immediately.
  const resolveSetup = () =>
    instanceSetup("claude", instance, "CLAUDE_CONFIG_DIR");
  const { binary: claude, env } = resolveSetup();
  const key = claudeKey(secrets, instance?.id);
  const agent = createAcpAgent({
    id: instance?.id ?? "claude",
    label: instance?.name ?? "Claude Code",
    command: [process.execPath, adapter], // the probe showed the adapter runs under bun
    env: {
      CLAUDE_AGENT_ACP_PROTOCOL: "v1",
      ...(claude ? { CLAUDE_CODE_EXECUTABLE: claude } : {}),
      ...env,
    },
    permissions: ["supervised", "auto-edits", "auto", "full"],
    planMode: true,
    servers,
    startEnv: async () => {
      const latest = resolveSetup().binary;
      return {
        ...(latest ? { CLAUDE_CODE_EXECUTABLE: latest } : {}),
        ...(await key.env()),
      };
    },
  });
  // Object.assign, not a spread: the agent's getters (commands, models) must stay live.
  return Object.assign(agent, {
    auth: claudeAuth({ command: [claude ?? "claude"], env }),
    apiKey: { save: key.set, remove: key.delete, saved: key.saved },
  });
}
