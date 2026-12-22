// OpenCode v2 (`opencode acp`) provider over ACP + token-authenticated local HTTP MCP.
import { cliOnlyAuth } from "../../auth";
import type { TaskHost } from "../../mcp/habi-server";
import { createAcpAgent } from "../../transports/acp/client";
import { opencodeModes, opencodeSignIn } from "../../transports/acp/map";
import type { Agent } from "../../types";

type Rule = {
  action: string;
  resource: string;
  effect: "allow" | "ask" | "deny";
};
const rule = (
  action: string,
  effect: Rule["effect"],
  resource = "*",
): Rule => ({ action, resource, effect });

/**
 * OpenCode's session modes are its agents, and its own "build" allows edits and commands without asking. So habi's
 * asking modes are agents of their own, whose rules OpenCode enforces: the last matching rule wins, agent rules come last.
 */
const guarded = (...rules: Rule[]) => ({
  mode: "primary",
  permissions: [
    rule("shell", "ask"),
    rule("web*", "ask"),
    rule("*_*", "ask"), // MCP tools (<server>_<tool>), external_directory, generate_image
    ...rules,
    // Ways around these rules: a subagent, another session and an automation run with the rules of their own agent,
    // and Code Mode ("execute") can fetch. Without Code Mode, MCP tools are listed directly.
    rule("subagent", "deny"),
    rule("opencode_session_*", "deny"),
    rule("opencode_worktree_*", "deny"), // creates without asking; OpenCode counts worktree_remove as an "edit", so the edit rule decides it
    rule("automation_*", "deny"),
    rule("execute", "deny"),
  ],
});
export const opencodeAgents = {
  [opencodeModes.supervised!]: {
    description: "Asks before commands and file changes.",
    ...guarded(rule("edit", "ask")),
  },
  [opencodeModes["auto-edits"]!]: {
    description: "Edits files, asks before other actions.",
    ...guarded(),
  },
  plan: guarded(rule("edit", "deny")),
  // A subagent reports back after the turn, in a run of its own that no habi turn shows; delegate_task does this job.
  [opencodeModes.full!]: { permissions: [rule("subagent", "deny")] },
};

/** habi's agents on top of the user's own OPENCODE_CONFIG_CONTENT, which this variable would replace. */
export function opencodeConfig(own = process.env.OPENCODE_CONFIG_CONTENT) {
  let config: { agents?: object } = {};
  try {
    if (own) config = Bun.JSONC.parse(own) as typeof config;
  } catch {} // OpenCode could not read it either
  const theirs = (config.agents ?? {}) as Record<
    string,
    { permissions?: unknown } | undefined
  >;
  return JSON.stringify({
    ...config,
    agents: {
      ...config.agents,
      ...Object.fromEntries(
        Object.entries(opencodeAgents).map(([name, agent]) => {
          const entry =
            theirs[name] && typeof theirs[name] === "object"
              ? theirs[name]
              : undefined;
          const ownRules = Array.isArray(entry?.permissions)
            ? entry.permissions
            : [];
          return [
            name,
            {
              ...entry,
              ...agent,
              permissions: [...ownRules, ...agent.permissions],
            },
          ];
        }),
      ),
    },
  });
}

export function createOpencodeAgent(
  tasks?: TaskHost,
  options?: { command?: string[]; env?: Record<string, string> },
): Agent {
  const binary = options?.command ? undefined : Bun.which("opencode");
  const command = options?.command ?? [binary ?? "opencode", "acp"];
  const agent = createAcpAgent({
    id: "opencode",
    label: "OpenCode",
    command,
    env: { ...options?.env, OPENCODE_CONFIG_CONTENT: opencodeConfig() },
    permissions: ["supervised", "auto-edits", "full"],
    planMode: true,
    modes: opencodeModes,
    httpMcp: tasks ? { host: tasks } : undefined,
    signIn: opencodeSignIn,
  });
  const cliCommand = options?.command
    ? [options.command[0]!]
    : [binary ?? "opencode"];
  return Object.assign(agent, {
    auth: cliOnlyAuth({
      cli: { command: cliCommand, env: options?.env },
      signInHint: opencodeSignIn,
    }),
  });
}
