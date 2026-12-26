// Which files of a thread's checkout another thread has also changed (docs/specs/1-file-overlap-warnings.md). No React.
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import type {
  AppState,
  OverlapRow,
  OverlapSummary,
  Thread,
} from "../state/types";
import { changedFiles, type ChangedFile } from "./changed";
import { branchLabel } from "./context";
import { git } from "./git";
import { resolveBase } from "./refs";

export type Overlaps = Record<string, OverlapSummary>; // by thread id; a thread without a warning is not in it

const MAX_ROWS = 3; // what fits above the composer
const MAX_DATED = 1000; // files whose time is read, per checkout
const SLACK_MS = 1000; // a file written as the turn ended
const CLOCK_MS = 20; // Linux dates files with a clock that is a few ms behind Date.now()

/** Did a turn of this thread run at that time? The turns are saved with the messages, so this also works after a restart. */
export function workedAt(thread: Thread, time: number, now: number): boolean {
  let from: number | undefined;
  for (const m of thread.messages) {
    if (m.role === "user" && !m.steer) from = m.at;
    if (m.role !== "turn-end" || from === undefined) continue;
    if (time >= from - CLOCK_MS && time <= from + m.ms + SLACK_MS) return true;
    from = undefined;
  }
  return thread.turnStartedAt !== null &&
    time >= thread.turnStartedAt - CLOCK_MS
    ? time <= now + SLACK_MS
    : false;
}

const familyOf = (t: Thread) => t.parentId ?? t.id; // a thread and its own subagents do not warn each other
const canEdit = (t: Thread) => !t.plan && t.task?.mode !== "review";

/** The changes of a checkout. What the base already has is no change any more, also after a squash merge. */
async function changesOf(root: string, base?: string): Promise<ChangedFile[]> {
  const dirty = () => changedFiles(root).catch(() => []);
  if (!base) return dirty();
  try {
    const files = await changedFiles(root, base);
    if (!files.some((f) => f.committed)) return files;
    const at = await resolveBase(root, base);
    if ("error" in at) return files;
    const names = await git(root, [
      ...["diff", "--name-only", "-z", "--no-renames", "--no-ext-diff"],
      ...["--no-textconv", "--ignore-submodules=dirty", at.commit, "HEAD"],
      "--",
    ]);
    if (names.code !== 0) return files;
    const differs = new Set(names.out.split("\0"));
    return files
      .map((f) => ({ ...f, committed: f.committed && differs.has(f.path) }))
      .filter((f) => f.committed || f.uncommitted);
  } catch {
    return dirty(); // the base is gone: what is not committed still counts
  }
}

function summary(rows: OverlapRow[]): OverlapSummary {
  rows.sort(
    (a, b) =>
      Number(a.branch !== undefined) - Number(b.branch !== undefined) ||
      (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
  );
  const shown = rows.length > MAX_ROWS ? rows.slice(0, MAX_ROWS - 1) : rows;
  const seen = new Set(shown.map((r) => r.path));
  const more = new Set(rows.map((r) => r.path).filter((p) => !seen.has(p)));
  return { rows: shown, moreFiles: more.size };
}

/**
 * The warnings of a repository's threads. Names of files only, never lines.
 * One checkout: files that are not committed and were last written during another thread's turn.
 * Two checkouts: files changed in both, committed since the base or not.
 */
export async function overlapsIn(
  state: Pick<AppState, "threads" | "workspaces">,
  repositoryId: string,
): Promise<Overlaps> {
  const checkouts = state.workspaces
    .filter((w) => w.repositoryId === repositoryId && w.state === "ready")
    .map((workspace) => ({
      workspace,
      threads: state.threads.filter((t) => t.workspaceId === workspace.id),
    }))
    .filter((c) => c.threads.length);
  const shared = (threads: Thread[]) => new Set(threads.map(familyOf)).size > 1;
  if (checkouts.length < 2 && !checkouts.some((c) => shared(c.threads)))
    return {};

  const read = await Promise.all(
    checkouts.map(async ({ workspace, threads }) => {
      const { root, baseRef } = workspace;
      const base = threads.find((t) => t.compareRef)?.compareRef ?? baseRef;
      const files = await changesOf(root, base);
      const dated = shared(threads)
        ? await Promise.all(
            files
              .filter((f) => f.uncommitted)
              .slice(0, MAX_DATED)
              .map(async ({ path }) => ({
                path,
                // A deleted file has no time, so nobody is named for it.
                at: await lstat(join(root, path)).then(
                  (s) => s.mtimeMs,
                  () => null,
                ),
              })),
          )
        : [];
      return {
        ...{ workspace, threads, dated },
        paths: new Set(files.map((f) => f.path)),
      };
    }),
  );

  const now = Date.now();
  const found: Overlaps = {};
  for (const { workspace, threads, dated, paths } of read) {
    const writers = dated.flatMap(({ path, at }) => {
      const by = threads.filter(
        (t) => at !== null && canEdit(t) && workedAt(t, at, now),
      );
      return by.length ? [{ path, by }] : [];
    });
    const elsewhere = read
      .filter((c) => c.workspace !== workspace)
      .flatMap((c) =>
        [...c.paths]
          .filter((path) => paths.has(path))
          .map((path) => ({ path, branch: branchLabel(c.workspace) })),
      );
    for (const thread of threads) {
      const here = writers
        .filter(({ by }) => !by.some((t) => familyOf(t) === familyOf(thread)))
        .map(({ path, by }) => ({
          path,
          ...(by.length === 1 ? { threadId: by[0]!.id } : {}),
        }));
      const rows = [...here, ...elsewhere];
      if (rows.length) found[thread.id] = summary(rows);
    }
  }
  return found;
}
