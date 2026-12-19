// A provider instance (docs/SPEC-providers.md, section 4): a second Claude or Codex account, with its own
// config folder, binary and environment. The built-in agents are the instances with no settings.
import { homedir } from "node:os";
import { join } from "node:path";

export type AgentInstance = {
  id: string; // claude_personal: the thread's agentId, and the keychain name <id>-api-key
  agent: "claude" | "codex";
  name: string; // the label in likha
  configDir?: string; // empty: the agent's default folder
  binary?: string; // empty: the claude or codex on PATH
  env?: Record<string, string>; // e.g. ANTHROPIC_BASE_URL; never a secret likha keeps
};

/** The config folder's variable: CLAUDE_CONFIG_DIR, not HOME, so keychain paths stay intact (T3 Code's docs). */
const DIR_VAR = { claude: "CLAUDE_CONFIG_DIR", codex: "CODEX_HOME" } as const;

export const expandHome = (path: string) => (path === "~" ? homedir() : path.startsWith("~/") ? join(homedir(), path.slice(2)) : path);

/** The binary to run and the environment for both the agent and its sign-in CLI. */
export function instanceSetup(agent: "claude" | "codex", instance?: AgentInstance) {
  const binary = instance?.binary ? (Bun.which(expandHome(instance.binary)) ?? expandHome(instance.binary)) : Bun.which(agent);
  const env: Record<string, string> = {
    ...(instance?.configDir ? { [DIR_VAR[agent]]: expandHome(instance.configDir) } : {}),
    ...instance?.env,
  };
  return { binary, env };
}
