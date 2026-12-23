import { expect, test } from "bun:test";
import { $ } from "bun";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  changeRows,
  workingDiff,
  type GitView,
} from "../../src/workspace/gitdiff";
import { put, sh } from "../fixtures/repo";

const review = async (dir: string, view?: GitView, compare?: string) => {
  const found = await workingDiff(dir, view, compare);
  if (found === "not-repo") throw new Error("not a repo");
  return found;
};
const filesOf = async (dir: string, view?: GitView, compare?: string) =>
  (await review(dir, view, compare)).files;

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
  const diff = await filesOf(dir);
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
  expect(await filesOf(dir)).toMatchObject([{ path: "a.txt", stat: "+1 −0" }]);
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

test("each view shows its own part, and what has no text says why", async () => {
  const dir = folder({ "a.txt": lines(3), "old name.txt": lines(30) });
  sh(dir, "init", "-q", "-b", "main");
  await git(dir);
  put(dir, "a.txt", lines(3, 1));
  sh(dir, "add", "a.txt");
  put(dir, "a.txt", lines(3, 2));
  sh(dir, "mv", "old name.txt", "new name.txt");
  put(dir, "bytes.bin", "a\0b");
  put(dir, "big.txt", "x".repeat(600 * 1024));
  // A diff program from the config is not run.
  sh(dir, "config", "diff.external", "false");
  const names = async (view: GitView) =>
    (await filesOf(dir, view)).map((f) => f.path);
  expect(await names("staged")).toEqual(["a.txt", "new name.txt"]);
  expect(await names("unstaged")).toEqual(["a.txt"]);
  expect(await names("untracked")).toEqual(["big.txt", "bytes.bin"]);
  expect(await names("all")).toHaveLength(4);
  const all = await filesOf(dir);
  expect(all.find((f) => f.path === "new name.txt")!.note).toBe(
    "Renamed from old name.txt, with no change inside.",
  );
  expect(all.find((f) => f.path === "big.txt")!.note).toContain("Too large");
  expect(all.find((f) => f.path === "bytes.bin")!.stat).toBe("binary");
});

test("committed: from the common commit, both named; without one, or without a base, the reason", async () => {
  const dir = folder({ "a.txt": "one\n" });
  sh(dir, "init", "-q", "-b", "main");
  await git(dir);
  sh(dir, "checkout", "-qb", "side");
  put(dir, "b.txt", "mine\n");
  await git(dir);
  sh(dir, "checkout", "-q", "main");
  put(dir, "c.txt", "theirs\n");
  await git(dir);
  sh(dir, "checkout", "-q", "side");
  put(dir, "a.txt", "not committed\n");
  const found = await review(dir, "committed", "refs/heads/main");
  expect(found.files.map((f) => f.path)).toEqual(["b.txt"]);
  const id = (rev: string) => sh(dir, "rev-parse", rev).slice(0, 7);
  expect(found.note).toBe(
    `main ${id("main")} → HEAD ${id("side")}, since ${id("main~1")}`,
  );
  sh(dir, "checkout", "-qf", "--orphan", "alone");
  await git(dir);
  await expect(review(dir, "committed", "refs/heads/main")).rejects.toThrow(
    "No common commit with main",
  );
  await expect(review(dir, "committed")).rejects.toThrow("Press b");
  await expect(review(dir, "committed", "refs/heads/gone")).rejects.toThrow(
    "gone is not a branch",
  );
});

test("a SHA-256 repository with no commit has its own empty tree", async () => {
  const dir = folder({ "a.txt": "x\n" });
  sh(dir, "init", "-q", "--object-format=sha256");
  sh(dir, "add", "a.txt");
  expect(await filesOf(dir, "staged")).toMatchObject([
    { path: "a.txt", stat: "+1 −0" },
  ]);
});
