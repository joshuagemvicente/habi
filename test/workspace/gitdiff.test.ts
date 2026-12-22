import { expect, test } from "bun:test";
import { $ } from "bun";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changeRows, workingDiff } from "../../src/workspace/gitdiff";

// SPEC-phase2 step 27: the Ctrl+G pane's data.
const folder = (files: Record<string, string>) => {
  const dir = mkdtempSync(join(tmpdir(), "habi-gitdiff-"));
  for (const [path, text] of Object.entries(files))
    (mkdirSync(join(dir, path, ".."), { recursive: true }),
      writeFileSync(join(dir, path), text));
  return dir;
};
const lines = (n: number, change?: number) =>
  Array.from({ length: n }, (_, i) =>
    i === change ? "changed" : `line ${i}`,
  ).join("\n") + "\n";
const git = (dir: string) =>
  $`git -c user.email=t@t -c user.name=t add -A && git -c user.email=t@t -c user.name=t commit -qm init`
    .cwd(dir)
    .quiet();

test("a changed file shows whole (full context), a staged one too, and a new untracked file as all added", async () => {
  const dir = folder({
    "a.txt": lines(40),
    "b.txt": "one\n",
    "gone.txt": "x\n",
  });
  await $`git init -q`.cwd(dir).quiet();
  await git(dir);
  writeFileSync(join(dir, "a.txt"), lines(40, 20)); // one line changed in the middle
  writeFileSync(join(dir, "b.txt"), "one\ntwo\n");
  await $`git add b.txt && git rm -q gone.txt`.cwd(dir).quiet(); // staged
  writeFileSync(join(dir, "new.txt"), "fresh\nfile\n"); // untracked
  const diff = await workingDiff(dir);
  if (diff === "not-repo") throw new Error("not a repo");
  expect(diff.map((f) => [f.path, f.stat])).toEqual([
    ["a.txt", "+1 −1"],
    ["b.txt", "+1 −0"],
    ["gone.txt", "+0 −1"],
    ["new.txt", "+2 −0"],
  ]);
  const a = diff[0]!;
  expect(a.diff).toContain(" line 0"); // the first line, far from the change: the whole file is there
  expect(a.diff).toContain(" line 39");
  expect(a.rows).toBe(1 + 41); // one hunk header, 39 unchanged lines, one removed, one added
  expect(changeRows(a.diff)).toEqual([21]); // the hunk header is row 0, so line 20's change starts at row 21
});

test("a repo with no commit yet diffs against the empty tree; a folder outside git says so", async () => {
  const dir = folder({ "a.txt": "x\n" });
  await $`git init -q && git add a.txt`.cwd(dir).quiet();
  expect(await workingDiff(dir)).toMatchObject([
    { path: "a.txt", stat: "+1 −0" },
  ]);
  expect(await workingDiff(folder({ "a.txt": "x\n" }))).toBe("not-repo");
});

test("changeRows: the first row of each run of changed lines", () => {
  const diff = [
    "--- a/f",
    "+++ b/f",
    "@@ -1,5 +1,5 @@",
    " a",
    "-b",
    "+B",
    " c",
    "-d",
    " e",
  ].join("\n");
  expect(changeRows(diff)).toEqual([2, 5]);
});
