// Codex through the pinned codex-acp adapter (docs/SPEC-v2.md, step 2).
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { codexAuth } from "../../auth";
import { instanceSetup, type AgentInstance } from "../../instance";
import { createAcpAgent } from "../../transports/acp/client";
import { codexModes, codexSignIn } from "../../transports/acp/map";
import type { TaskHost } from "../../mcp/habi-server";
import type { Agent } from "../../types";

/** instance: a second account (SPEC-providers step 7); none is the built-in "codex". */
export function createCodexAgent(
  instance?: AgentInstance,
  tasks?: TaskHost,
): Agent {
  const adapter = join(
    dirname(
      createRequire(import.meta.url).resolve(
        "@agentclientprotocol/codex-acp/package.json",
      ),
    ),
    "dist/index.js",
  );
  // The user's own signed-in codex; resolved dynamically on start too so an in-app install works immediately.
  const resolveSetup = () => instanceSetup("codex", instance, "CODEX_HOME");
  const { binary: codex, env } = resolveSetup();
  const agent = createAcpAgent({
    id: instance?.id ?? "codex",
    label: instance?.name ?? "Codex",
    // WARN: under bun is unverified for codex-acp; scripts/probe-claude.ts --codex checks it (--node to compare).
    command: [process.execPath, adapter],
    env: { ...(codex ? { CODEX_PATH: codex } : {}), ...env },
    permissions: ["supervised", "auto-edits", "auto", "full"],
    planMode: false,
    modes: codexModes,
    signIn: codexSignIn,
    httpMcp: tasks ? { host: tasks } : undefined, // codex-acp takes HTTP MCP servers, not MCP over ACP
    startEnv: async (): Promise<Record<string, string>> => {
      const latest = resolveSetup().binary;
      return latest ? { CODEX_PATH: latest } : {};
    },
  });
  return Object.assign(agent, {
    auth: codexAuth({ command: [codex ?? "codex"], env }),
  }); // not a spread: the getters stay live
}
