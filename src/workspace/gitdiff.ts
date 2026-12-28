// The Ctrl+G pane's data (SPEC-phase2 step 27): a checkout's changes, each file whole. No React.
import { createTwoFilesPatch } from "diff";
import { lstatSync, readlinkSync } from "node:fs";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { editedPaths } from "../state/edited";
import { diffStat, fileDiffs } from "../state/transcript";
import type { Thread } from "../state/types";
import { shortRef } from "./context";
import { cleanError, git } from "./git";
import { workedAt } from "./overlap";
import { resolveBase } from "./refs";

export type GitFileDiff = {
  path: string;
  diff: string;
  rows: number;
  stat: string;
  note?: string; // why there is no diff to show: binary, too large
  savedAt?: number; // when the file was last written ("all" only); a deleted file has no time
  more?: true; // no file: the row that counts the untracked files left out
};
export type GitView = "all" | "staged" | "unstaged" | "untracked" | "committed";
export const gitViews: { id: GitView; label: string }[] = [
  { id: "all", label: "All changes" },
  { id: "staged", label: "Staged" },
  { id: "unstaged", label: "Unstaged" },
  { id: "untracked", label: "Untracked" },
  { id: "committed", label: "Committed" },
];
export type GitReview = { files: GitFileDiff[]; note?: string };

const PATCH_BYTES = 8 * 1024 * 1024;
const FILE_BYTES = 512 * 1024;
const MAX_UNTRACKED = 300;
// Whatever the user's git config says: no program of theirs runs, and the names keep the form parsed here.
export const DIFF = [
  "diff",
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--ignore-submodules=dirty",
  "--src-prefix=a/",
  "--dst-prefix=b/",
  "-M",
];

/**
 * One view of the changes in the checkout at root; "not-repo" outside git. committed: what the branch has since it
 * left compare. Throws the reason when git cannot tell.
 */
export async function workingDiff(
  root: string,
  view: GitView = "all",
  compare?: string,
): Promise<GitReview | "not-repo"> {
  const inside = await git(root, ["rev-parse", "--is-inside-work-tree"]);
  if (inside.stopped === "no-git") throw new Error("Git is not installed.");
  if (inside.code !== 0) return "not-repo";
  if (view === "committed") return committed(root, compare);
  const files: GitFileDiff[] = [];
  if (view !== "untracked") {
    const head = await git(root, ["rev-parse", "--verify", "-q", "HEAD"]);
    // The empty tree's id depends on the repository's object format.
    const base =
      head.code === 0
        ? "HEAD"
        : (
            await git(root, ["hash-object", "-t", "tree", "--stdin"])
          ).out.trim();
    files.push(
      ...(await changed(
        root,
        view === "unstaged"
          ? []
          : view === "staged"
            ? ["--cached", base]
            : [base],
      )),
    );
  }
  if (view === "all" || view === "untracked")
    files.push(...(await untracked(root)));
  if (view === "all")
    await Promise.all(
      files.map(async (f) => {
        const at = await lstat(join(root, f.path)).catch(() => null);
        if (at) f.savedAt = at.mtimeMs;
      }),
    );
  return { files };
}

/**
 * The files this thread changed, out of "all": last written during one of its turns, or named by its edit tool.
 * Whole files: when others changed them too, their lines are in the diff as well.
 */
export function threadFiles<F extends { path: string; savedAt?: number }>(
  files: F[],
  thread: Thread,
  root: string,
  cwd?: string,
): F[] {
  const edited = editedPaths(thread, root, cwd);
  const now = Date.now();
  const reads = thread.task?.mode === "review"; // it cannot have written them
  return files.filter(
    (f) =>
      edited.has(f.path) ||
      (!reads && f.savedAt !== undefined && workedAt(thread, f.savedAt, now)),
  );
}

