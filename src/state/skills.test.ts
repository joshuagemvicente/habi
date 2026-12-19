import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isSkill, skillNames } from "./skills";

test("skillNames: the project's, the user's and any plugin's SKILL.md folders; isSkill matches plugin:name", () => {
  const root = mkdtempSync(join(tmpdir(), "likha-skills-"));
  const skill = (...parts: string[]) => (mkdirSync(join(root, ...parts), { recursive: true }), writeFileSync(join(root, ...parts, "SKILL.md"), "---\n---\n"));
  skill("project/.claude/skills/deploy");
  skill("home/.agents/skills/notes");
  skill("home/.claude/plugins/cache/market/tools/1.0.0/skills/lint");
  skill("home/.claude/plugins/synced/abc~g3/skills/cloud");
  mkdirSync(join(root, "home/.claude/commands"), { recursive: true }), writeFileSync(join(root, "home/.claude/commands/wrap.md"), ""); // a command, not a skill
  const names = skillNames(join(root, "project"), join(root, "home"));
  expect(["deploy", "notes", "tools:lint", "cloudflare:cloud"].map((n) => isSkill(names, n))).toEqual([true, true, true, true]);
  expect(["wrap", "lint", "tools:deploy-x"].map((n) => isSkill(names, n))).toEqual([false, false, false]);
});
