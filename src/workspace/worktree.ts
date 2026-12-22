import { realpathSync } from "node:fs";

/**
 * The real path of `path` when it is a git worktree of the repository at `project`, else null. A child agent gets its
 * parent's permissions in that folder, so an agent must not be able to name any folder it likes.
 */
export function worktreeOf(project: string, path: string): string | null {
  try {
    const wanted = realpathSync(path);
    const { exitCode, stdout } = Bun.spawnSync(
      ["git", "-C", project, "worktree", "list", "--porcelain"],
      { stderr: "ignore" },
    );
    const known = stdout
      .toString()
      .split("\n")
      .filter((line) => line.startsWith("worktree "))
      .map((line) => line.slice("worktree ".length));
    if (wanted === real(project)) return project; // one spelling per folder: its edits wait for each other
    return exitCode === 0 && known.some((w) => real(w) === wanted)
      ? wanted
      : null;
  } catch {
    return null; // no such folder, or no git
  }
}

/** A worktree whose folder is gone stays in git's list. */
function real(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}