/** env: another index to compare with (review.ts). */
export async function changed(
  root: string,
  what: string[],
  env?: Record<string, string>,
): Promise<GitFileDiff[]> {
  const list = await git(root, [...DIFF, "--numstat", "-z", ...what, "--"], {
    env,
  });
  if (list.code !== 0)
    throw new Error(cleanError(list.err) || "git diff failed");
  if (!list.out) return [];
  // Whole files; when that is too much only the lines around each change, and then only the names.
  let patch = "";
  for (const context of ["-U1000000", "-U3"]) {
    const run = await git(root, [...DIFF, context, ...what, "--"], {
      maxBytes: PATCH_BYTES,
      env,
    });
    if (run.stopped === "too-much") continue;
    if (run.code !== 0)
      throw new Error(cleanError(run.err) || "git diff failed");
    patch = run.out;
    break;
  }
  const shown = new Map(fileDiffs(patch).map((f) => [f.path, f]));
  const files: GitFileDiff[] = [];
  const tokens = list.out.split("\0");
  for (let i = 0; i < tokens.length - 1; i++) {
    const [added, removed, name] = tokens[i]!.split("\t") as [
      string,
      string,
      string,
    ];
    const from = name ? undefined : tokens[++i]; // a rename: its two names follow
    const path = name || tokens[++i]!;
    const diff = shown.get(path);
    const binary = added === "-";
    files.push(
      diff?.rows
        ? { ...diff, stat: diffStat(diff.diff) }
        : {
            path,
            diff: "",
            rows: 0,
            stat: binary ? "binary" : `+${added} −${removed}`,
            note: binary
              ? "Binary file: no text to show."
              : from
                ? `Renamed from ${from}, with no change inside.`
                : added === "0" && removed === "0"
                  ? "Only its mode changed, or it is empty."
                  : "Too large to show here.",
          },
    );
  }
  return files;
}

export async function untracked(
  root: string,
  env?: Record<string, string>,
): Promise<GitFileDiff[]> {
  const list = await git(
    root,
    ["ls-files", "--others", "--exclude-standard", "-z"],
    { env },
  );
  if (list.code !== 0)
    throw new Error(cleanError(list.err) || "git ls-files failed");
  const paths = list.out.split("\0").filter(Boolean);
  const files = await Promise.all(
    paths.slice(0, MAX_UNTRACKED).map(async (path): Promise<GitFileDiff> => {
      const none = (stat: string, note: string) => ({
        path,
        diff: "",
        rows: 0,
        stat,
        note,
      });
      try {
        const full = join(root, path);
        const at = lstatSync(full);
        if (at.isSymbolicLink())
          return none("link", `A link to ${readlinkSync(full)}.`);
        if (!at.isFile())
          return none("folder", "Another repository, or not a file.");
        if (at.size > FILE_BYTES)
          return none(
            `${Math.round(at.size / 1024)} KB`,
            "Too large to show here.",
          );
        const text = await Bun.file(full).text();
        if (text.includes("\0"))
          return none("binary", "Binary file: no text to show.");
        const [diff] = fileDiffs(
          createTwoFilesPatch(`a/${path}`, `b/${path}`, "", text, "", "", {
            context: 1_000_000,
          }),
        );
        return diff?.rows
          ? { ...diff, path, stat: diffStat(diff.diff) }
          : none("+0 −0", "An empty file.");
      } catch (error) {
        return none("?", `It cannot be read: ${(error as Error).message}`);
      }
    }),
  );
  if (paths.length > MAX_UNTRACKED)
    files.push({
      path: `… and ${paths.length - MAX_UNTRACKED} more`,
      diff: "",
      rows: 0,
      stat: "",
      note: "Too many untracked files to show them all.",
      more: true,
    });
  return files;
}

async function committed(root: string, compare?: string): Promise<GitReview> {
  if (!compare)
    throw new Error("Nothing to compare with yet. Press b to choose a branch.");
  const base = await resolveBase(root, compare);
  if ("error" in base) throw new Error(base.error);
  const head = await resolveBase(root, "HEAD");
  if ("error" in head) throw new Error(head.error);
  const from = await git(root, ["merge-base", base.commit, head.commit]);
  if (from.code !== 0) {
    const shallow = await git(root, ["rev-parse", "--is-shallow-repository"]);
    throw new Error(
      `No common commit with ${shortRef(compare)}${shallow.out.trim() === "true" ? ": this clone is shallow, so older history is missing" : ""}.`,
    );
  }
  const start = from.out.trim();
  const id = (commit: string) => commit.slice(0, 7);
  return {
    files: await changed(root, [start, head.commit]),
    note: `${/^[0-9a-f]{40,}$/.test(compare) ? id(compare) : shortRef(compare)} ${id(base.commit)} → HEAD ${id(head.commit)}, since ${id(start)}`,
  };
}

/** The row of the first line of each run of changed lines, counting the diff's hunk headers as rows (as OpenTUI draws it). */
export function changeRows(diff: string): number[] {
  const body = diff.split("\n");
  const rows: number[] = [];
  let row = -1;
  let changed = false;
  for (const line of body.slice(body.findIndex((l) => l.startsWith("@@")))) {
    row++;
    const isChange = line[0] === "+" || line[0] === "-";
    if (isChange && !changed) rows.push(row);
    changed = isChange;
  }
  return rows;
}
