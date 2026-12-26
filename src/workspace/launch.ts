// What New Thread holds while the user chooses, and what it asks the service for. No React.
import { homedir } from "node:os";
import type { AgentId } from "../agents/types";
import type { WorkspaceMode } from "../state/types";
import { shortRef } from "./context";
import type { Ref } from "./refs";
import type { CheckoutInfo, Discovery, StartRequest } from "./requests";
import { changesText, isDirty } from "./worktree";

export type LaunchView =
  | "where"
  | "mode"
  | "existing"
  | "new"
  | "ref"
  | "subdir"
  | "agent"
  | "review"
  | "details"
  | "progress";

export type Launch = {
  view: LaunchView;
  text: string; // the path as typed
  found: Discovery | null;
  mode: WorkspaceMode;
  root: string | null; // the existing worktree
  use: boolean; // a new worktree on a branch that is there, not on a new one
  base: { ref: string; commit: string } | null;
  name: string;
  branch: Ref | null; // the one to use
  localName: string; // for a remote branch
  track: boolean;
  subdir: string;
  agentId: AgentId | null; // null: the proposed one
  dirtyOk: boolean;
  detachedOk: boolean;
  requestId: string; // one per Start, so a second press or a lost answer never makes a second worktree
  threadId: string;
};

const ids = () => ({
  requestId: crypto.randomUUID(),
  threadId: crypto.randomUUID(),
  dirtyOk: false,
  detachedOk: false,
});

export const newLaunch = (): Launch => ({
  view: "where",
  text: "~/",
  found: null,
  mode: "current",
  root: null,
  use: false,
  base: null,
  name: "",
  branch: null,
  localName: "",
  track: true,
  subdir: "",
  agentId: null,
  ...ids(),
});

/** The first choices in a folder: the mode used last there, and what the service proposes. */
export const inFolder = (
  l: Launch,
  found: Discovery,
  last?: WorkspaceMode,
): Launch => ({
  ...newLaunch(),
  text: l.text,
  agentId: l.agentId,
  found,
  view: "mode",
  mode:
    found.git !== "ok" || (last === "new" && found.noNew)
      ? "current"
      : (last ?? "current"),
  base: found.base ?? null,
  name: found.fresh.branch,
  subdir: found.subdir,
});

/** The same choices against what is there now: chosen branches get their new commits. Agreements start again. */
export function refreshed(l: Launch, found: Discovery): Launch {
  const now = (ref: string) => found.refs.refs.find((r) => r.ref === ref);
  const base =
    l.base?.ref === "HEAD"
      ? { ref: "HEAD", commit: found.checkouts[0]?.head ?? l.base.commit }
      : l.base && {
          ...l.base,
          commit: now(l.base.ref)?.commit ?? l.base.commit,
        };
  return {
    ...l,
    ...ids(),
    found,
    base: base ?? found.base ?? null,
    branch: (l.branch && now(l.branch.ref)) ?? null,
    name: l.name === l.found?.fresh.branch ? found.fresh.branch : l.name,
  };
}

/** The checkout the thread would share; none for a new worktree or a folder without git. */
export const checkoutOf = (l: Launch): CheckoutInfo | undefined =>
  l.mode === "new"
    ? undefined
    : l.found?.checkouts.find(
        (c) => c.root === (l.mode === "existing" ? l.root : l.found!.root),
      );

/** Where the chosen branch is checked out already: git allows it once. */
export const usedAt = (l: Launch): CheckoutInfo | undefined =>
  l.use && l.branch && !l.branch.remote
    ? l.found?.checkouts.find((c) => c.branch === l.branch!.ref)
    : undefined;

