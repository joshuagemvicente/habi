// Which checkout a folder is in, and where a thread works. The one place that turns a path into a workspace. No React.
import { createHash } from "node:crypto";
import { existsSync, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import type {
  AppState,
  Project,
  Repository,
  Thread,
  Workspace,
} from "../state/types";
import { cleanError, git, gitSync, type GitResult } from "./git";

/** A git checkout as it is now. */
export type Checkout = {
  root: string; // canonical
  commonDir: string; // canonical: linked worktrees of one repository share it
  gitDir: string; // the checkout's own
  subdir: string; // the asked folder inside root; "" = root
  branch: string | null; // refs/heads/...; null = detached
  head: string | null; // null = no commit yet
};
export type Located =
  | ({ kind: "git" } & Checkout)
  | {
      kind: "folder";
      root: string;
      why: "not-repo" | "no-git" | "bare" | "error";
      message?: string;
    }
  | { kind: "missing"; root: string };

/** The real path in the file system's own spelling (upper and lower case too); null when it is gone. */
export function realPath(path: string): string | null {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}

export const isFolder = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** Whether path is parent or in it. Both canonical. */
export const inside = (parent: string, path: string) => {
  const rel = relative(parent, path);
  return (
    rel === "" ||
    (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
  );
};

const line = (text: string) => text.replace(/\n$/, "");

/** What a folder is. The caller runs each git command, so the sync and the async way ask the same. */
function* locating(
  path: string,
): Generator<{ cwd: string; args: string[] }, Located, GitResult> {
  const real = realPath(path);
  if (!real || !isFolder(real)) return { kind: "missing", root: path };
  const dirs = ["--show-toplevel", "--git-common-dir", "--git-dir"];
  const ask = (...what: string[]) => ({
    cwd: real,
    args: ["rev-parse", "--path-format=absolute", ...what],
  });
  const all = yield ask(...dirs);
  if (all.code !== 0) {
    if (all.stopped === "no-git")
      return { kind: "folder", root: real, why: "no-git" };
    if (/not a git repository/i.test(all.err))
      return { kind: "folder", root: real, why: "not-repo" };
    if (/must be run in a work tree/i.test(all.err))
      return { kind: "folder", root: real, why: "bare" };
    return {
      kind: "folder",
      root: real,
      why: "error",
      message: cleanError(all.err),
    };
  }
  let found = line(all.out).split("\n");
  if (found.length !== dirs.length) {
    found = []; // a path can hold a newline
    for (const d of dirs) found.push(line((yield ask(d)).out));
  }
  const [root, commonDir, gitDir] = found.map((p) => realPath(p) ?? p) as [
    string,
    string,
    string,
  ];
  const branch = yield { cwd: real, args: ["symbolic-ref", "-q", "HEAD"] };
  const head = yield {
    cwd: real,
    args: ["rev-parse", "-q", "--verify", "HEAD^{commit}"],
  };
  const failed = [branch, head].find((r) => r.stopped);
  if (failed)
    // no answer is not "detached"
    return { kind: "folder", root: real, why: "error", message: failed.err };
  return {
    kind: "git",
    root,
    commonDir,
    gitDir,
    subdir: relative(root, real),
    branch: branch.code === 0 ? line(branch.out) : null,
    head: head.code === 0 ? line(head.out) : null,
  };
}

/** Blocks the whole service while git runs: not for what happens at every turn. */
export function locate(path: string): Located {
  const steps = locating(path);
  let step = steps.next();
  while (!step.done)
    step = steps.next(gitSync(step.value.cwd, step.value.args));
  return step.value;
}

export async function locateAsync(path: string): Promise<Located> {
  const steps = locating(path);
  let step = steps.next();
  while (!step.done) {
    const { cwd, args } = step.value;
    step = steps.next(await git(cwd, args, { timeoutMs: 5000 }));
  }
  return step.value;
}

/** Short, stable and safe in a path. */
export const shortId = () =>
  crypto.randomUUID().replaceAll("-", "").slice(0, 12);
/** A repository is its common git directory: the same one always gets the same id. */
export const repositoryIdOf = (commonDir: string) =>
  createHash("sha256").update(commonDir).digest("hex").slice(0, 12);

/** What was found with a path: records to save, new or known. */
export type Attachment = {
  workspace: Workspace;
  repository?: Repository;
  subdir: string;
};

export const shortRef = (ref: string) =>
  ref.replace(/^refs\/(heads|remotes|tags)\//, "");
export const branchLabel = (w: Pick<Workspace, "branch" | "head">) =>
  w.branch
    ? shortRef(w.branch)
    : w.branch === null
      ? `detached at ${w.head?.slice(0, 7) ?? "no commit"}`
      : "";

type Known = Pick<AppState, "repositories" | "workspaces">;

/**
 * The workspace of a path, so two threads in one checkout share it however each one's folder is written.
 * A missing path keeps its own words in an unavailable record: nothing is put in its place.
 */
export function attachmentOf(
  state: Known,
  path: string,
  at = locate(path),
): Attachment {
  const now = Date.now();
  const live = (root: string) =>
    state.workspaces.find((w) => w.root === root && w.state !== "removed");
  if (at.kind !== "git") {
    const known = live(at.root);
    const gone = at.kind === "missing";
    const same =
      known && !known.repositoryId && (known.state === "unavailable") === gone;
    return {
      subdir: "",
      workspace: same
        ? known
        : known?.repositoryId
          ? {
              ...known,
              state: "unavailable",
              error: goneText(at.root),
              observedAt: now,
            }
          : {
              id: known?.id ?? shortId(),
              root: at.root,
              kind: "folder",
              owner: "external",
              state: gone ? "unavailable" : "ready",
              error: gone ? goneText(at.root) : undefined,
              observedAt: now,
            },
    };
  }
  const repository = repositoryOf(state, at);
  const known = live(at.root);
  const workspace: Workspace =
    known?.repositoryId === repository.id
      ? known.state === "unavailable"
        ? { ...known, state: "ready", error: undefined }
        : known // a branch someone switched is for observe() to notice
      : {
          id: known && !known.repositoryId ? known.id : shortId(), // git init in a known folder
          repositoryId: repository.id,
          root: at.root,
          kind: at.gitDir === at.commonDir ? "primary" : "linked",
          owner: "external",
          state: "ready",
          branch: at.branch,
          head: at.head,
          observedAt: now,
        };
  return { workspace, repository, subdir: at.subdir };
}

export function repositoryOf(state: Known, at: Checkout): Repository {
  const known = state.repositories.find((r) => r.commonDir === at.commonDir);
  return (
    known ?? {
      id: repositoryIdOf(at.commonDir),
      commonDir: at.commonDir,
      root: at.root,
      health: "ok",
    }
  );
}

/** The record with what git says now; the same object when nothing changed. */
export function observed(w: Workspace, at: Checkout): Workspace {
  const ready = w.state === "unavailable" ? "ready" : w.state;
  if (w.branch === at.branch && w.head === at.head && w.state === ready)
    return w;
  return {
    ...w,
    branch: at.branch,
    head: at.head,
    state: ready,
    error: ready === "ready" ? undefined : w.error,
    observedAt: Date.now(),
  };
}

export const goneText = (root: string) =>
  `The folder ${root} is not available. Open /workspace to check again or choose another worktree.`;

/** The folder a thread was started in before it had a workspace, in the words it was saved with. */
export const savedPath = (projects: Project[], thread: Thread) =>
  thread.task?.worktree ??
  projects.find((p) => p.id === thread.projectId)?.path;

export type Place = {
  cwd: string; // where the agent, files and skills work
  root: string; // the whole checkout: git's diff, and what one editing turn holds
  workspace?: Workspace;
  error?: string; // set: no agent may work here, and nothing else takes its place
};

/** Where a thread works. Reads only the state and whether the folder is there. Never the process's own folder. */
export function placeOf(
  state: Pick<AppState, "projects" | "workspaces">,
  thread: Thread,
): Place {
  const saved = savedPath(state.projects, thread);
  const workspace = state.workspaces.find((w) => w.id === thread.workspaceId);
  if (!thread.workspaceId) {
    const cwd = saved ?? "";
    return {
      cwd,
      root: cwd,
      ...(saved ? {} : { error: "The thread's project is gone." }),
    };
  }
  if (!workspace)
    return { cwd: "", root: "", error: "The thread's workspace is gone." };
  const dir = join(workspace.root, thread.subdir ?? "");
  // The spelling it was saved with, when it is the same folder: agents file their sessions under it.
  const cwd = saved && saved !== dir && realPath(saved) === dir ? saved : dir;
  const error =
    workspace.state === "ready"
      ? existsSync(dir)
        ? undefined
        : goneText(dir)
      : (workspace.error ?? `${workspace.root} is ${workspace.state}.`);
  return { cwd, root: workspace.root, workspace, ...(error ? { error } : {}) };
}

/** The folder a thread's subfolder is in another checkout, or why it cannot be used there. */
export function entryIn(
  root: string,
  subdir: string,
): { cwd: string } | { error: string } {
  const cwd = realPath(join(root, subdir));
  if (!cwd || !isFolder(cwd))
    return { error: `${subdir} does not exist in ${root}.` };
  if (!inside(root, cwd)) return { error: `${subdir} leads out of ${root}.` };
  const at = locate(cwd);
  if (at.kind === "git" && at.root !== root)
    return { error: `${subdir} is another repository.` };
  return { cwd };
}

export const nameOf = (path: string) => basename(path) || path;
