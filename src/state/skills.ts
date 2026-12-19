// How the / popup names a command: /skill:name, /plugin:<plugin>:name, or /name. claude-agent-acp marks skills
// only for JetBrains AIR, so likha finds them itself, as the adapter's resolveSkillPath does
// (tool-calls/reporters/interaction.js): a <name>/SKILL.md in the project's or the user's skill folders.
import { homedir } from "node:os";

/**
 * Skills that ship inside Claude Code, so no SKILL.md is on disk.
 * shortcut: a fixed list; when a Claude Code release adds a built-in skill, add it here.
 */
export const BUILT_IN_SKILLS = ["claude-api", "claude-approvals", "claude-in-chrome", "computer-use", "dataviz", "eval-builder", "fewer-permission-prompts",
  "init", "keybindings-help", "loop", "plugin-authoring", "run", "schedule", "security-review", "simplify", "update-config", "workflow-authoring"];

const cache = new Map<string, Set<string>>();

/** The project's and the user's own skill names, and the built-in ones. Cached per folder. */
export function skillNames(cwd: string, home = homedir()): Set<string> {
  const known = cache.get(`${cwd}\0${home}`);
  if (known) return known;
  const names = new Set(BUILT_IN_SKILLS);
  for (const base of [cwd, home])
    for (const dir of [".claude/skills", ".agents/skills"])
      try {
        for (const file of new Bun.Glob("*/SKILL.md").scanSync({ cwd: `${base}/${dir}`, onlyFiles: true })) names.add(file.split("/")[0]!);
      } catch {} // the folder is not there
  cache.set(`${cwd}\0${home}`, names);
  return names;
}

/** The popup's name: a plugin's command (Claude Code names it plugin:name; mcp: is an MCP server's) gets plugin:, a skill skill:. */
export const shownName = (skills: Set<string> | undefined, command: string) =>
  command.includes(":") && !command.startsWith("mcp:") ? `plugin:${command}` : skills?.has(command) ? `skill:${command}` : command;
