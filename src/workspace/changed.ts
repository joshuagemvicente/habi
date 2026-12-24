// The names of a checkout's changed files, for warnings and handoffs; gitdiff.ts has their contents. No React.
import { realpath } from "node:fs/promises";
import { cleanError, git } from "./git";
import { resolveBase } from "./refs";

export type ChangedFile = {
  path: string;
  committed: boolean;
  uncommitted: boolean;
};

/**
 * What is not committed in the checkout at root, and with a base also what the branch committed since it left the
 * base. A rename is its two names. Throws when git cannot tell, so an empty list always means no changes.
 */
export async function changedFiles(
  root: string,
  base?: string,
  signal?: AbortSignal, // ends git, and so the call, when the answer is no longer wanted
): Promise<ChangedFile[]> {
  const run = async (...args: string[]) => {
    const { code, out, err } = await git(root, args, { signal });
    if (code !== 0) throw new Error(cleanError(err) || `git ${args[0]} failed`);
    return out;
  };
  const top = (await run("rev-parse", "--show-toplevel")).replace(/\n$/, "");
  if ((await realpath(top)) !== (await realpath(root)))
    throw new Error(`${root} is not the root of a checkout.`);
  const status = await run(
    ...["status", "--porcelain=v2", "--branch", "-z", "--no-renames"],
    ...["--untracked-files=all", "--ignore-submodules=dirty"],
  );
  const files = new Map<string, ChangedFile>();
  let unborn = false;
  for (const line of status.split("\0")) {
    if (line === "# branch.oid (initial)") unborn = true;
    // The fields before the path: 8 of a change, 10 of a conflict, 1 of an untracked file.
    const fields = { "1": 8, u: 10, "?": 1 }[line[0] ?? ""];
    if (!fields) continue;
    const path = line.split(" ").slice(fields).join(" ");
    files.set(path, { path, committed: false, uncommitted: true });
  }
  if (base && !unborn) {
    const from = await resolveBase(root, base);
    if ("error" in from) throw new Error(from.error);
    const start = (await run("merge-base", from.commit, "HEAD")).trim();
    const names = await run(
      ...["diff", "--name-only", "-z", "--no-renames", "--no-ext-diff"],
      ...["--no-textconv", "--ignore-submodules=dirty", start, "HEAD", "--"],
    );
    for (const path of names.split("\0").filter(Boolean))
      files.set(path, {
        path,
        committed: true,
        uncommitted: files.has(path),
      });
  }
  return [...files.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
}
