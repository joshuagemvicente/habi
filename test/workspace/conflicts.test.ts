import { afterEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { catchUpGit } from "../../src/workspace/conflicts";
import { makeRepo, put, sh, tempDir } from "../fixtures/repo";

const PATH = process.env.PATH;
const roots: string[] = [];
afterEach(() => {
  process.env.PATH = PATH;
  roots.splice(0).forEach((r) => rmSync(r, { recursive: true, force: true }));
});
const MAIN = "refs/heads/main";
const commit = (dir: string, path: string, text: string) => {
  put(dir, path, text);
  sh(dir, "add", "-A");
  sh(dir, "commit", "-qm", path);
};
/** main and side both have commits of their own since they separated; side is checked out. */
function setup() {
  const dir = tempDir();
  roots.push(dir);
  const repo = makeRepo(join(dir, "repo"));
  sh(repo, "checkout", "-qb", "side");
  commit(repo, "mine.txt", "mine\n");
  sh(repo, "checkout", "-q", "main");
  commit(repo, "theirs.txt", "theirs\n");
  commit(repo, "a.txt", "main's\n");
  sh(repo, "checkout", "-q", "side");
  return { dir, repo };
}
/** Everything a check must leave alone. */
const stateOf = (repo: string) =>
  [
    sh(repo, "status", "--porcelain"),
    sh(repo, "for-each-ref"),
    sh(repo, "rev-parse", "HEAD"),
    sh(repo, "ls-files", "--stage"),
    readFileSync(join(repo, "a.txt"), "utf8"),
  ].join("\n--\n");

test("ahead, behind, the files, and no conflict; what is not committed is not in the check", async () => {
  const { repo } = setup();
  put(repo, "a.txt", "not committed\n"); // main changed it too
  put(repo, "new.txt", "x\n");
  const before = stateOf(repo);
  const found = await catchUpGit(repo, MAIN);
  expect(found).toMatchObject({
    ...{ branch: "side", base: "main", conflicts: "none" },
    apart: { ahead: 1, behind: 2 },
  });
  expect(found.files!.map((f) => [f.path, f.committed, f.uncommitted])).toEqual(
    [
      ["a.txt", false, true],
      ["mine.txt", true, false],
      ["new.txt", false, true],
    ],
  );
  expect(found.files!.every((f) => f.savedAt)).toBe(true);
  expect(stateOf(repo)).toBe(before);
});

test("commits that conflict: git's names, also odd ones, and nothing in the checkout changes", async () => {
  const { repo } = setup();
  commit(repo, "a.txt", "side's\n");
  commit(repo, "odd\nname é.txt", "side's\n");
  sh(repo, "checkout", "-q", "main");
  commit(repo, "odd\nname é.txt", "main's\n");
  sh(repo, "checkout", "-q", "side");
  const before = stateOf(repo);
  const found = await catchUpGit(repo, MAIN);
  expect(found.conflicts).toEqual({ paths: ["a.txt", "odd\nname é.txt"] });
  expect(stateOf(repo)).toBe(before);
  sh(repo, "checkout", "-q", "--detach");
  expect(await catchUpGit(repo, MAIN)).toMatchObject({
    branch: expect.stringContaining("detached at "),
    conflicts: { paths: ["a.txt", "odd\nname é.txt"] },
  });
});

test("one commit as the base: no promise about conflicts until a branch is chosen", async () => {
  const { repo } = setup();
  const start = sh(repo, "rev-parse", "side~1");
  sh(repo, "branch", "-qm", "main", "trunk"); // no name that habi knows
  expect((await catchUpGit(repo, start)).apart).toEqual({
    ahead: 1,
    behind: 0,
  });
  const found = await catchUpGit(repo, undefined, start);
  expect(found.auto).toBeUndefined();
  expect(found).toMatchObject({
    base: start.slice(0, 7),
    apart: { ahead: 1, behind: 0 },
    conflicts: { unavailable: expect.stringContaining("Choose a branch") },
  });
});

test("nobody chose a base: the remote's default branch, else main, but never the branch itself", async () => {
  const { repo } = setup();
  const start = sh(repo, "rev-parse", "side~1");
  const baseOf = async (chosen?: string) => {
    const { base, auto, baseError } = await catchUpGit(repo, chosen, start);
    return [base ?? baseError, auto];
  };
  expect(await baseOf()).toEqual(["main", true]); // before the commit it was made from
  expect(await baseOf("refs/heads/side")).toEqual(["side", undefined]);
  sh(repo, "checkout", "-q", "main");
  expect(await baseOf()).toEqual([start.slice(0, 7), undefined]);
  sh(repo, "remote", "add", "origin", "https://example.invalid/x");
  sh(repo, "update-ref", "refs/remotes/origin/main", "main~1");
  expect(await baseOf()).toEqual(["origin/main", true]);
  sh(repo, "update-ref", "refs/remotes/origin/dev", "side");
  sh(
    repo,
    "symbolic-ref",
    "refs/remotes/origin/HEAD",
    "refs/remotes/origin/dev",
  );
  expect(await baseOf()).toEqual(["origin/dev", true]);
});

test("a remote's cached branch names its remote", async () => {
  const { repo } = setup();
  sh(repo, "remote", "add", "origin", "https://example.invalid/x");
  sh(repo, "update-ref", "refs/remotes/origin/main", "main");
  expect(await catchUpGit(repo, "refs/remotes/origin/main")).toMatchObject({
    ...{ base: "origin/main", remote: "origin", conflicts: "none" },
  });
});

test("no base, a base that is gone, no commit, no common commit: the reason, and still the files", async () => {
  const { dir, repo } = setup();
  sh(repo, "branch", "-qm", "main", "trunk");
  put(repo, "a.txt", "x\n");
  const paths = async (root: string, base?: string) => {
    const found = await catchUpGit(root, base);
    return [found.baseError, found.files?.map((f) => f.path)];
  };
  expect(await paths(repo)).toEqual([
    "No comparison base. Choose one in /workspace.",
    ["a.txt"],
  ]);
  const [why, files] = await paths(repo, "refs/heads/gone");
  expect(why).toContain("gone is not here");
  expect(files).toEqual(["a.txt"]);
  const fresh = join(dir, "fresh");
  mkdirSync(fresh);
  sh(fresh, "init", "-q");
  put(fresh, "new.txt", "x\n");
  expect(await paths(fresh, MAIN)).toEqual([
    "This checkout has no commit yet.",
    ["new.txt"],
  ]);
  sh(repo, "checkout", "-q", "--orphan", "alone");
  sh(repo, "commit", "-qm", "alone");
  put(repo, "a.txt", "y\n");
  const alone = await catchUpGit(repo, "refs/heads/trunk");
  expect(alone.uncommittedOnly).toBe(true);
  expect(alone.files!.map((f) => f.path)).toEqual(["a.txt"]);
  expect(alone.conflicts).toEqual({
    unavailable: expect.stringContaining("unrelated histories"),
  });
});

test("no checkout: says why", async () => {
  const dir = tempDir();
  roots.push(dir);
  expect(catchUpGit(dir)).rejects.toThrow("No Git checkout");
  expect(catchUpGit(join(dir, "gone"))).rejects.toThrow("not available");
});

test("a merge program from the config is not run", async () => {
  const { dir, repo } = setup();
  commit(repo, ".gitattributes", "a.txt merge=mine\n");
  commit(repo, "a.txt", "side's\n");
  sh(repo, "config", "merge.mine.driver", `touch ${join(dir, "ran")}`);
  const blocked = {
    unavailable: expect.stringContaining("merge settings"),
  };
  expect((await catchUpGit(repo, MAIN)).conflicts).toEqual(blocked);
  expect(existsSync(join(dir, "ran"))).toBe(false);
  sh(repo, "config", "--unset", "merge.mine.driver");
  sh(repo, "config", "merge.renormalize", "true");
  expect((await catchUpGit(repo, MAIN)).conflicts).toEqual(blocked);
  sh(repo, "config", "merge.renormalize", "false");
  expect((await catchUpGit(repo, MAIN)).conflicts).toEqual({
    paths: ["a.txt"],
  });
});

test("an old git, and one that names no file or fails", async () => {
  const { dir, repo } = setup();
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const fake = (what: string) => {
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\ncase "$1" in ${what} esac\nexec "${Bun.which("git", { PATH })}" "$@"\n`,
    );
    chmodSync(join(bin, "git"), 0o755);
  };
  process.env.PATH = `${bin}:${PATH}`;
  fake("--version) echo git version 2.37.1; exit;;");
  const old = await catchUpGit(repo, MAIN);
  expect(old.conflicts).toEqual({
    unavailable: expect.stringContaining("2.38"),
  });
  expect(old.apart).toEqual({ ahead: 1, behind: 2 });
  fake("merge-tree) printf 'tree\\0'; exit 1;;");
  expect((await catchUpGit(repo, MAIN)).conflicts).toEqual({ paths: [] });
  fake("merge-tree) echo broken >&2; exit 128;;");
  expect((await catchUpGit(repo, MAIN)).conflicts).toEqual({
    unavailable: "The conflict check failed: broken",
  });
  fake(`rev-list) "${Bun.which("git", { PATH })}" checkout -q main;;`);
  expect(catchUpGit(repo, MAIN)).rejects.toThrow("changed during the check");
});
