// Claude Code through the pinned claude-agent-acp adapter (docs/SPEC-phase2.md, section 5; checked by probe runs 1 and 2).
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createAcpAgent } from "./acp-agent";
import { claudeAuth } from "./auth";
import { claudeKey, type SecretStore } from "./claude-key";
import type { ToolServer } from "./likha-mcp";
import type { Agent } from "./types";

/** servers: likha's MCP server (SPEC-v2 step 5); only Claude Code leads in V2, so only it gets the tools. */
export function createClaudeAgent(servers: ToolServer[] = [], secrets?: SecretStore): Agent {
  const adapter = join(dirname(createRequire(import.meta.url).resolve("@agentclientprotocol/claude-agent-acp/package.json")), "dist/index.js");
  const claude = Bun.which("claude"); // the user's own signed-in claude; without it the adapter uses its bundled one
  const key = claudeKey(secrets);
  const agent = createAcpAgent({
    id: "claude",
    label: "Claude Code",
    command: [process.execPath, adapter], // the probe showed the adapter runs under bun
    env: { CLAUDE_AGENT_ACP_PROTOCOL: "v1", ...(claude ? { CLAUDE_CODE_EXECUTABLE: claude } : {}) },
    permissions: ["supervised", "auto-edits", "auto", "full"],
    planMode: true,
    servers,
    startEnv: key.env, // an API key saved in the provider dialog (SPEC-providers step 3)
  });
  // Object.assign, not a spread: the agent's getters (commands, models) must stay live.
  return Object.assign(agent, { auth: claudeAuth({ command: [claude ?? "claude"] }), apiKey: { save: key.set, remove: key.delete, saved: key.saved } });
}
