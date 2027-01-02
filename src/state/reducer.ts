// Every state change of the app, as one pure function: no React, no timers, no agent (spec section 7).
import {
  fitPermission,
  permissionModes,
  type AgentEvent,
} from "../agents/types";
import { withoutBlocks } from "./image-blocks";
import { operationEnded } from "./types";
import {
  cursorGroup,
  cursorIndex,
  rowCursor,
  SIDEBAR_PAGE,
  sidebarRows,
} from "./sidebar";
import { isEmpty } from "./summary";
import { endRun, interruptTask } from "./tasks";
import type {
  Action,
  AppState,
  FocusPane,
  Message,
  SteerStatus,
  Thread,
} from "./types";

const focusOrder: FocusPane[] = ["prompt", "sidebar", "transcript"];

// A click or key that moves away from the cursor row closes its right-click menu (SPEC-v1 step 11), and ends a queue pick.
const closesMenu = new Set<Action["type"]>([
  "route",
  "focus-cycle",
  "thread-select",
  "sidebar-move",
  "sidebar-cursor",
  "group-toggle",
  "filter",
  "sidebar-tab",
  "sidebar-more",
]);

const KEPT_OPERATIONS = 50; // ended ones a terminal still sees

/** The list with these put in by id: in place when known, else at the end. */
function put<T extends { id: string }>(list: T[], items: T[] = []): T[] {
  if (!items.length) return list;
  const next = [...list];
  for (const item of items) {
    const at = next.findIndex((x) => x.id === item.id);
    if (at < 0) next.push(item);
    else next[at] = item;
  }
  return next;
}

export function reducer(state: AppState, action: Action): AppState {
  const next = apply(state, action);
  const leaves =
    closesMenu.has(action.type) ||
    (action.type === "focus" && action.pane !== state.focus);
  return (next.sidebarMenu || next.queuePick !== null) && leaves
    ? { ...next, sidebarMenu: null, queuePick: null }
    : next;
}

