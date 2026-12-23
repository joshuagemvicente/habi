// A repository's branches: what there is, what a name may be, and which commit a base means. No React.
import { cleanError, git } from "./git";
import { shortRef } from "./context";

export type Ref = {
  ref: string; // full: refs/heads/... or refs/remotes/...
  commit: string;
  remote?: string; // the remote whose cached branch it is
};
export type Refs = {
  refs: Ref[];
  remotes: string[];
  /** Each remote's default branch, where git has it cached. */
  defaults: Record<string, string>;
};

const LIMIT = 5000;

export async function refsOf(root: string): Promise<Refs> {
  const list = (sort: string) =>
    git(root, [
      "for-each-ref",
      `--sort=${sort}`,
      `--count=${LIMIT}`,
      "--format=%(refname)%00%(objectname)%00%(symref)",
      "refs/heads",
      "refs/remotes",
    ]);
  let found = await list("-committerdate");
  if (found.code !== 0) found = await list("refname"); // a missing commit has no date
  if (found.code !== 0)
    throw new Error(cleanError(found.err) || "git for-each-ref failed");
  const remotes = (await git(root, ["remote"])).out.split("\n").filter(Boolean);
  // The longest name that fits: a remote can be called a/b.
  const remoteOf = (ref: string) =>
    remotes
      .filter((r) => ref.startsWith(`refs/remotes/${r}/`))
      .sort((a, b) => b.length - a.length)[0];
  const refs: Ref[] = [];
  const defaults: Refs["defaults"] = {};
  for (const line of found.out.split("\n").filter(Boolean)) {
    const [ref, commit, symref] = line.split("\0") as [string, string, string];
    const remote = remoteOf(ref);
    if (symref) {
      if (remote && ref === `refs/remotes/${remote}/HEAD`)
        defaults[remote] = symref;
    } else refs.push({ ref, commit, ...(remote ? { remote } : {}) });
  }
  // A default branch that is gone is not a default.
  for (const [remote, ref] of Object.entries(defaults))
    if (!refs.some((r) => r.ref === ref)) delete defaults[remote];
  return { refs, remotes, defaults };
}

const isHex = (text: string) => /^[0-9a-f]{7,64}$/i.test(text);

/**
 * The commit a base means: "HEAD" of the checkout at root, a full ref, a tag's name or a commit id. Nothing else:
 * revision expressions such as main~3 are refused, and so is what git could read as an option.
 */
export async function resolveBase(
  root: string,
  base: string,
): Promise<{ ref: string; commit: string } | { error: string }> {
  const commitOf = async (rev: string) => {
    const found = await git(root, [
      "rev-parse",
      "-q",
      "--verify",
      "--end-of-options",
      `${rev}^{commit}`,
    ]);
    return found.code === 0 ? found.out.trim() : null;
  };
  const text = base.trim();
  const tries =
    text === "HEAD"
      ? ["HEAD"]
      : /^refs\/(heads|remotes|tags)\//.test(text)
        ? [text]
        : [`refs/tags/${text}`];
  for (const ref of tries) {
    if (
      ref !== "HEAD" &&
      (await git(root, ["check-ref-format", ref])).code !== 0
    )
      continue;
    const commit = await commitOf(ref);
    if (commit) return { ref, commit };
  }
  if (isHex(text)) {
    const commit = await commitOf(text);
    if (commit) return { ref: commit, commit };
  }
  return {
    error:
      text === "HEAD"
        ? "This checkout has no commit yet."
        : `${shortRef(text) || "The base"} is not a branch, tag or commit here. Fetch it, or choose another base.`,
  };
}

/** Why a new local branch cannot have this name; undefined: it can. */
export async function branchNameError(
  root: string,
  name: string,
  { refs, remotes }: Refs,
): Promise<string | undefined> {
  if (!name.trim()) return "Type a branch name.";
  const odd =
    name.startsWith("-") ||
    name.startsWith("refs/") ||
    name === "HEAD" ||
    name === "@" ||
    /^[0-9a-f]{40}([0-9a-f]{24})?$/i.test(name) ||
    (await git(root, ["check-ref-format", `refs/heads/${name}`])).code !== 0;
  if (odd) return `"${name}" is not a valid branch name.`;
  const remote = remotes.find((r) => name.startsWith(`${r}/`));
  if (remote)
    return `"${name}" reads as a branch of the remote ${remote}. Choose a name without "${remote}/".`;
  const locals = refs.flatMap((r) =>
    r.remote || !r.ref.startsWith("refs/heads/") ? [] : [shortRef(r.ref)],
  );
  if (locals.includes(name))
    return `${name} already exists. Use existing branch or choose another name.`;
  const ignoreCase =
    (
      await git(root, ["config", "--type=bool", "core.ignorecase"])
    ).out.trim() === "true";
  const fold = (s: string) => (ignoreCase ? s.toLowerCase() : s);
  const clash = locals.find(
    (l) =>
      fold(l) === fold(name) ||
      fold(l).startsWith(`${fold(name)}/`) ||
      fold(name).startsWith(`${fold(l)}/`),
  );
  if (clash)
    return `${name} cannot exist beside the branch ${clash}. Choose another name.`;
}

/** Why fetching this remote could change more than its cached branches; undefined: it cannot. */
export async function unsafeFetch(
  root: string,
  remote: string,
): Promise<string | undefined> {
  const specs = await git(root, [
    "config",
    "--get-all",
    `remote.${remote}.fetch`,
  ]);
  const writes = specs.out
    .split("\n")
    .filter(Boolean)
    .map((s) => s.split(":")[1])
    .filter((to) => to && !to.startsWith("refs/remotes/"));
  if (writes.length)
    return `${remote} is set to write to ${writes[0]}, not only to its cached branches. Fetch it yourself.`;
}
