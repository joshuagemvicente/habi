// What a terminal can ask the service about workspaces, checked as it comes in, and what it answers. No React.
import * as z from "zod/v4";
import type { WorkspaceOperation } from "../state/types";
import type { Changes } from "./worktree";
import type { Refs } from "./refs";

const id = z.string().min(1).max(100);
const text = z.string().max(4096);
const commit = z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/);

/** What the user saw of a checkout when they agreed to use it. The service compares it with what is there. */
const seen = z.object({
  branch: text.nullable(),
  head: text.nullable(),
  print: text, // Changes.print
});
const reuse = {
  subdir: text, // the folder inside the checkout; "" = its root
  seen: seen.optional(), // none only for a folder without git
  dirtyOk: z.boolean().optional(), // "Use shared dirty checkout"
  detachedOk: z.boolean().optional(),
};

const branch = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("create"), name: text, base: text, commit }),
  z.object({ kind: z.literal("local"), ref: text, commit }),
  z.object({
    kind: z.literal("remote"),
    ref: text,
    commit,
    name: text,
    track: z.boolean(),
  }),
]);
export type BranchChoice = z.infer<typeof branch>;

const choice = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("current") }),
  z.object({ mode: z.literal("existing"), root: text }),
  z.object({ mode: z.literal("new"), branch }),
]);

const start = z.object({
  type: z.literal("workspace-start"),
  requestId: id,
  threadId: id,
  workspaceId: z.string().regex(/^[a-z0-9]{12}$/), // from the discovery, so the review can show the folder
  path: text, // the folder the user chose
  agentId: id,
  groupId: id.nullable(),
  compareRef: text.optional(),
  choice,
  ...reuse,
});
export type StartRequest = z.infer<typeof start>;

export const workspaceCommand = z.discriminatedUnion("type", [
  z.object({ type: z.literal("workspace-discover"), path: text }),
  /** The full ref and commit of a base the user typed: a tag or a commit id. */
  z.object({
    type: z.literal("workspace-base"),
    path: text,
    base: text,
  }),
  start,
  z.object({
    type: z.literal("workspace-fetch"),
    requestId: id,
    path: text,
    remote: text,
  }),
  z.object({
    type: z.literal("workspace-switch"),
    requestId: id,
    workspaceId: id,
    ref: text,
    seen,
  }),
  z.object({
    type: z.literal("workspace-remove"),
    requestId: id,
    workspaceId: id,
    seen,
  }),
  z.object({ type: z.literal("workspace-operation"), requestId: id }),
  z.object({ type: z.literal("workspace-cancel"), requestId: id }),
  z.object({ type: z.literal("workspace-retry"), requestId: id }),
  /** Reads the folder again: it may be back. */
  z.object({ type: z.literal("workspace-check"), workspaceId: id }),
  /** The user saw that someone switched the branch, and goes on with it. */
  z.object({
    type: z.literal("workspace-accept"),
    workspaceId: id,
    to: text,
  }),
  /** Another checkout for an idle thread. moved: its repository's folder was moved, and this is it. */
  z.object({
    type: z.literal("workspace-reattach"),
    threadId: id,
    root: text,
    moved: z.boolean().optional(),
    ...reuse,
  }),
]);
export type WorkspaceCommand = z.infer<typeof workspaceCommand>;

/** What a terminal can offer after a refusal. */
export type WorkspaceErrorCode =
  | "invalid"
  | "stale" // it changed since the review: read it again
  | "acknowledge" // the user has to agree first
  | "subfolder"
  | "branch-in-use"
  | "collision"
  | "agent"
  | "busy"
  | "unsupported"
  | "persistence"
  | "git"
  | "conflict"; // the request id belongs to another request

export type CheckoutInfo = {
  root: string;
  kind: "primary" | "linked";
  branch: string | null;
  head: string | null;
  changes?: Changes; // none: unknown, see note
  note?: string;
  unfinished?: string; // a merge, rebase...
  unusable?: string; // why no thread can start here
  entry?: string; // why the chosen subfolder cannot be used here
  workspaceId?: string;
  owned?: boolean; // habi made it
  threads: number;
  turns: number; // running in it now
};

/** Everything New Thread and /workspace show about a folder. Read without a network and without a change. */
export type Discovery = {
  path: string; // canonical
  git: "ok" | "not-repo" | "no-git" | "bare" | "error";
  message?: string;
  subdir: string;
  root: string;
  repositoryId?: string;
  checkouts: CheckoutInfo[]; // the chosen folder's own first
  refs: Refs;
  fetched: Record<string, number>; // remote → habi's last fetch
  base?: { ref: string; commit: string; why: string };
  noNew?: string; // why habi makes no worktree here
  fresh: { workspaceId: string; branch: string; folder: string };
  observedAt: number;
};

export type WorkspaceAnswer = {
  ok: boolean;
  error?: string;
  code?: WorkspaceErrorCode;
  discovery?: Discovery;
  operation?: WorkspaceOperation;
  base?: { ref: string; commit: string };
};
