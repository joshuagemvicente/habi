// A provider instance (docs/SPEC-providers.md, section 4): a second account for any provider that supports
// instances, with its own config folder, binary and environment. Built-in agents are instances with no overrides.
import { homedir } from "node:os";
import { join } from "node:path";
import { findInstalledBinary, findInstallSpec, which } from "./install";

export type AgentInstance = {
  id: string; // e.g. claude_personal: the thread's agentId, and the keychain name <id>-api-key
  agent: string; // provider id from providerRegistry (e.g. "claude", "codex", ...)
  name: string; // the label in habi
  configDir?: string; // empty: the agent's default folder
  binary?: string; // empty: the provider's binary on PATH
  env?: Record<string, string>; // e.g. ANTHROPIC_BASE_URL; never a secret habi keeps
};

/** Default config-dir env vars by provider id when a caller does not pass `configDirEnv` explicitly. */
const DEFAULT_DIR_VAR: Record<string, string> = {
  claude: "CLAUDE_CONFIG_DIR",
  codex: "CODEX_HOME",
};

export const expandHome = (path: string) =>
  path === "~"
    ? homedir()
    : path.startsWith("~/")
      ? join(homedir(), path.slice(2))
      : path;

/** The binary to run and the environment for both the agent and its sign-in CLI. */
export function instanceSetup(
  binaryName: string,
  instance?: AgentInstance,
  configDirEnv?: string,
) {
  const binary = instance?.binary
    ? (which(expandHome(instance.binary)) ?? expandHome(instance.binary))
    : (findInstalledBinary(binaryName, findInstallSpec(binaryName)?.pathHints)
        .path ?? null);
  const dirVar = configDirEnv ?? DEFAULT_DIR_VAR[binaryName];
  const env: Record<string, string> = {
    ...(instance?.configDir && dirVar
      ? { [dirVar]: expandHome(instance.configDir) }
      : {}),
    ...instance?.env,
  };
  return { binary, env };
}
