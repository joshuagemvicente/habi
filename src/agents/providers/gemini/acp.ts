// Gemini CLI (`gemini --acp`) provider over ACP + token-authenticated local HTTP MCP (SPEC-phase3 step 16, decision D7).
// Uses session/load fallback (step 12b) and legacy models / session/set_model fallback (step 12a).
import { cliOnlyAuth } from "../../auth";
import type { TaskHost } from "../../mcp/habi-server";
import { createAcpAgent } from "../../transports/acp/client";
import { geminiModes, geminiSignIn } from "../../transports/acp/map";
import type { Agent } from "../../types";

export function createGeminiAgent(
  tasks?: TaskHost,
  options?: { command?: string[]; env?: Record<string, string> },
): Agent {
  const binary = options?.command ? undefined : Bun.which("gemini");
  const command = options?.command ?? [binary ?? "gemini", "--acp"];
  const agent = createAcpAgent({
    id: "gemini",
    label: "Gemini CLI",
    command,
    env: options?.env,
    permissions: ["supervised", "auto-edits", "full"],
    planMode: true,
    modes: geminiModes,
    httpMcp: tasks ? { host: tasks } : undefined,
    signIn: geminiSignIn,
  });
  const cliCommand = options?.command
    ? [options.command[0]!]
    : [binary ?? "gemini"];
  return Object.assign(agent, {
    auth: cliOnlyAuth({
      cli: { command: cliCommand, env: options?.env },
      signInHint: geminiSignIn,
    }),
  });
}
