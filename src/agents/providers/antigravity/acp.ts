// Antigravity CLI (`agy acp`) provider over ACP + token-authenticated local HTTP MCP (SPEC-phase3 step 14).
import { antigravityAuth } from "../../auth";
import type { TaskHost } from "../../mcp/habi-server";
import { createAcpAgent } from "../../transports/acp/client";
import { antigravityModes, antigravitySignIn } from "../../transports/acp/map";
import type { Agent } from "../../types";

export function createAntigravityAgent(
  tasks?: TaskHost,
  options?: { command?: string[]; env?: Record<string, string> },
): Agent {
  const binary = options?.command ? undefined : Bun.which("agy");
  const command = options?.command ?? [binary ?? "agy", "acp"];
  const env = { AGY_CLI_DISABLE_AUTO_UPDATE: "1", ...options?.env };
  const agent = createAcpAgent({
    id: "antigravity",
    label: "Antigravity",
    command,
    env,
    permissions: ["supervised", "auto-edits", "auto"],
    planMode: true,
    modes: antigravityModes,
    httpMcp: tasks ? { host: tasks } : undefined,
    signIn: antigravitySignIn,
  });
  const cliCommand = options?.command
    ? [options.command[0]!]
    : [binary ?? "agy"];
  return Object.assign(agent, {
    auth: antigravityAuth({ command: cliCommand, env: options?.env }),
  });
}
