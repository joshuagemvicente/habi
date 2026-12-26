// The rows the sidebar draws: group headers and their threads, flattened. No React (spec section 7).
import { shortenMiddle, timeOfDay } from "./transcript";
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
  | { kind: "thread"; thread: Thread }
  | { kind: "more"; hidden: number }; // Show more

/** How many threads the list starts with, and how many more Show more brings. */
export const SIDEBAR_PAGE = 10;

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

/** When something last happened in a thread: the time of its last message that has one. */
export const lastActivity = (t: Thread): number | undefined => {
  const last = t.messages.findLast((m) => "at" in m);
  return last && "at" in last ? last.at : undefined;
};

/** "21:18" today, "Dec 24" this year, else "Dec 24, 2025". */
export function dayOrTime(at: number, now: number): string {
  const [then, today] = [new Date(at), new Date(now)];
  if (then.toDateString() === today.toDateString()) return timeOfDay(at);
  const sameYear = then.getFullYear() === today.getFullYear();
  return then.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

/** How long a turn has run: "12s", "2m", "1h 5m". */
export function runTime(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  return minutes < 1
    ? `${Math.max(0, Math.floor(ms / 1000))}s`
    : minutes < 60
      ? `${minutes}m`
      : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** Two names on one row, each shortened in the middle when there is no room; the first gives way down to 2/5 of it. */
export function twoNames(
  first: string,
  second: string,
  sep: string,
  room: number,
  dots = "…",
): string {
  if (!second) return shortenMiddle(first, room, dots);
  const names = room - sep.length;
  const a = shortenMiddle(
    first,
    Math.max(names - second.length, Math.floor(names * 0.4)),
    dots,
  );
  return `${a}${sep}${shortenMiddle(second, names - a.length, dots)}`;
}

/** Groups in order, then ungrouped threads without a header. A collapsed group gives only its header row,
 * which still counts its running and waiting threads, so an approval is never hidden.
 * With filter text (E-05), only threads whose title or project name contains it show, every group is
 * open, and groups with no match are hidden. Without one, only the threads used last show, and those that must not be
 * missed: the open one, pinned ones, and all that are not Ready. The Needs you tab does the same with the threads that wait for the user. */
export function sidebarRows(state: AppState): SidebarRow[] {
  const rows: SidebarRow[] = [];
  const q = state.sidebarFilter?.trim().toLowerCase();
  const project = (t: Thread) =>
    state.projects.find((p) => p.id === t.projectId)?.name ?? "";
  const needsYou = state.sidebarTab === "needs-you";
  const matches = (t: Thread) =>
    (!needsYou || threadState(t, state.threads) === "needs-you") &&
    (!q || `${t.title}\n${project(t)}`.toLowerCase().includes(q));
  const active = state.threads.find((t) => t.id === state.activeThreadId);
  const openId = active?.parentId ?? active?.id;
  const folded = new Set(
    state.groups.filter((g) => g.collapsed).map((g) => g.id),
  );
  const recent = new Set(
    state.threads
      .filter(
        (t) => !t.parentId && !(t.groupId !== null && folded.has(t.groupId)),
      )
      .sort((a, b) => (lastActivity(b) ?? 0) - (lastActivity(a) ?? 0))
      .slice(0, state.sidebarShown)
      .map((t) => t.id),
  );
  const listed = (t: Thread) =>
    Boolean(q) ||
    recent.has(t.id) ||
    t.id === openId ||
    Boolean(t.pinned) ||
    threadState(t, state.threads) !== "ready";
  let hidden = 0;
  const addThreads = (threads: Thread[]) => {
    for (const thread of threads)
      if (listed(thread)) rows.push({ kind: "thread", thread });
      else hidden++;
  };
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
      return addThreads(threads);
    }
    if ((q || needsYou) && !threads.length) return;
    if (q || needsYou) collapsed = false;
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
    addThreads(threads);
  };
  for (const group of state.groups) add(group, group.collapsed);
  add(null, state.ungroupedCollapsed);
  if (hidden) rows.push({ kind: "more", hidden });
  return rows;
}

/** The index of the cursor's row; a child gives its parent's row, a thread hidden in a collapsed group its header. -1 if none. */
export function cursorIndex(
  rows: SidebarRow[],
  cursor: SidebarCursor,
  threads: Thread[],
): number {
  if (cursor.kind === "more") return rows.length - 1; // the last row; when all threads show, the last of them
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
    : row.kind === "group"
      ? { kind: "group", groupId: row.group?.id ?? null }
      : { kind: "more" };

/** The group a new thread joins: the cursor's group, or the group of the thread under it. */
export function cursorGroup(state: AppState): string | null {
  const c = state.sidebarCursor;
  if (c.kind === "group") return c.groupId;
  if (c.kind === "more") return null;
  return state.threads.find((t) => t.id === c.threadId)?.groupId ?? null;
}
