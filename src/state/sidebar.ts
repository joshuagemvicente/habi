// The rows the sidebar draws: group headers and their threads, flattened. No React (spec section 7).
import type { AppState, Group, SidebarCursor, Thread } from "./types";

export type SidebarRow =
  | {
      kind: "group";
      group: Group | null;
      count: number;
      running: number;
      waiting: number;
      collapsed: boolean;
    } // null = Ungrouped
  | { kind: "thread"; thread: Thread };

/** What a thread's row says; the first that is true, in this order. A subagent that waits counts for its parent. */
export type ThreadState = "needs-you" | "working" | "failed" | "new" | "ready";
export const threadState = (t: Thread, threads: Thread[]): ThreadState =>
  t.status === "waiting" ||
  threads.some((c) => c.parentId === t.id && c.status === "waiting")
    ? "needs-you"
    : t.status === "running"
      ? "working"
      : t.status === "error"
        ? "failed"
        : t.unread
          ? "new"
          : "ready";

/** Groups in order, then ungrouped threads without a header. A collapsed group gives only its header row,
 * which still counts its running and waiting threads, so an approval is never hidden.
 * With filter text (E-05), only threads whose title or project name contains it show, every group is
 * open, and groups with no match are hidden. */
export function sidebarRows(state: AppState): SidebarRow[] {
  const rows: SidebarRow[] = [];
  const q = state.sidebarFilter?.trim().toLowerCase();
  const project = (t: Thread) =>
    state.projects.find((p) => p.id === t.projectId)?.name ?? "";
  const matches = (t: Thread) =>
    !q || `${t.title}\n${project(t)}`.toLowerCase().includes(q);
  const add = (group: Group | null, collapsed: boolean) => {
    const inGroup = state.threads.filter(
      (t) => t.groupId === (group?.id ?? null),
    );
    // A subagent's thread (parentId) has no row: it opens from its card in the parent (as T3 Code and OpenCode).
    const shown = inGroup.filter((t) => !t.parentId && matches(t));
    const threads = [
      ...shown.filter((t) => t.pinned),
      ...shown.filter((t) => !t.pinned),
    ]; // pinned first (SPEC-phase2 step 22)
    if (!group) {
      for (const thread of threads) rows.push({ kind: "thread", thread });
      return;
    }
    if (q && !threads.length) return;
    if (q) collapsed = false;
    // The counts take the children of the rows too, so a child that runs or waits for approval is never hidden.
    const counted = inGroup.filter((t) =>
      threads.some((row) => row.id === (t.parentId ?? t.id)),
    );
    const count = (status: Thread["status"]) =>
      counted.filter((t) => t.status === status).length;
    rows.push({
      kind: "group",
      group,
      count: threads.length,
      running: count("running"),
      waiting: count("waiting"),
      collapsed,
    });
    if (collapsed) return;
    for (const thread of threads) rows.push({ kind: "thread", thread });
  };
  for (const group of state.groups) add(group, group.collapsed);
  add(null, state.ungroupedCollapsed);
  return rows;
}

/** The index of the cursor's row; a child gives its parent's row, a thread hidden in a collapsed group its header. -1 if none. */
export function cursorIndex(
  rows: SidebarRow[],
  cursor: SidebarCursor,
  threads: Thread[],
): number {
  if (cursor.kind === "group" && cursor.groupId === null) {
    const first = rows.findIndex(
      (r) => r.kind === "thread" && r.thread.groupId === null,
    );
    return first !== -1 ? first : rows.length - 1; // no ungrouped thread: the last row, so the keys still work
  }
  const own = cursor.kind === "thread" ? cursor.threadId : undefined;
  const parentId = own && threads.find((t) => t.id === own)?.parentId;
  if (parentId) cursor = { kind: "thread", threadId: parentId };
  const at = rows.findIndex((r) =>
    cursor.kind === "thread"
      ? r.kind === "thread" && r.thread.id === cursor.threadId
      : r.kind === "group" && (r.group?.id ?? null) === cursor.groupId,
  );
  if (at !== -1 || cursor.kind !== "thread") return at;
  const groupId =
    threads.find((t) => t.id === cursor.threadId)?.groupId ?? null;
  return rows.findIndex(
    (r) => r.kind === "group" && (r.group?.id ?? null) === groupId,
  );
}

/** The cursor for a row. */
export const rowCursor = (row: SidebarRow): SidebarCursor =>
  row.kind === "thread"
    ? { kind: "thread", threadId: row.thread.id }
    : { kind: "group", groupId: row.group?.id ?? null };

/** The group a new thread joins: the cursor's group, or the group of the thread under it. */
export function cursorGroup(state: AppState): string | null {
  const c = state.sidebarCursor;
  if (c.kind === "group") return c.groupId;
  return state.threads.find((t) => t.id === c.threadId)?.groupId ?? null;
}
