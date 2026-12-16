// The rows the sidebar draws: group headers and their threads, flattened. No React (spec section 7).
import type { AppState, Group, SidebarCursor, Thread } from "./types";

export type SidebarRow =
  | { kind: "group"; group: Group | null; count: number; running: number; waiting: number; collapsed: boolean } // null = Ungrouped
  | { kind: "thread"; thread: Thread };

/** Groups in order, then Ungrouped (always shown). A collapsed group gives only its header row,
 * which still counts its running and waiting threads, so an approval is never hidden. */
export function sidebarRows(state: AppState): SidebarRow[] {
  const rows: SidebarRow[] = [];
  const add = (group: Group | null, collapsed: boolean) => {
    const threads = state.threads.filter((t) => t.groupId === (group?.id ?? null));
    const count = (status: Thread["status"]) => threads.filter((t) => t.status === status).length;
    rows.push({ kind: "group", group, count: threads.length, running: count("running"), waiting: count("waiting"), collapsed });
    if (!collapsed) for (const thread of threads) rows.push({ kind: "thread", thread });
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
