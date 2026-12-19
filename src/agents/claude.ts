// Claude Code through the pinned claude-agent-acp adapter (docs/SPEC-phase2.md, section 5; checked by probe runs 1 and 2).
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createAcpAgent } from "./acp-agent";
import { claudeAuth } from "./auth";
import { claudeKey, type SecretStore } from "./claude-key";
import { instanceSetup, type AgentInstance } from "./instance";
import type { ToolServer } from "./likha-mcp";
import type { Agent } from "./types";

/** servers: likha's MCP server (SPEC-v2 step 5); only Claude Code leads in V2, so only it gets the tools.
 * instance: a second account (SPEC-providers step 7); none is the built-in "claude". */
export function createClaudeAgent(servers: ToolServer[] = [], secrets?: SecretStore, instance?: AgentInstance): Agent {
  const adapter = join(dirname(createRequire(import.meta.url).resolve("@agentclientprotocol/claude-agent-acp/package.json")), "dist/index.js");
  // The user's own signed-in claude; without it the adapter uses its bundled one.
  const { binary: claude, env } = instanceSetup("claude", instance);
  const key = claudeKey(secrets, instance?.id);
  const agent = createAcpAgent({
    id: instance?.id ?? "claude",
    label: instance?.name ?? "Claude Code",
    command: [process.execPath, adapter], // the probe showed the adapter runs under bun
    env: { CLAUDE_AGENT_ACP_PROTOCOL: "v1", ...(claude ? { CLAUDE_CODE_EXECUTABLE: claude } : {}), ...env },
    permissions: ["supervised", "auto-edits", "auto", "full"],
    planMode: true,
    servers,
    startEnv: key.env, // an API key saved in the provider dialog (SPEC-providers step 3)
  });
  // Object.assign, not a spread: the agent's getters (commands, models) must stay live.
  return Object.assign(agent, { auth: claudeAuth({ command: [claude ?? "claude"], env }), apiKey: { save: key.set, remove: key.delete, saved: key.saved } });
}
