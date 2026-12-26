// What git says for /catchup: the changed files, how far the branch and its base are apart, and whether their commits
// would conflict (docs/specs/4-catch-up.md). It changes no file, index or ref, and asks no remote. No React.
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { changedFiles, type ChangedFile } from "./changed";
import { branchLabel, locateAsync, shortRef } from "./context";
import { cleanError, git, gitVersion } from "./git";
import { refsOf, resolveBase } from "./refs";
import { isPartialClone } from "./worktree";

export type CatchUpFile = ChangedFile & { savedAt?: number };
/** paths: git found conflicts, and can name no file. */
export type Conflicts = "none" | { paths: string[] } | { unavailable: string };
export type CatchUpGit = {
  branch: string;
  files?: CatchUpFile[]; // none: git could not tell, see filesError
  filesError?: string;
  uncommittedOnly?: true; // the branch's own commits could not be read
  base?: string; // its short name
  auto?: true; // habi took the main branch: nobody chose a base
  remote?: string; // whose cached branch the base is
  baseError?: string; // why nothing is compared
  apart?: { ahead: number; behind: number };
  conflicts?: Conflicts;
};
export type CatchUpLoader = (
  root: string,
  base?: string,
  madeAt?: string,
) => Promise<CatchUpGit>;

const MAX_DATED = 1000; // files whose time is read

/**
 * chosen: the base someone picked. Without one it is the main branch, and without that madeAt, the commit the branch
 * began at. Throws the reason when there is no checkout to read.
 */
export async function catchUpGit(
  root: string,
  chosen?: string,
  madeAt?: string,
): Promise<CatchUpGit> {
  const at = await locateAsync(root);
  if (at.kind === "missing") throw new Error("The folder is not available.");
  if (at.kind === "folder")
    throw new Error(
      at.why === "no-git"
        ? "Git is not installed."
        : at.why === "error"
          ? `Git cannot read this folder: ${at.message}`
          : "No Git checkout for this thread.",
    );
  const found: CatchUpGit = { branch: branchLabel(at) };
  const main = chosen ? undefined : await mainBranch(at.root, at.branch);
  if (main) found.auto = true;
  const compare = chosen ?? main ?? madeAt;
  const base = compare ? await resolveBase(at.root, compare) : undefined;
  const commit = base && "commit" in base ? base.commit : undefined;
  if (!at.head) found.baseError = "This checkout has no commit yet.";
  else if (!compare)
    found.baseError = "No comparison base. Choose one in /workspace.";
  else {
    found.base = nameOf(compare);
    if (!commit)
      found.baseError = `${found.base} is not here. Fetch it or choose another base in /workspace.`;
  }

  const files = async () => {
    const read = (from?: string) => changedFiles(at.root, from);
    try {
      // Without a common commit, what is not committed still counts.
      const list = await read(commit).catch((error) => {
        if (!commit) throw error;
        found.uncommittedOnly = true;
        return read();
      });
      found.files = await Promise.all(
        list.map(async (f, i) => {
          const stat =
            i < MAX_DATED
              ? await lstat(join(at.root, f.path)).catch(() => null)
              : null;
          return stat ? { ...f, savedAt: stat.mtimeMs } : f;
        }),
      );
    } catch (error) {
      found.filesError = (error as Error).message;
    }
  };
  const compared = async (from: string, head: string) => {
    const [count, check, remote] = await Promise.all([
      git(at.root, [
        "rev-list",
        "--left-right",
        "--count",
        `${from}...${head}`,
      ]),
      mergeCheck(at.root, from, head),
      remoteOf(at.root, compare!),
    ]);
    const [, behind, ahead] = /^(\d+)\t(\d+)/.exec(count.out) ?? [];
    if (count.code === 0 && ahead && behind)
      found.apart = { ahead: Number(ahead), behind: Number(behind) };
    // Nothing new can come from one commit, so "no conflicts" would promise too much.
    found.conflicts =
      isCommit(compare!) && behind === "0"
        ? {
            unavailable: `${found.base} is the commit this branch began at. Choose a branch in /workspace to check for conflicts.`,
          }
        : check;
    found.remote = remote;
  };
  await Promise.all([
    files(),
    commit && at.head ? compared(commit, at.head) : undefined,
  ]);

  const now = await locateAsync(root);
  if (now.kind !== "git" || now.head !== at.head || now.branch !== at.branch)
    throw new Error("The checkout changed during the check. Press r.");
  return found;
}

const isCommit = (base: string) => /^[0-9a-f]{40,64}$/i.test(base);
const nameOf = (base: string) =>
  isCommit(base) ? base.slice(0, 7) : shortRef(base);

/** The remote's default branch, else main or master. Not the branch that is checked out: it is always equal to itself. */
async function mainBranch(root: string, current: string | null) {
  const found = await refsOf(root).catch(() => null);
  if (!found) return undefined;
  const { refs, remotes, defaults } = found;
  const known = Object.values(defaults);
  if (known.length === 1) return known[0];
  const names = ["main", "master"];
  return [
    // With several remotes nothing says which one counts.
    ...(remotes.length === 1
      ? names.map((n) => `refs/remotes/${remotes[0]}/${n}`)
      : []),
    ...names.map((n) => `refs/heads/${n}`),
  ].find((ref) => ref !== current && refs.some((r) => r.ref === ref));
}

/** The longest name that fits: a remote can be called a/b. */
async function remoteOf(root: string, ref: string) {
  if (!ref.startsWith("refs/remotes/")) return undefined;
  return (await git(root, ["remote"])).out
    .split("\n")
    .filter((r) => r && ref.startsWith(`refs/remotes/${r}/`))
    .sort((a, b) => b.length - a.length)[0];
}

/** Merges two commits without a checkout. Git writes the result as loose objects that nothing points to. */
async function mergeCheck(
  root: string,
  base: string,
  head: string,
): Promise<Conflicts> {
  const [version, config, partial] = await Promise.all([
    gitVersion(),
    git(root, [
      ...["config", "-z", "--get-regexp"],
      "^merge\\.(.*\\.driver|renormalize)$",
    ]),
    isPartialClone(root),
  ]);
  const older = (minor: number) =>
    !version || version[0] < 2 || (version[0] === 2 && version[1] < minor);
  if (older(38))
    return { unavailable: "The conflict check needs Git 2.38 or newer." };
  if (partial && older(45))
    return {
      unavailable: "The conflict check of a partial clone needs Git 2.45.",
    };
  // Those run the user's programs. Code 1: neither is set.
  const runs = config.out
    .split("\0")
    .filter(Boolean)
    .some((l) => !/^merge\.renormalize\n(false|no|off|0|)$/i.test(l));
  if (config.code > 1 || config.code < 0 || runs)
    return {
      unavailable:
        "The conflict check does not work with this repository's merge settings.",
    };
  const merge = await git(root, [
    ...["merge-tree", "--write-tree", "--name-only", "-z", "--no-messages"],
    ...[base, head],
  ]);
  if (merge.code !== 0 && merge.code !== 1)
    return {
      unavailable: `The conflict check failed: ${cleanError(merge.err) || "git did not say why"}`,
    };
  const [, ...paths] = merge.out.split("\0").filter(Boolean); // the first is the tree
  return merge.code === 0 ? "none" : { paths: [...new Set(paths)] };
}
