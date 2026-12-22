import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  commandSpans,
  shownName,
  skillNames,
} from "../../src/workspace/skills";

test("skillNames: the project's and the user's SKILL.md folders, and the built-in skills; shownName adds skill: or plugin:", () => {
  const root = mkdtempSync(join(tmpdir(), "habi-skills-"));
  const skill = (...parts: string[]) => (
    mkdirSync(join(root, ...parts), { recursive: true }),
    writeFileSync(join(root, ...parts, "SKILL.md"), "---\n---\n")
  );
  skill("project/.claude/skills/deploy");
  skill("home/.agents/skills/notes");
  (mkdirSync(join(root, "home/.claude/commands"), { recursive: true }),
    writeFileSync(join(root, "home/.claude/commands/wrap.md"), "")); // a command, not a skill
  const names = skillNames(join(root, "project"), join(root, "home"));
  expect(
    [
      "deploy",
      "notes",
      "simplify",
      "wrap",
      "compact",
      "claude-mem:make-plan",
      "mcp:github:review",
    ].map((n) => shownName(names, n)),
  ).toEqual([
    "skill:deploy",
    "skill:notes",
    "skill:simplify",
    "wrap",
    "compact",
    "plugin:claude-mem:make-plan",
    "mcp:github:review",
  ]);
});

test("commandSpans: whole /words only; a skill is purple, a listed plugin command blue (SPEC-phase2 step 29)", () => {
  const skills = new Set(["deploy"]);
  const commands = ["claude-mem:make-plan", "mcp:github:review", "compact"];
  const text =
    "/deploy then /claude-mem:make-plan, see src/deploy/x /mcp:github:review /compact /nope:x a/deploy /deploy";
  const spans = commandSpans(text, skills, commands, false);
  expect(spans.map((s) => [text.slice(s.start, s.end), s.kind])).toEqual([
    ["/deploy", "skill"],
    // "/claude-mem:make-plan," has a comma, so it is not the whole word
  ]);
  const t2 = "run /claude-mem:make-plan now /deploy";
  expect(
    commandSpans(t2, skills, commands, false).map((s) => [
      t2.slice(s.start, s.end),
      s.kind,
    ]),
  ).toEqual([["/claude-mem:make-plan", "plugin"]]); // the last word has not ended yet
  expect(
    commandSpans(t2, skills, commands, true).map((s) =>
      t2.slice(s.start, s.end),
    ),
  ).toEqual(["/claude-mem:make-plan", "/deploy"]); // a sent message has ended
  const t3 = "line\n/deploy\tx";
  expect(commandSpans(t3, skills, commands, false)).toEqual([
    { start: 5, end: 12, kind: "skill" },
  ]);
});
