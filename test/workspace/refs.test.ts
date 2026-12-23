import { afterAll, beforeAll, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import {
  branchNameError,
  refsOf,
  resolveBase,
  unsafeFetch,
} from "../../src/workspace/refs";
import { makeRepo, sh, tempDir } from "../fixtures/repo";

const home = tempDir();
const origin = join(home, "origin");
const repo = join(home, "clone");
beforeAll(() => {
  makeRepo(origin);
  sh(origin, "branch", "feature/a");
  sh(home, "clone", "-q", "-o", "up/stream", origin, repo);
  sh(repo, "tag", "-am", "note", "v1");
  sh(repo, "branch", "Feature/b");
});
afterAll(() => rmSync(home, { recursive: true }));

test("local and cached remote branches are apart, and a remote's name can hold a slash", async () => {
  const { refs, remotes, defaults } = await refsOf(repo);
  expect(remotes).toEqual(["up/stream"]);
  expect(refs.map((r) => [r.ref, r.remote]).sort()).toEqual([
    ["refs/heads/Feature/b", undefined],
    ["refs/heads/main", undefined],
    ["refs/remotes/up/stream/feature/a", "up/stream"],
    ["refs/remotes/up/stream/main", "up/stream"],
  ]);
  expect(defaults).toEqual({ "up/stream": "refs/remotes/up/stream/main" });
});

test("a base is HEAD, a full ref, a tag or a commit: never an expression or an option", async () => {
  const commit = sh(repo, "rev-parse", "HEAD");
  for (const [base, ref] of [
    ["HEAD", "HEAD"],
    ["refs/heads/main", "refs/heads/main"],
    ["v1", "refs/tags/v1"],
    [commit.slice(0, 10), commit],
  ] as const)
    expect(await resolveBase(repo, base)).toEqual({ ref, commit });
  const tree = sh(repo, "rev-parse", "HEAD^{tree}");
  for (const base of ["main", "HEAD~0", "main@{0}", "--all", "", tree, "gone"])
    expect(await resolveBase(repo, base)).toHaveProperty("error");
});

test("names git or the user could read as something else are refused", async () => {
  const refs = await refsOf(repo);
  for (const name of [
    "",
    "-x",
    "@",
    "HEAD",
    "a..b",
    "a b",
    "refs/heads/x",
    "x.lock",
    "a".repeat(40),
    "up/stream/x",
    "main",
    "main/x",
    "Feature",
  ])
    expect(await branchNameError(repo, name, refs)).toBeString();
  expect(await branchNameError(repo, "habi/1a2b3c", refs)).toBeUndefined();
  sh(repo, "config", "core.ignorecase", "true");
  expect(await branchNameError(repo, "MAIN", refs)).toContain(
    "cannot exist beside",
  );
});

test("a remote that writes to local branches is not fetched", async () => {
  expect(await unsafeFetch(repo, "up/stream")).toBeUndefined();
  sh(
    repo,
    "config",
    "--add",
    "remote.up/stream.fetch",
    "+refs/heads/*:refs/heads/*",
  );
  expect(await unsafeFetch(repo, "up/stream")).toContain("refs/heads/*");
});
