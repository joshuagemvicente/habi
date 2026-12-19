// The rows the sidebar draws: group headers and their threads, flattened. No React (spec section 7).
import type { AppState, Group, SidebarCursor, Thread } from "./types";

export type SidebarRow =
  | { kind: "group"; group: Group | null; count: number; running: number; waiting: number; collapsed: boolean } // null = Ungrouped
  | { kind: "thread"; thread: Thread; child?: boolean }; // child: drawn under its parent (SPEC-v2 step 9)

/** Groups in order, then Ungrouped (always shown). A collapsed group gives only its header row,
 * which still counts its running and waiting threads, so an approval is never hidden.
 * With filter text (E-05), only threads whose title or project name contains it show, every group is
 * open, and groups with no match are hidden. */
export function sidebarRows(state: AppState): SidebarRow[] {
  const rows: SidebarRow[] = [];
  const q = state.sidebarFilter?.trim().toLowerCase();
  const project = (t: Thread) => state.projects.find((p) => p.id === t.projectId)?.name ?? "";
  const matches = (t: Thread) => !q || `${t.title}\n${project(t)}`.toLowerCase().includes(q);
  const add = (group: Group | null, collapsed: boolean) => {
    const threads = state.threads.filter((t) => t.groupId === (group?.id ?? null) && matches(t));
    if (q && !threads.length) return;
    if (q) collapsed = false;
    const count = (status: Thread["status"]) => threads.filter((t) => t.status === status).length;
    rows.push({ kind: "group", group, count: threads.length, running: count("running"), waiting: count("waiting"), collapsed });
    if (collapsed) return;
    // A child follows its parent; a child whose parent is not in this list (moved, or filtered out) stands alone.
    const listed = new Set(threads.map((t) => t.id));
    for (const thread of threads.filter((t) => !t.parentId || !listed.has(t.parentId))) {
      rows.push({ kind: "thread", thread });
      for (const child of threads.filter((t) => t.parentId === thread.id)) rows.push({ kind: "thread", thread: child, child: true });
    }
  };
  for (const group of state.groups) add(group, group.collapsed);
  add(null, state.ungroupedCollapsed);
  return rows;
}

/** The index of the cursor's row; a thread hidden in a collapsed group gives its header. -1 if none. */
export function cursorIndex(rows: SidebarRow[], cursor: SidebarCursor, threads: Thread[]): number {
  const at = rows.findIndex((r) =>
    cursor.kind === "thread"
      ? r.kind === "thread" && r.thread.id === cursor.threadId
      : r.kind === "group" && (r.group?.id ?? null) === cursor.groupId,
  );
  if (at !== -1 || cursor.kind !== "thread") return at;
  const groupId = threads.find((t) => t.id === cursor.threadId)?.groupId ?? null;
  return rows.findIndex((r) => r.kind === "group" && (r.group?.id ?? null) === groupId);
}

/** The cursor for a row. */
export const rowCursor = (row: SidebarRow): SidebarCursor =>
  row.kind === "thread" ? { kind: "thread", threadId: row.thread.id } : { kind: "group", groupId: row.group?.id ?? null };

/** The group a new thread joins: the cursor's group, or the group of the thread under it. */
export function cursorGroup(state: AppState): string | null {
  const c = state.sidebarCursor;
  if (c.kind === "group") return c.groupId;
  return state.threads.find((t) => t.id === c.threadId)?.groupId ?? null;
}