/** What still has to be chosen, in the words shown; undefined: Review can show it. */
export function missing(l: Launch): string | undefined {
  if (!l.found) return "Choose a folder.";
  if (l.mode === "existing" && !checkoutOf(l)) return "Choose a worktree.";
  if (l.mode !== "new") return;
  if (l.found.noNew) return l.found.noNew;
  if (!l.use)
    return !l.base
      ? "Choose a base."
      : l.name.trim()
        ? undefined
        : "Type a branch name.";
  if (!l.branch) return "Choose a branch.";
  const at = usedAt(l);
  if (at) return `${shortRef(l.branch.ref)} is checked out at ${at.root}.`;
  if (l.branch.remote && !l.localName.trim()) return "Type a local name.";
}

/** The remote's default branch, when there is only one it could be. */
export const defaultBranch = (found: Discovery): string | undefined => {
  const all = Object.values(found.refs.defaults);
  return all.length === 1 ? all[0] : undefined;
};
/** What the thread's committed changes are compared with at first. */
export const compareWith = (l: Launch): string | undefined =>
  l.mode === "new" && !l.use && l.base
    ? l.base.ref === "HEAD"
      ? l.base.commit
      : l.base.ref
    : l.found
      ? defaultBranch(l.found)
      : undefined;

/** What Start sends. Only for choices with nothing missing. */
export function startRequest(
  l: Launch,
  agentId: AgentId,
  groupId: string | null,
): StartRequest {
  const at = checkoutOf(l);
  const compareRef = compareWith(l);
  const branch = l.branch;
  return {
    type: "workspace-start",
    requestId: l.requestId,
    threadId: l.threadId,
    workspaceId: l.found!.fresh.workspaceId,
    path: l.found!.path,
    agentId,
    groupId,
    ...(compareRef ? { compareRef } : {}),
    choice:
      l.mode === "existing"
        ? { mode: "existing", root: l.root! }
        : l.mode === "current"
          ? { mode: "current" }
          : {
              mode: "new",
              branch: !l.use
                ? {
                    kind: "create",
                    name: l.name.trim(),
                    base: l.base!.ref,
                    commit: l.base!.commit,
                  }
                : branch!.remote
                  ? {
                      kind: "remote",
                      ref: branch!.ref,
                      commit: branch!.commit,
                      name: l.localName.trim(),
                      track: l.track,
                    }
                  : { kind: "local", ref: branch!.ref, commit: branch!.commit },
            },
    subdir: l.subdir,
    ...(at
      ? {
          seen: {
            branch: at.branch,
            head: at.head,
            print: at.changes?.print ?? "",
          },
          dirtyOk: l.dirtyOk,
          detachedOk: l.detachedOk,
        }
      : {}),
  };
}

export const shortPath = (path: string) => path.replace(homedir(), "~");
export const branchOf = (c: CheckoutInfo) =>
  c.branch
    ? shortRef(c.branch)
    : c.head
      ? `detached at ${c.head.slice(0, 7)}`
      : "no commit yet";
export const stateOf = (c: CheckoutInfo) =>
  c.changes
    ? changesText(c.changes)
    : `state unknown${c.note ? `: ${c.note}` : ""}`;
export const needsDirtyOk = (c?: CheckoutInfo) =>
  Boolean(c?.changes && isDirty(c.changes));
export const needsDetachedOk = (c?: CheckoutInfo) =>
  Boolean(c && c.branch === null);

const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
export const usersOf = (c: CheckoutInfo) =>
  [
    c.threads && plural(c.threads, "thread"),
    c.turns && `${plural(c.turns, "turn")} running`,
  ]
    .filter(Boolean)
    .join(", ");

/** How old what git has cached of a remote is, as far as habi knows. */
export function freshness(
  found: Pick<Discovery, "fetched">,
  remote: string,
): string {
  const at = found.fetched[remote];
  return at ? `last Habi fetch ${ago(at)}` : "freshness unknown";
}

export function ago(at: number): string {
  const minutes = Math.floor((Date.now() - at) / 60_000);
  return minutes < 1
    ? "just now"
    : minutes < 60
      ? `${minutes}m ago`
      : minutes < 1440
        ? `${Math.floor(minutes / 60)}h ago`
        : `${Math.floor(minutes / 1440)}d ago`;
}
