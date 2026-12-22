// The Ctrl+G pane's data (SPEC-phase2 step 27): the working tree's changes against HEAD, each file whole. No React.
import { $ } from "bun";
import { createTwoFilesPatch } from "diff";
import { diffStat, fileDiffs } from "../state/transcript";

export type GitFileDiff = {
  path: string;
  diff: string;
  rows: number;
  stat: string;
};

const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"; // git's empty tree: the base before the first commit
const WHOLE_FILE = "-U1000000"; // full context: one hunk covers the whole file

/** Staged and unstaged changes against HEAD, then untracked files as all added; "not-repo" outside git. */
export async function workingDiff(
  cwd: string,
): Promise<GitFileDiff[] | "not-repo"> {
  const inside = await $`git rev-parse --is-inside-work-tree`
    .cwd(cwd)
    .quiet()
    .nothrow();
  if (inside.exitCode !== 0) return "not-repo";
  const head = await $`git rev-parse --verify -q HEAD`
    .cwd(cwd)
    .quiet()
    .nothrow();
  const base = head.exitCode === 0 ? "HEAD" : EMPTY_TREE;
  const tracked =
    await $`git diff --no-color --no-ext-diff ${WHOLE_FILE} ${base}`
      .cwd(cwd)
      .quiet()
      .nothrow();
  const untracked = (
    await $`git ls-files --others --exclude-standard -z`
      .cwd(cwd)
      .quiet()
      .nothrow()
  ).stdout
    .toString()
    .split("\0")
    .filter(Boolean);

  // shortcut: an untracked file is read whole, binary or large; cap it if a big untracked file makes the pane slow.
  const added = await Promise.all(
    untracked.map(async (path) =>
      createTwoFilesPatch(
        `a/${path}`,
        `b/${path}`,
        "",
        await Bun.file(`${cwd}/${path}`).text(),
        "",
        "",
        { context: 1_000_000 },
      ),
    ),
  );
  return fileDiffs([tracked.stdout.toString(), ...added].join("\n")).map(
    (f) => ({ ...f, stat: diffStat(f.diff) }),
  );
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
