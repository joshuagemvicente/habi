import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { shownName, skillNames } from "./skills";

test("skillNames: the project's and the user's SKILL.md folders, and the built-in skills; shownName adds skill: or plugin:", () => {
  const root = mkdtempSync(join(tmpdir(), "likha-skills-"));
  const skill = (...parts: string[]) => (mkdirSync(join(root, ...parts), { recursive: true }), writeFileSync(join(root, ...parts, "SKILL.md"), "---\n---\n"));
  skill("project/.claude/skills/deploy");
  skill("home/.agents/skills/notes");
  mkdirSync(join(root, "home/.claude/commands"), { recursive: true }), writeFileSync(join(root, "home/.claude/commands/wrap.md"), ""); // a command, not a skill
  const names = skillNames(join(root, "project"), join(root, "home"));
  expect(["deploy", "notes", "simplify", "wrap", "compact", "claude-mem:make-plan", "mcp:github:review"].map((n) => shownName(names, n))).toEqual([
    "skill:deploy", "skill:notes", "skill:simplify", "wrap", "compact", "plugin:claude-mem:make-plan", "mcp:github:review",
  ]);
});
