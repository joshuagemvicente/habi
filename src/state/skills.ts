// Which / commands are skills: a <name>/SKILL.md in the folders Claude Code reads (as claude-agent-acp's
// resolveSkillPath, tool-calls/reporters/interaction.js). The adapter marks skills only for JetBrains AIR.
import { homedir } from "node:os";

const cache = new Map<string, Set<string>>();

/**
 * Skill names for a project: plain for the project's and the user's own, "*:name" for a plugin's. Cached per folder.
 * shortcut: a plugin's folder (cache, marketplaces, synced/<id>) does not always carry its name, so any plugin's
 * skill "name" marks every "<plugin>:name"; a plugin command named as another plugin's skill would show as a skill.
 */
/** Whether a / command is a skill. */
export const isSkill = (skills: Set<string>, command: string) =>
  skills.has(command) || (command.includes(":") && skills.has(`*:${command.slice(command.lastIndexOf(":") + 1)}`));

export function skillNames(cwd: string, home = homedir()): Set<string> {
  const known = cache.get(`${cwd}\0${home}`);
  if (known) return known;
  const names = new Set<string>();
  const scan = (base: string, pattern: string, name: (parts: string[]) => string) => {
    try {
      for (const file of new Bun.Glob(pattern).scanSync({ cwd: base, onlyFiles: true })) names.add(name(file.split("/")));
    } catch {} // the folder is not there
  };
  for (const base of [cwd, home]) for (const dir of [".claude/skills", ".agents/skills"]) scan(`${base}/${dir}`, "*/SKILL.md", (p) => p[0]!);
  for (const dir of ["cache", "marketplaces", "synced"]) scan(`${home}/.claude/plugins/${dir}`, "**/skills/*/SKILL.md", (p) => `*:${p.at(-2)}`);
  cache.set(`${cwd}\0${home}`, names);
  return names;
}