function apply(state: AppState, action: Action): AppState {
  switch (action.type) {
    case "route":
      return { ...state, route: action.route };
    case "focus":
      return { ...state, focus: action.pane };
    case "focus-cycle": {
      const skip = action.skipSidebar ?? !state.settings.sidebarOpen;
      const order: FocusPane[] = [
        ...(skip ? (["prompt", "transcript"] as FocusPane[]) : focusOrder),
        ...(action.diffPane ? ["diff" as const] : []),
        ...(action.tasks ? ["tasks" as const] : []),
      ];
      const at = order.indexOf(state.focus);
      const next =
        at === -1
          ? order[0]!
          : order[(at + action.dir + order.length) % order.length]!;
      return { ...state, focus: next };
    }
    case "thread-select":
      return select(state, action.threadId);
    case "sidebar-move": {
      const rows = sidebarRows(state);
      const at = cursorIndex(rows, state.sidebarCursor, state.threads);
      const row = rows[Math.min(rows.length - 1, Math.max(0, at + action.dir))];
      if (!row) return state;
      return row.kind === "thread"
        ? select(state, row.thread.id)
        : { ...state, sidebarCursor: rowCursor(row) };
    }
    case "sidebar-cursor":
      return { ...state, sidebarCursor: action.cursor };
    case "sidebar-tab":
      return {
        ...state,
        sidebarTab:
          action.tab ?? (state.sidebarTab === "all" ? "needs-you" : "all"),
      };
    case "sidebar-more":
      return { ...state, sidebarShown: state.sidebarShown + SIDEBAR_PAGE };
    case "filter":
      return { ...state, sidebarFilter: action.text };
    case "sidebar-menu":
      return { ...state, sidebarMenu: action.at };
    case "queue-pick":
      return { ...state, queuePick: action.index };
    case "capabilities":
      return { ...state, capabilities: action.capabilities };
    case "group-create": {
      const name = action.name.trim();
      if (!name) return state;
      const group = { id: action.id, name, collapsed: false };
      return {
        ...state,
        groups: [...state.groups, group],
        sidebarCursor: { kind: "group", groupId: group.id },
      };
    }
    case "group-rename": {
      const name = action.name.trim();
      if (!name) return state;
      return {
        ...state,
        groups: state.groups.map((g) =>
          g.id === action.groupId ? { ...g, name } : g,
        ),
      };
    }
    case "group-delete": {
      const onIt =
        state.sidebarCursor.kind === "group" &&
        state.sidebarCursor.groupId === action.groupId;
      return {
        ...state,
        groups: state.groups.filter((g) => g.id !== action.groupId),
        threads: state.threads.map((t) =>
          t.groupId === action.groupId ? { ...t, groupId: null } : t,
        ),
        sidebarCursor: onIt
          ? { kind: "group", groupId: null }
          : state.sidebarCursor,
      };
    }
    case "group-toggle": {
      // A filter and the Needs you tab show every group open; a fold now would show only after they close.
      if (state.sidebarFilter?.trim() || state.sidebarTab === "needs-you")
        return state;
      const cursor = { kind: "group", groupId: action.groupId } as const;
      if (action.groupId === null)
        return {
          ...state,
          ungroupedCollapsed: action.collapsed ?? !state.ungroupedCollapsed,
          sidebarCursor: cursor,
        };
      const groups = state.groups.map((g) =>
        g.id === action.groupId
          ? { ...g, collapsed: action.collapsed ?? !g.collapsed }
          : g,
      );
      return { ...state, groups, sidebarCursor: cursor };
    }
    case "thread-move": {
      const moved = update(state, action.threadId, (t) => ({
        ...t,
        groupId: action.groupId,
      }));
      return expand(moved, action.groupId);
    }
    case "thread-rename": {
      const title = action.title.trim().slice(0, 40); // the auto-title's limit: longer titles hide the pane title
      if (!title) return state;
      return update(state, action.threadId, (t) => ({ ...t, title }));
    }
    case "thread-delete": {
      const gone = state.threads.find((t) => t.id === action.threadId);
      if (!gone) return state;
      // Its children go with it (SPEC-v2 section 7).
      const doomed = new Set([
        gone.id,
        ...state.threads.filter((t) => t.parentId === gone.id).map((t) => t.id),
      ]);
      const visible = sidebarRows(state).flatMap((r) =>
        r.kind === "thread" &&
        (r.thread.id === gone.id || !doomed.has(r.thread.id))
          ? [r.thread.id]
          : [],
      );
      const at = visible.indexOf(gone.id);
      const queues = Object.fromEntries(
        Object.entries(state.queues).filter(([id]) => !doomed.has(id)),
      );
      let next: AppState = {
        ...state,
        threads: state.threads.filter((t) => !doomed.has(t.id)),
        queues,
      };
      // A thread in a collapsed group is not visible, but it is still better than no active thread.
      const fallback = next.threads[0];
      const neighbour =
        visible[at + 1] ??
        (at > 0 ? visible[at - 1] : undefined) ??
        fallback?.id ??
        null;
      if (neighbour === fallback?.id && fallback)
        next = expand(next, fallback.groupId);
      if (state.activeThreadId && doomed.has(state.activeThreadId))
        next = neighbour
          ? select(next, neighbour)
          : { ...next, activeThreadId: null };
      const onIt =
        next.sidebarCursor.kind === "thread" &&
        doomed.has(next.sidebarCursor.threadId);
      if (onIt)
        next = {
          ...next,
          sidebarCursor: neighbour
            ? { kind: "thread", threadId: neighbour }
            : { kind: "group", groupId: gone.groupId },
        };
      return next;
    }
    case "workspace-put": {
      const operations = put(state.operations, action.operations);
      const ended = operations.filter(operationEnded);
      const old = new Set(
        ended.slice(0, Math.max(0, ended.length - KEPT_OPERATIONS)),
      );
      const attach = new Map(action.attach?.map((a) => [a.threadId, a]));
      const known = state.threads.some((t) => t.id === action.thread?.id);
      const threads = attach.size
        ? state.threads.map((t) => {
            const to = attach.get(t.id);
            if (!to) return t;
            const at = { ...t, workspaceId: to.workspaceId, subdir: to.subdir };
            if (!to.move) return at;
            // Another folder: the agent starts a new session and is told the conversation so far.
            return {
              ...at,
              ...(t.task ? { task: { ...t.task, worktree: undefined } } : {}),
              sessionId: undefined,
              agentSessions: undefined,
              handoffFrom: isEmpty(t) ? undefined : 0,
              pull: undefined,
            };
          })
        : state.threads;
      return {
        ...state,
        repositories: put(state.repositories, action.repositories),
        workspaces: put(state.workspaces, action.workspaces),
        operations: operations.filter((o) => !old.has(o)),
        overlapWarnings: action.overlapWarnings ?? state.overlapWarnings,
        projects: put(state.projects, action.projects),
        threads:
          action.thread && !known ? [...threads, action.thread] : threads,
      };
    }
    case "checkout-wait":
      return update(state, action.threadId, (t) => ({
        ...t,
        waitingCheckout: action.on || undefined,
      }));
    case "thread-context":
      return update(state, action.threadId, (t) => ({
        ...t,
        compareRef: action.compareRef ?? t.compareRef,
        pull: action.pull ?? t.pull,
      }));
    case "project-add":
      return { ...state, projects: [...state.projects, action.project] };
    case "thread-create": {
      const thread: Thread = {
        id: action.id,
        title: "New thread",
        agentId: action.agentId,
        projectId: action.projectId,
        ...(action.workspaceId
          ? { workspaceId: action.workspaceId, subdir: action.subdir }
          : {}),
        status: "idle",
        messages: [],
        approval: null,
        unread: false,
        turnStartedAt: null,
        permission: fitPermission(
          state.settings.defaultPermission,
          action.allowed,
        ),
        plan: state.settings.defaultPlan,
        groupId: cursorGroup(state),
      };
      const next: AppState = {
        ...state,
        threads: [...state.threads, thread],
        focus: "prompt",
        route: { name: "main" },
        sidebarTab: "all",
        sidebarFilter: null,
      }; // the tab or a filter could hide it
      return select(expand(next, thread.groupId), thread.id);
    }
    case "permission-cycle":
      return update(state, action.threadId, (t) => {
        const list = action.allowed
          ? permissionModes.filter((m) => action.allowed!.includes(m.id))
          : permissionModes;
        if (list.length === 0) return t;
        const current = fitPermission(t.permission, action.allowed);
        const at = list.findIndex((m) => m.id === current);
        return {
          ...t,
          permission: list[(at + 1) % list.length]!.id,
        };
      });
    case "plan-toggle":
      return update(state, action.threadId, (t) => ({ ...t, plan: !t.plan }));
    case "task-start": {
      const card: Message = { role: "task", threadId: action.thread.id };
      return {
        ...state,
        repositories: put(state.repositories, action.repositories),
        workspaces: put(state.workspaces, action.workspaces),
        threads: [
          ...state.threads.map((t) =>
            t.id === action.thread.parentId ? add(t, action.at, card) : t,
          ),
          action.thread,
        ],
      };
    }
    case "task-end":
      return update(state, action.threadId, (t) =>
        t.task
          ? { ...t, task: endRun(t.task, action.status, action.result) }
          : t,
      );
    case "task-update":
      return update(state, action.threadId, (t) => ({
        ...t,
        task: action.task,
        permission: action.permission ?? t.permission,
        plan: action.plan ?? t.plan,
      }));
    case "thread-agent":
      return update(state, action.threadId, (t) => {
        if (
          t.agentId === action.agentId ||
          t.status === "running" ||
          t.status === "waiting"
        )
          return t;
        const { [action.agentId]: back, ...others } = t.agentSessions ?? {};
        // An agent knows what reached it: all messages, or with a handoff still pending only those before it.
        // A target without a session knows nothing, so it gets the whole history (audit finding 1).
        const seen = t.handoffFrom ?? t.messages.length;
        return {
          ...t,
          agentId: action.agentId,
          model: action.model,
          permission: fitPermission(t.permission, action.allowed),
          sessionId: back?.sessionId,
          handoffFrom: back?.sessionId ? back.seen : 0,
          agentSessions: {
            ...others,
            [t.agentId]: { sessionId: t.sessionId, seen },
          },
          messages: [
            ...t.messages,
            {
              role: "notice",
              text: `Switched agent: ${action.from} -> ${action.to}`,
            },
          ],
        };
      });
    case "undo": {
      const groups = [...state.groups];
      for (const { group, at } of action.groups ?? [])
        if (!groups.some((g) => g.id === group.id)) groups.splice(at, 0, group);
      const known = (id: string | null) =>
        id === null || groups.some((g) => g.id === id);
      const threads = state.threads.map((t) => {
        const move = action.moves?.find((m) => m.threadId === t.id);
        return move && t.groupId === move.to && known(move.from)
          ? { ...t, groupId: move.from }
          : t;
      });
      const queues = { ...state.queues };
      for (const { thread, at, queue } of action.threads ?? []) {
        if (threads.some((t) => t.id === thread.id)) continue;
        const groupId = known(thread.groupId) ? thread.groupId : null;
        // Its turn was stopped by the delete, and no scheduler knows it any more.
        const task = thread.task && interruptTask(thread.task);
        threads.splice(at, 0, { ...thread, groupId, ...(task && { task }) });
        if (queue) queues[thread.id] = queue;
      }
      return { ...state, groups, threads, queues };
    }
    case "thread-pin":
      return update(state, action.threadId, (t) => ({
        ...t,
        pinned: !t.pinned,
      }));
    case "handoff-sent":
      return update(state, action.threadId, (t) => ({
        ...t,
        handoffFrom: undefined,
      }));
    case "thread-model":
      return update(state, action.threadId, (t) => ({
        ...t,
        model: action.model,
      }));
    case "thread-effort":
      return update(state, action.threadId, (t) => ({
        ...t,
        effort: action.effort,
      }));
    case "user-message":
      return update(state, action.threadId, (t) => {
        if (
          (!action.text.trim() && !action.images?.length) ||
          t.status === "running" ||
          t.status === "waiting"
        )
          return t;
        return {
          ...t,
          // A new thread is named after its first prompt (spec section 4).
          title:
            isEmpty(t) &&
            t.title === "New thread" &&
            withoutBlocks(action.text, action.images).trim()
              ? withoutBlocks(action.text, action.images).slice(0, 40)
              : t.title, // a renamed thread keeps its name
          status: "running",
          turnStartedAt: action.at,
          messages: [
            ...t.messages,
            {
              role: "user",
              ...(action.id ? { id: action.id } : {}),
              text: action.text,
              at: action.at,
              ...(action.images?.length ? { images: action.images } : {}),
            },
          ],
        };
      });
    case "user-steer":
      return update(state, action.threadId, (t) =>
        t.status === "running" || t.status === "waiting"
          ? {
              ...t,
              steers: [
                ...(t.steers ?? []),
                { text: action.text, at: action.at },
              ],
            }
          : t,
      );
    case "settings":
      return { ...state, settings: action.settings };
    case "approval-resolved":
      return update(state, action.threadId, (t) => ({
        ...t,
        approval: null,
        status: t.status === "waiting" ? "running" : t.status,
      }));
    case "queue-add": {
      if (!action.text.trim() && !action.images?.length) return state;
      const prompt = action.images?.length
        ? { text: action.text, images: action.images }
        : action.text;
      const waiting = state.queues[action.threadId] ?? [];
      return {
        ...state,
        queues: {
          ...state.queues,
          [action.threadId]: action.front
            ? [prompt, ...waiting]
            : [...waiting, prompt],
        },
      };
    }
    case "queue-remove": {
      const queue = (state.queues[action.threadId] ?? []).filter(
        (_, i) => i !== action.index,
      );
      // The pick stays on a row: the one that took the removed row's place, else the last; none when the queue is empty.
      const pick =
        action.threadId !== state.activeThreadId || state.queuePick === null
          ? state.queuePick
          : queue.length
            ? Math.min(state.queuePick, queue.length - 1)
            : null;
      return {
        ...state,
        queues: { ...state.queues, [action.threadId]: queue },
        queuePick: pick,
      };
    }
    case "agent-events": {
      const next = update(state, action.threadId, (t) =>
        action.events.reduce((t, e) => applyEvent(t, e, action.at), t),
      );
      if (action.threadId === state.activeThreadId) return next;
      return update(next, action.threadId, (t) => ({ ...t, unread: true }));
    }
  }
}

