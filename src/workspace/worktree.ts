// What git says about a repository's checkouts: its worktrees, their state and what is changed in them. No React.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { cleanError, git } from "./git";
import { locate, realPath } from "./context";

/** One entry of git's worktree list. A folder that is gone stays in it. */
export type Registered = {
  path: string; // canonical when the folder is there
  head?: string;
  branch?: string; // refs/heads/...
  bare?: boolean;
  locked?: string; // why; "" = no reason given
  prunable?: string;
  missing?: boolean;
};

const LIST = ["worktree", "list", "--porcelain", "-z"];

export function parseWorktrees(out: string): Registered[] {
  return out
    .split("\0\0")
    .filter((entry) => entry.startsWith("worktree "))
    .map((entry) => {
      const fields = new Map(
        entry
          .split("\0")
          .filter(Boolean)
          .map((f): [string, string] => {
            const at = f.indexOf(" ");
            return at < 0 ? [f, ""] : [f.slice(0, at), f.slice(at + 1)];
          }),
      );
      const path = fields.get("worktree")!;
      const real = realPath(path);
      return {
        path: real ?? path,
        head: fields.get("HEAD"),
        branch: fields.get("branch"),
        locked: fields.get("locked"),
        prunable: fields.get("prunable"),
        ...(fields.has("bare") ? { bare: true } : {}),
        ...(real ? {} : { missing: true }),
      };
    });
}

export async function worktreesOf(root: string): Promise<Registered[]> {
  const list = await git(root, LIST);
  if (list.code !== 0)
    throw new Error(cleanError(list.err) || "git worktree list failed");
  return parseWorktrees(list.out);
}

/**
 * The real path of `path` when it is a git worktree of the repository at `project`, else null. A child agent gets its
 * parent's permissions in that folder, so an agent must not be able to name any folder it likes.
 */
export async function worktreeOf(
  project: string,
  path: string,
): Promise<string | null> {
  const wanted = realPath(path);
  if (!wanted) return null;
  if (wanted === realPath(project)) return project; // one spelling per folder
  const list = await git(project, LIST, { timeoutMs: 5000 });
  const known =
    list.code === 0 &&
    parseWorktrees(list.out).some((w) => !w.bare && w.path === wanted);
  return known ? wanted : null;
}

export type Changes = {
  staged: number;
  unstaged: number;
  untracked: number;
  conflicts: number;
  /** Changes when the list of changed files does; "" = clean. What a user agreed to share is this. */
  print: string;
  ignored: number; // only counted when asked for
  upstream?: string; // short
  ahead?: number; // of the cached upstream
  behind?: number;
};

/** What differs from HEAD. Throws with git's reason: an unknown state is never "clean". */
export async function changesIn(
  root: string,
  ignored = false,
): Promise<Changes> {
  const run = await git(root, [
    "status",
    "--porcelain=v2",
    "--branch",
    "-z",
    "--untracked-files=normal",
    ...(ignored ? ["--ignored=matching"] : []),
  ]);
  if (run.code !== 0)
    throw new Error(
      run.stopped === "too-much"
        ? "too many changed files to list"
        : cleanError(run.err) || "git status failed",
    );
  const c: Changes = {
    staged: 0,
    unstaged: 0,
    untracked: 0,
    conflicts: 0,
    ignored: 0,
    print: "",
  };
  const changed: string[] = [];
  const tokens = run.out.split("\0");
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.startsWith("# branch.upstream ")) c.upstream = token.slice(18);
    const ab = /^# branch\.ab \+(\d+) -(\d+)$/.exec(token);
    if (ab) [c.ahead, c.behind] = [Number(ab[1]), Number(ab[2])];
    if (!token || token.startsWith("#")) continue;
    changed.push(token);
    if (token[0] === "?") c.untracked++;
    else if (token[0] === "!") c.ignored++;
    else if (token[0] === "u") c.conflicts++;
    else {
      if (token[2] !== ".") c.staged++;
      if (token[3] !== ".") c.unstaged++;
      if (token[0] === "2") changed.push(tokens[++i]!); // a rename's old path
    }
  }
  if (changed.length)
    c.print = createHash("sha256")
      .update(changed.join("\0"))
      .digest("hex")
      .slice(0, 16);
  return c;
}

export const isDirty = (c: Changes) => c.print !== "";
export const changesText = (c: Changes) =>
  [
    c.conflicts && `${c.conflicts} conflicts`,
    c.staged && `${c.staged} staged`,
    c.unstaged && `${c.unstaged} unstaged`,
    c.untracked && `${c.untracked} untracked`,
  ]
    .filter(Boolean)
    .join(", ") || "clean";

/** The git operation someone started in this checkout and has not finished. */
export function unfinished(gitDir: string): string | undefined {
  const marks: [string, string][] = [
    ["MERGE_HEAD", "merge"],
    ["rebase-merge", "rebase"],
    ["rebase-apply", "rebase"],
    ["CHERRY_PICK_HEAD", "cherry-pick"],
    ["REVERT_HEAD", "revert"],
    ["BISECT_LOG", "bisect"],
  ];
  return marks.find(([file]) => existsSync(join(gitDir, file)))?.[1];
}

/** Why habi makes no worktree from this checkout's repository; undefined: it can. commit: also what this commit holds. */
export async function noWorktreeReason(
  root: string,
  commonDir: string,
  commit?: string,
): Promise<string | undefined> {
  const parent = await git(root, [
    "rev-parse",
    "--show-superproject-working-tree",
  ]);
  if (parent.out.trim())
    return "This checkout is a submodule. habi makes no worktrees of submodules yet.";
  if (
    existsSync(join(root, ".gitmodules")) ||
    existsSync(join(commonDir, "modules")) ||
    (commit &&
      (await git(root, ["cat-file", "-e", `${commit}:.gitmodules`])).code === 0)
  )
    return "This repository has submodules. habi makes no worktrees of it yet.";
}

/** Whether objects can be missing here, so that git would fetch them by itself. */
export const isPartialClone = async (root: string) =>
  (
    await git(root, [
      "config",
      "--get-regexp",
      "^(extensions\\.partialclone|remote\\..*\\.promisor)$",
    ])
  ).code === 0;

/** What is at the place and on the branch an operation reserved. */
export async function artifactsOf(
  root: string, // any checkout of the repository
  want: { path: string; branch: string; commit: string; commonDir: string },
) {
  const tip = await git(root, [
    "rev-parse",
    "-q",
    "--verify",
    `${want.branch}^{commit}`,
  ]);
  const branch = tip.code === 0 ? tip.out.trim() : null;
  const entry = (await worktreesOf(root)).find(
    (w) => w.path === (realPath(want.path) ?? want.path),
  );
  const at = locate(want.path);
  const matches =
    at.kind === "git" &&
    at.root === realPath(want.path) &&
    at.commonDir === want.commonDir &&
    at.branch === want.branch &&
    at.head === want.commit;
  return {
    branch,
    /** Something is at the path, or git has it in its list. */
    worktree: Boolean(entry) || existsSync(want.path),
    /** The checkout asked for, and git had finished it: while it makes one, git keeps it locked. */
    complete:
      matches &&
      entry !== undefined &&
      entry.locked === undefined &&
      !entry.prunable,
    checkout: at.kind === "git" ? at : undefined,
  };
}
