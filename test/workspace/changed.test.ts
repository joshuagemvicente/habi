import { afterAll, expect, test } from "bun:test";
import { mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { changedFiles } from "../../src/workspace/changed";
import { makeRepo, put, sh, tempDir } from "../fixtures/repo";

const root = tempDir();
afterAll(() => rmSync(root, { recursive: true, force: true }));
const repoAt = (name: string) => makeRepo(join(root, name));
/** "c" committed, "u" not committed. */
const names = async (repo: string, base?: string) =>
  (await changedFiles(repo, base)).map(
    (f) => `${f.committed ? "c" : ""}${f.uncommitted ? "u" : ""} ${f.path}`,
  );

test("staged, unstaged, untracked, renamed and deleted files; ignored ones are left out", async () => {
  const repo = repoAt("dirty");
  expect(await names(repo)).toEqual([]);
  for (const name of ["gone.txt", "old.txt"]) put(repo, name, `${name}\n`);
  sh(repo, "add", "-A");
  sh(repo, "commit", "-qm", "more");
  put(repo, "a.txt", "changed\n");
  put(repo, "staged.txt", "x\n");
  sh(repo, "add", "staged.txt");
  put(repo, "new dir/with  space\nand line.txt", "x\n");
  put(repo, "build/out.js", "x\n");
  sh(repo, "mv", "old.txt", "renamed.txt");
  sh(repo, "rm", "-q", "gone.txt");
  expect(await names(repo)).toEqual([
    "u a.txt",
    "u gone.txt",
    "u new dir/with  space\nand line.txt",
    "u old.txt",
    "u renamed.txt",
    "u staged.txt",
  ]);
});

test("with a base: what the branch committed, and not what the base got since", async () => {
  const repo = repoAt("branch");
  sh(repo, "switch", "-qc", "work");
  put(repo, "a.txt", "mine\n");
  put(repo, "mine.txt", "x\n");
  sh(repo, "add", "-A");
  sh(repo, "commit", "-qm", "work");
  put(repo, "a.txt", "mine again\n");
  sh(repo, "stash", "-q");
  sh(repo, "switch", "-q", "main");
  put(repo, "theirs.txt", "x\n");
  sh(repo, "add", "-A");
  sh(repo, "commit", "-qm", "theirs");
  sh(repo, "switch", "-q", "work");
  sh(repo, "stash", "pop", "-q");
  expect(await names(repo, "refs/heads/main")).toEqual([
    "cu a.txt",
    "c mine.txt",
  ]);
  await expect(changedFiles(repo, "refs/heads/none")).rejects.toThrow();
});

test("a conflict is listed once", async () => {
  const repo = repoAt("conflict");
  sh(repo, "switch", "-qc", "work");
  put(repo, "a.txt", "mine\n");
  sh(repo, "commit", "-qam", "mine");
  sh(repo, "switch", "-q", "main");
  put(repo, "a.txt", "theirs\n");
  sh(repo, "commit", "-qam", "theirs");
  expect(() => sh(repo, "merge", "-q", "work")).toThrow();
  expect(await names(repo)).toEqual(["u a.txt"]);
});

test("no commit yet, a link to the checkout, and folders that are no checkout's root", async () => {
  const fresh = join(root, "fresh");
  mkdirSync(fresh);
  await expect(changedFiles(fresh)).rejects.toThrow();
  sh(fresh, "init", "-q");
  put(fresh, "first.txt", "x\n");
  expect(await names(fresh, "refs/heads/main")).toEqual(["u first.txt"]);
  symlinkSync(fresh, join(root, "link"));
  expect(await names(join(root, "link"))).toEqual(["u first.txt"]);
  await expect(
    changedFiles(join(repoAt("sub"), "packages/api")),
  ).rejects.toThrow("not the root");
});