/** Makes a thread active, puts the sidebar cursor on it and clears its unread mark. */
function select(state: AppState, threadId: string): AppState {
  const next = update(state, threadId, (t) => ({ ...t, unread: false }));
  return {
    ...next,
    activeThreadId: threadId,
    sidebarCursor: { kind: "thread", threadId },
  };
}

/** Opens a group, so a thread just put in it is visible. */
function expand(state: AppState, groupId: string | null): AppState {
  if (groupId === null) return { ...state, ungroupedCollapsed: false };
  return {
    ...state,
    groups: state.groups.map((g) =>
      g.id === groupId ? { ...g, collapsed: false } : g,
    ),
  };
}

function update(
  state: AppState,
  threadId: string,
  change: (t: Thread) => Thread,
): AppState {
  return {
    ...state,
    threads: state.threads.map((t) => (t.id === threadId ? change(t) : t)),
  };
}

/** Applies one agent event to a thread (the rules in spec section 7). */
function applyEvent(t: Thread, event: AgentEvent, at: number): Thread {
  const last = t.messages.at(-1);
  switch (event.type) {
    case "text":
      if (last?.role === "agent" && last.streaming)
        return withLast(t, { ...last, text: last.text + event.delta });
      return add(t, at, {
        role: "agent",
        text: event.delta,
        streaming: true,
        at,
      });
    case "thought":
      if (last?.role === "thought" && last.streaming)
        return withLast(t, { ...last, text: last.text + event.delta });
      return add(t, at, {
        role: "thought",
        text: event.delta,
        streaming: true,
        at,
        ms: null,
      });
    case "image":
      return add(t, at, { role: "image", image: event.image });
    case "tool-call": {
      if (
        event.call.status === "done" ||
        event.call.status === "failed" ||
        event.call.status === "rejected"
      )
        t = settleSteers(t, "read", at);
      const i = t.messages.findIndex(
        (m) => m.role === "tool" && m.call.id === event.call.id,
      );
      if (i === -1) return add(t, at, { role: "tool", call: event.call });
      return {
        ...t,
        messages: t.messages.with(i, { role: "tool", call: event.call }),
      };
    }
    case "plan": {
      // The plan is sent whole each time: replace this turn's plan, if it has one.
      const turnStart = t.messages.findLastIndex((m) => m.role === "user");
      const i = t.messages.findLastIndex((m) => m.role === "plan");
      if (i > turnStart)
        return {
          ...t,
          messages: t.messages.with(i, {
            role: "plan",
            entries: event.entries,
          }),
        };
      return add(t, at, { role: "plan", entries: event.entries });
    }
    case "mode":
      return {
        ...t,
        permission: event.permission ?? t.permission,
        plan: event.plan,
      };
    case "session":
      return { ...t, sessionId: event.sessionId };
    case "model":
      return { ...t, model: event.model };
    case "usage":
      return {
        ...t,
        usage: {
          used: event.used,
          size: event.size,
          ...(event.cost !== undefined ? { cost: event.cost } : {}),
        },
      };
    case "notice":
      return add(t, at, { role: "notice", text: event.text });
    case "resuming":
      return { ...t, resuming: event.on || undefined };
    case "context-sent": // the store clears the pending handoff (handoff-sent)
      return t;
    case "user": // a replay sends a message in chunks
      if (last?.role === "user")
        return withLast(t, { ...last, text: last.text + event.text });
      return add(t, at, { role: "user", text: event.text, at });
    case "approval-request":
      return {
        ...t,
        messages: endStreaming(t.messages, at),
        approval: event.request,
        status: "waiting",
      };
    case "done":
      return endTurn(t, at, event.reason, []);
    case "error":
      return endTurn(t, at, "error", [{ role: "error", text: event.message }]);
  }
}

