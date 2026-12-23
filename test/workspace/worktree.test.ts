import { afterAll, expect, test } from "bun:test";
import { mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { entryIn, locate } from "../../src/workspace/context";
import {
  changesIn,
  changesText,
  worktreeOf,
  worktreesOf,
} from "../../src/workspace/worktree";
import { makeRepo, put, sh, tempDir } from "../fixtures/repo";

const home = tempDir();
afterAll(() => rmSync(home, { recursive: true }));

test("worktrees with spaces and new lines in the path, locked and missing", async () => {
  const repo = makeRepo(join(home, "one"));
  const odd = join(home, "odd name\nline");
  const gone = join(home, "gone");
  sh(repo, "worktree", "add", "-q", "-b", "odd", odd);
  sh(repo, "worktree", "add", "-q", "--detach", gone);
  sh(repo, "worktree", "lock", "--reason", "in use", odd);
  rmSync(gone, { recursive: true });
  const list = await worktreesOf(repo);
  expect(list.find((w) => w.path === odd)).toMatchObject({
    branch: "refs/heads/odd",
    locked: "in use",
  });
  const missing = list.find((w) => w.path === gone)!;
  expect(missing.missing).toBe(true);
  expect(missing.branch).toBeUndefined();
  expect(locate(odd)).toMatchObject({ kind: "git", root: odd });
  expect(await worktreeOf(repo, odd)).toBe(odd);
  expect(await worktreeOf(repo, home)).toBeNull();
});

test("an entry folder must be in the same checkout: no link out, no nested repository", () => {
  const repo = makeRepo(join(home, "two"));
  makeRepo(join(repo, "vendor/lib"));
  symlinkSync(home, join(repo, "out"));
  expect(entryIn(repo, "packages/api")).toEqual({
    cwd: join(repo, "packages/api"),
  });
  expect(entryIn(repo, "nope")).toHaveProperty("error");
  expect(entryIn(repo, "a.txt")).toHaveProperty("error");
  expect(entryIn(repo, "out")).toHaveProperty("error");
  expect(entryIn(repo, "vendor/lib")).toHaveProperty("error");
  expect(locate(join(repo, "vendor/lib"))).toMatchObject({
    root: join(repo, "vendor/lib"),
  });
});

test("changes: each kind is counted, a rename is one, and ahead and behind come from the upstream", async () => {
  const origin = makeRepo(join(home, "three"));
  const repo = join(home, "four");
  sh(home, "clone", "-q", origin, repo);
  expect(changesText(await changesIn(repo))).toBe("clean");
  sh(repo, "commit", "-q", "--allow-empty", "-m", "mine");
  sh(repo, "mv", "a.txt", "z.txt");
  put(repo, "packages/api/b.txt", "changed\n");
  put(repo, "? odd", "x");
  mkdirSync(join(repo, "build"));
  put(repo, "build/x", "x");
  const c = await changesIn(repo, true);
  expect(c).toMatchObject({
    staged: 1,
    unstaged: 1,
    untracked: 1,
    ignored: 1,
    ahead: 1,
    behind: 0,
    upstream: "origin/main",
  });
  await expect(changesIn(join(home))).rejects.toThrow();
});