const withLast = (t: Thread, m: Message): Thread => ({
  ...t,
  messages: t.messages.with(-1, m),
});

/** Adds a message after ending the one that streams. */
const add = (t: Thread, at: number, m: Message): Thread => ({
  ...t,
  messages: [...endStreaming(t.messages, at), m],
});

/** A streaming reply or thought ends when anything else arrives; a thought then gets its duration. */
function endStreaming(messages: Message[], at: number): Message[] {
  const last = messages.at(-1);
  if (last?.role === "agent" && last.streaming)
    return messages.with(-1, { ...last, streaming: false });
  if (last?.role === "thought" && last.streaming)
    return messages.with(-1, { ...last, streaming: false, ms: at - last.at });
  return messages;
}

/** Waiting steers move into the transcript, read or unread (the guess in SteerStatus). The same thread when none waits. */
function settleSteers(t: Thread, to: SteerStatus, at: number): Thread {
  if (!t.steers?.length) return t;
  const moved = t.steers.map((s): Message => ({
    role: "user",
    text: s.text,
    at: s.at,
    steer: to,
  }));
  return {
    ...t,
    steers: undefined,
    messages: [...endStreaming(t.messages, at), ...moved],
  };
}

/** Ends the turn. Tool calls still pending or running become failed, so no spinner outlives the turn (from T3 Code). */
function endTurn(
  t: Thread,
  at: number,
  reason: "end" | "cancelled" | "error",
  extra: Message[],
): Thread {
  const settled = endStreaming(
    settleSteers(t, reason === "end" ? "read" : "unread", at).messages,
    at,
  ).map((m): Message =>
    m.role === "tool" &&
    (m.call.status === "pending" || m.call.status === "running")
      ? { ...m, call: { ...m.call, status: "failed" } }
      : m,
  );
  const footer: Message = {
    role: "turn-end",
    reason,
    ms: at - (t.turnStartedAt ?? at),
  };
  return {
    ...t,
    messages: [...settled, ...extra, footer],
    steers: undefined,
    resuming: undefined,
    status: reason === "error" ? "error" : "idle",
    approval: null,
    turnStartedAt: null,
  };
}
