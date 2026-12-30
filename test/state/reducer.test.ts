import { handoffText } from "../../src/state/handoff";
import { describe, expect, test } from "bun:test";
import { createFakeAgent } from "../fixtures/fake-agent";
import type { AgentEvent, ToolCall } from "../../src/agents/types";
import { reducer } from "../../src/state/reducer";
import { defaultSettings } from "../../src/core/settings";
import { cursorIndex, sidebarRows } from "../../src/state/sidebar";
import type { AppState, Thread } from "../../src/state/types";

const thread = (id: string, extra: Partial<Thread> = {}): Thread => ({
  id,
  title: "New thread",
  agentId: "fake",
  projectId: "p1",
  groupId: null,
  status: "idle",
  messages: [],
  approval: null,
  unread: false,
  turnStartedAt: null,
  permission: "supervised",
  plan: false,
  ...extra,
});

const start = (): AppState => ({
  projects: [{ id: "p1", name: "habi", path: "/tmp/habi" }],
  repositories: [],
  workspaces: [],
  operations: [],
  threads: [thread("t1"), thread("t2")],
  activeThreadId: "t1",
  route: { name: "main" },
  focus: "prompt",
  settings: defaultSettings,
  groups: [],
  ungroupedCollapsed: false,
  sidebarCursor: { kind: "thread", threadId: "t1" },
  sidebarTab: "all",
  sidebarShown: 10,
  sidebarFilter: null,
  sidebarMenu: null,
  queuePick: null,
  queues: {},
  capabilities: null,
});

/** A thread t1 with a running turn that started at 1000. */
const running = () =>
  reducer(start(), {
    type: "user-message",
    threadId: "t1",
    text: "add dark mode",
    at: 1000,
  });
const events = (
  state: AppState,
  list: AgentEvent[],
  at = 2000,
  threadId = "t1",
) => reducer(state, { type: "agent-events", threadId, events: list, at });
const t1 = (state: AppState) => state.threads.find((t) => t.id === "t1")!;
const call = (status: ToolCall["status"]): ToolCall => ({
  id: "c1",
  title: "src/a.ts",
  kind: "edit",
  status,
});

describe("navigation", () => {
  test("focus-cycle goes forward and back with wrap-around", () => {
    const s = reducer(start(), { type: "focus-cycle", dir: 1 });
    expect(s.focus).toBe("sidebar");
    expect(reducer(start(), { type: "focus-cycle", dir: -1 }).focus).toBe(
      "transcript",
    );
  });

  test("focus-cycle: an open git diff pane comes last, after the transcript (SPEC-phase2 step 27)", () => {
    const at = (focus: "transcript" | "diff", dir: 1 | -1) =>
      reducer(
        { ...start(), focus },
        { type: "focus-cycle", dir, diffPane: true },
      ).focus;
    expect(at("transcript", 1)).toBe("diff");
    expect(at("diff", 1)).toBe("prompt");
    expect(at("diff", -1)).toBe("transcript");
  });

  test("focus-cycle skips sidebar when sidebarOpen is false (SPEC-phase2 step 26)", () => {
    const closed = {
      ...start(),
      settings: { ...defaultSettings, sidebarOpen: false },
    };
    expect(reducer(closed, { type: "focus-cycle", dir: 1 }).focus).toBe(
      "transcript",
    );
    expect(
      reducer(
        { ...closed, focus: "transcript" },
        { type: "focus-cycle", dir: 1 },
      ).focus,
    ).toBe("prompt");
    expect(reducer(closed, { type: "focus-cycle", dir: -1 }).focus).toBe(
      "transcript",
    );
  });

  test("thread-select makes it active and clears unread", () => {
    const s = reducer(
      { ...start(), threads: [thread("t1"), thread("t2", { unread: true })] },
      { type: "thread-select", threadId: "t2" },
    );
    expect(s.activeThreadId).toBe("t2");
    expect(s.threads[1]!.unread).toBe(false);
  });

  test("thread-create adds an active thread, focuses the prompt and goes to main", () => {
    const s = reducer(
      { ...start(), route: { name: "new-thread" }, focus: "sidebar" },
      { type: "thread-create", id: "t3", projectId: "p1", agentId: "fake" },
    );
    expect(s.threads.at(-1)).toMatchObject({
      id: "t3",
      title: "New thread",
      status: "idle",
      permission: "supervised",
    });
    expect([s.activeThreadId, s.focus, s.route.name]).toEqual([
      "t3",
      "prompt",
      "main",
    ]);
  });

  test("permission-cycle goes through the modes and wraps", () => {
    let s = start();
    const seen = [];
    for (let i = 0; i < 4; i++)
      seen.push(
        t1((s = reducer(s, { type: "permission-cycle", threadId: "t1" })))
          .permission,
      );
    expect(seen).toEqual(["auto-edits", "auto", "full", "supervised"]);
  });
});

test("thread-create takes permission and plan mode from the settings; settings replaces them", () => {
  const settings = {
    ...defaultSettings,
    defaultPermission: "full" as const,
    defaultPlan: true,
  };
  const s = reducer(start(), { type: "settings", settings });
  expect(s.settings).toEqual(settings);
  const created = reducer(s, {
    type: "thread-create",
    id: "t3",
    projectId: "p1",
    agentId: "fake",
  });
  expect(created.threads.at(-1)).toMatchObject({
    permission: "full",
    plan: true,
  });
});

test("plan-toggle flips plan mode for one thread", () => {
  const s = reducer(start(), { type: "plan-toggle", threadId: "t1" });
  expect([t1(s).plan, s.threads[1]!.plan]).toEqual([true, false]);
  expect(t1(reducer(s, { type: "plan-toggle", threadId: "t1" })).plan).toBe(
    false,
  );
});

describe("user-message", () => {
  test("adds the prompt, sets running, the start time and the title", () => {
    const t = t1(running());
    expect(t).toMatchObject({
      status: "running",
      turnStartedAt: 1000,
      title: "add dark mode",
    });
    expect(t.messages).toEqual([
      { role: "user", text: "add dark mode", at: 1000 },
    ]);
  });

  test("keeps the title after the first prompt, cuts it at 40 characters", () => {
    const long = reducer(start(), {
      type: "user-message",
      threadId: "t1",
      text: "x".repeat(50),
      at: 1,
    });
    expect(t1(long).title).toHaveLength(40);
    const second = reducer(events(long, [{ type: "done", reason: "end" }]), {
      type: "user-message",
      threadId: "t1",
      text: "again",
      at: 3,
    });
    expect(t1(second).title).toBe("x".repeat(40));
  });

  test("is ignored while a turn runs or for blank text", () => {
    const s = running();
    expect(
      reducer(s, {
        type: "user-message",
        threadId: "t1",
        text: "more",
        at: 1500,
      }),
    ).toEqual(s);
    expect(
      reducer(start(), {
        type: "user-message",
        threadId: "t1",
        text: "  ",
        at: 1,
      }),
    ).toEqual(start());
  });
});

describe("agent-events", () => {
  test("text deltas append to one streaming reply", () => {
    const s = events(running(), [
      { type: "text", delta: "Hello" },
      { type: "text", delta: " there" },
    ]);
    expect(t1(s).messages.at(-1)).toEqual({
      role: "agent",
      text: "Hello there",
      streaming: true,
      at: 2000,
    });
  });

  test("text after a thought ends the thought and gives it a duration", () => {
    let s = events(running(), [{ type: "thought", delta: "hmm" }], 2000);
    s = events(s, [{ type: "text", delta: "Hi" }], 2500);
    expect(t1(s).messages.slice(1)).toEqual([
      { role: "thought", text: "hmm", streaming: false, at: 2000, ms: 500 },
      { role: "agent", text: "Hi", streaming: true, at: 2500 },
    ]);
  });

  test("a tool call ends the reply; the same id replaces its row", () => {
    const s = events(running(), [
      { type: "text", delta: "Editing" },
      { type: "tool-call", call: call("running") },
      { type: "tool-call", call: { ...call("done"), summary: "+2 -0" } },
    ]);
    const m = t1(s).messages;
    expect(m[1]).toMatchObject({ role: "agent", streaming: false });
    expect(m.filter((x) => x.role === "tool")).toEqual([
      { role: "tool", call: { ...call("done"), summary: "+2 -0" } },
    ]);
  });

  test("a new plan in the same turn replaces the old one; a new turn adds one", () => {
    const plan = (text: string): AgentEvent => ({
      type: "plan",
      entries: [{ text, status: "pending" }],
    });
    let s = events(running(), [
      plan("a"),
      { type: "text", delta: "x" },
      plan("b"),
    ]);
    expect(t1(s).messages.filter((m) => m.role === "plan")).toEqual([
      { role: "plan", entries: [{ text: "b", status: "pending" }] },
    ]);
    s = events(s, [{ type: "done", reason: "end" }]);
    s = reducer(s, {
      type: "user-message",
      threadId: "t1",
      text: "next",
      at: 3000,
    });
    s = events(s, [plan("c")], 3100);
    expect(t1(s).messages.filter((m) => m.role === "plan")).toHaveLength(2);
  });

  test("a mode event sets the thread's permission and plan; plan alone keeps the permission", () => {
    let s = events(running(), [
      { type: "mode", permission: "auto-edits", plan: false },
    ]);
    expect(t1(s)).toMatchObject({ permission: "auto-edits", plan: false });
    s = events(s, [{ type: "mode", plan: true }]);
    expect(t1(s)).toMatchObject({ permission: "auto-edits", plan: true });
  });

  test("approval-request sets waiting; approval-resolved goes back to running", () => {
    const request = { id: "a1", toolCallId: "c1", title: "Edit", options: [] };
    const s = events(running(), [{ type: "approval-request", request }]);
    expect(t1(s)).toMatchObject({ status: "waiting", approval: request });
    expect(
      t1(reducer(s, { type: "approval-resolved", threadId: "t1" })),
    ).toMatchObject({ status: "running", approval: null });
  });

  test("done ends the turn: footer with duration, idle, open tool calls fail", () => {
    const s = events(
      running(),
      [
        { type: "tool-call", call: call("running") },
        { type: "done", reason: "cancelled" },
      ],
      4000,
    );
    const t = t1(s);
    expect(t).toMatchObject({
      status: "idle",
      turnStartedAt: null,
      approval: null,
    });
    expect(t.messages.at(-2)).toEqual({ role: "tool", call: call("failed") });
    expect(t.messages.at(-1)).toEqual({
      role: "turn-end",
      reason: "cancelled",
      ms: 3000,
    });
  });

  test("error adds the error line and an error footer, status error", () => {
    const t = t1(
      events(
        running(),
        [
          { type: "text", delta: "Let me" },
          { type: "error", message: "boom", kind: "other" },
        ],
        1500,
      ),
    );
    expect(t.status).toBe("error");
    expect(t.messages.slice(-2)).toEqual([
      { role: "error", text: "boom" },
      { role: "turn-end", reason: "error", ms: 500 },
    ]);
    expect(t.messages[1]).toMatchObject({ role: "agent", streaming: false });
  });

  test("a session event stores the session id; a notice is a line that does not end the turn", () => {
    const t = t1(
      events(running(), [
        { type: "notice", text: "new session" },
        { type: "session", sessionId: "s1" },
      ]),
    );
    expect(t).toMatchObject({ sessionId: "s1", status: "running" });
    expect(t.messages.at(-1)).toEqual({ role: "notice", text: "new session" });
  });

  test("SPEC-v2 step 3: a model event and the user's pick set the thread's model", () => {
    expect(t1(events(running(), [{ type: "model", model: "m1" }])).model).toBe(
      "m1",
    );
    expect(
      t1(
        reducer(start(), { type: "thread-model", threadId: "t1", model: "m2" }),
      ).model,
    ).toBe("m2");
  });

  test("SPEC-v2 step 6: task-start adds a child without selecting it; task-end sets its status and result", () => {
    const child = {
      ...t1(start()),
      id: "c1",
      parentId: "t1",
      task: { title: "x", mode: "review" as const, status: "running" as const },
    };
    const s = reducer(start(), { type: "task-start", thread: child, at: 5 });
    expect(s.activeThreadId).toBe(start().activeThreadId);
    expect(s.threads.at(-1)!.id).toBe("c1");
    expect(s.threads.find((t) => t.id === "t1")!.messages.at(-1)).toEqual({
      role: "task",
      threadId: "c1",
    }); // step 9: the card
    const ended = reducer(s, {
      type: "task-end",
      threadId: "c1",
      status: "done",
      result: "ok",
    });
    expect(ended.threads.at(-1)!.task).toEqual({
      title: "x",
      mode: "review",
      status: "done",
      result: "ok",
    });
    expect(
      reducer(ended, {
        type: "task-end",
        threadId: "t1",
        status: "done",
        result: "ok",
      }).threads[0]!.task,
    ).toBeUndefined(); // not a child
  });

  test("events on a thread that is not active mark it unread", () => {
    const s = events(start(), [{ type: "text", delta: "x" }], 1, "t2");
    expect(s.threads[1]!.unread).toBe(true);
    expect(t1(events(running(), [{ type: "text", delta: "x" }])).unread).toBe(
      false,
    );
  });
});

test("a whole mock edit turn, allowed, ends idle with the edit done", async () => {
  const agent = createFakeAgent({ tickMs: 1 });
  let s = running();
  await agent.prompt(
    {
      threadId: "t1",
      cwd: "/tmp",
      text: "edit",
      permission: "supervised",
      plan: false,
    },
    (e) => {
      s = events(s, [e], Date.now());
      if (e.type === "approval-request") {
        agent.respond("t1", e.request.id, "allow-once");
        s = reducer(s, { type: "approval-resolved", threadId: "t1" });
      }
    },
  );
  const t = t1(s);
  expect(t.status).toBe("idle");
  expect(
    t.messages.find((m) => m.role === "tool" && m.call.kind === "edit"),
  ).toMatchObject({ call: { status: "done" } });
  expect(t.messages.at(-1)).toMatchObject({ role: "turn-end", reason: "end" });
});

describe("groups", () => {
  /** Groups g1 (a running, b waiting) and g2 (c, another project), then d ungrouped. Cursor on a. */
  const grouped = (): AppState => ({
    ...start(),
    projects: [
      { id: "p1", name: "habi", path: "/tmp/habi" },
      { id: "p2", name: "api", path: "/tmp/api" },
    ],
    threads: [
      thread("a", { groupId: "g1", status: "running" }),
      thread("b", { groupId: "g1", status: "waiting", unread: true }),
      thread("c", { groupId: "g2", projectId: "p2" }),
      thread("d"),
      thread("e", { groupId: "g2" }),
    ],
    activeThreadId: "a",
    groups: [
      { id: "g1", name: "ui", collapsed: false },
      { id: "g2", name: "auth", collapsed: false },
    ],
    sidebarCursor: { kind: "thread", threadId: "a" },
  });
  const labels = (s: AppState) =>
    sidebarRows(s).map((r) =>
      r.kind === "group"
        ? `[${r.group?.name ?? "Ungrouped"} ${r.count} ◐${r.running} ◆${r.waiting}]`
        : r.kind === "thread"
          ? r.thread.id
          : "Show more",
    );
  const move = (s: AppState, dir: number) =>
    reducer(s, { type: "sidebar-move", dir });

  test("rows: groups in order, their threads, then Ungrouped; a group can mix projects", () => {
    expect(labels(grouped())).toEqual([
      "[ui 2 ◐1 ◆1]",
      "a",
      "b",
      "[auth 2 ◐0 ◆0]",
      "c",
      "e",
      "d",
    ]);
  });

  test("PLAN-inline-subagents phase 2: a child has no row; it still counts as running; its cursor is its parent's row", () => {
    const s = grouped();
    const tree = {
      ...s,
      threads: s.threads.map((t) =>
        t.id === "c"
          ? { ...t, parentId: "e", status: "running" as const }
          : t.id === "d"
            ? { ...t, parentId: "a" }
            : t,
      ),
    };
    const rows = sidebarRows(tree);
    expect(
      rows.map((r) =>
        r.kind === "thread"
          ? r.thread.id
          : `[${r.kind === "group" ? (r.group?.name ?? "Ungrouped") : "Show more"}]`,
      ),
    ).toEqual(["[ui]", "a", "b", "[auth]", "e"]);
    expect(
      rows.find((r) => r.kind === "group" && r.group?.name === "auth"),
    ).toMatchObject({ count: 1, running: 1 });
    expect(
      cursorIndex(rows, { kind: "thread", threadId: "c" }, tree.threads),
    ).toBe(rows.findIndex((r) => r.kind === "thread" && r.thread.id === "e"));
  });

  test("a collapsed group shows only its header, still with running and waiting counts", () => {
    const s = reducer(grouped(), { type: "group-toggle", groupId: "g1" });
    expect(labels(s)).toEqual([
      "[ui 2 ◐1 ◆1]",
      "[auth 2 ◐0 ◆0]",
      "c",
      "e",
      "d",
    ]);
    expect(s.sidebarCursor).toEqual({ kind: "group", groupId: "g1" });
    expect(
      reducer(s, { type: "group-toggle", groupId: "g1", collapsed: true }),
    ).toEqual(s);
  });

  test("ungrouped threads stay visible despite a saved collapsed state, with no empty header", () => {
    const s = reducer(grouped(), { type: "group-toggle", groupId: null });
    expect(labels(s).at(-1)).toBe("d");
    const empty = {
      ...grouped(),
      threads: grouped().threads.filter((t) => t.groupId !== null),
    };
    expect(sidebarRows(empty).some((r) => r.kind === "group" && !r.group)).toBe(
      false,
    );
    // The cursor of a start, or after a group is deleted: on a row that exists.
    const none = { kind: "group" as const, groupId: null };
    const at = (state: typeof s) =>
      cursorIndex(sidebarRows(state), none, state.threads);
    expect(at(s)).toBe(labels(s).indexOf("d"));
    expect(at(empty)).toBe(labels(empty).length - 1);
  });

  test("sidebar-move: a thread row becomes active and loses unread; a header row only moves the cursor", () => {
    let s = move(grouped(), 1);
    expect([s.activeThreadId, s.threads[1]!.unread]).toEqual(["b", false]);
    s = move(s, 1);
    expect(s.sidebarCursor).toEqual({ kind: "group", groupId: "g2" });
    expect(s.activeThreadId).toBe("b");
  });

  test("sidebar-move clamps at both ends; a big dir jumps to the first or last row (Home, End)", () => {
    expect(move(grouped(), -1).sidebarCursor).toEqual({
      kind: "group",
      groupId: "g1",
    });
    expect(move(grouped(), -99).sidebarCursor).toEqual({
      kind: "group",
      groupId: "g1",
    });
    expect(move(grouped(), 99).activeThreadId).toBe("d");
  });

  describe("filter (E-05)", () => {
    const titled = (): AppState => {
      const titles: Record<string, string> = {
        a: "Fix Login",
        b: "dark mode",
        c: "login api",
        d: "bump deps",
        e: "docs",
      };
      const s = grouped();
      return {
        ...s,
        threads: s.threads.map((t) => ({ ...t, title: titles[t.id]! })),
        groups: s.groups.map((g) => ({ ...g, collapsed: g.id === "g2" })),
      };
    };
    const filter = (text: string | null, s = titled()) =>
      reducer(s, { type: "filter", text });

    test("matches the title, case-insensitive; empty groups hide; collapsed groups open; counts are matches", () => {
      expect(labels(filter("LOGIN"))).toEqual([
        "[ui 1 ◐1 ◆0]",
        "a",
        "[auth 1 ◐0 ◆0]",
        "c",
      ]);
    });

    test("matches the project name", () => {
      expect(labels(filter("api"))).toEqual(["[auth 1 ◐0 ◆0]", "c"]);
    });

    test("no match gives no rows; empty text or null shows every row as before", () => {
      expect(sidebarRows(filter("zzz"))).toEqual([]);
      expect(labels(filter(""))).toEqual(labels(titled()));
      expect(labels(filter(null, filter("login")))).toEqual(labels(titled()));
      expect(filter(null, filter("login")).sidebarFilter).toBeNull();
    });

    test("sidebar-move goes over the filtered rows only", () => {
      let s = filter("login");
      s = move(s, 1); // a → the auth header (b is hidden)
      expect(s.sidebarCursor).toEqual({ kind: "group", groupId: "g2" });
      s = move(s, 1);
      expect(s.activeThreadId).toBe("c");
      expect(move(s, 99).activeThreadId).toBe("c");
    });

    test("a new thread clears the filter, so it is not hidden", () => {
      const s = reducer(filter("login"), {
        type: "thread-create",
        id: "n",
        projectId: "p1",
        agentId: "fake",
      });
      expect(s.sidebarFilter).toBeNull();
    });
  });

  test("sidebar-move from a thread hidden in a collapsed group starts at its header", () => {
    const s = {
      ...grouped(),
      groups: grouped().groups.map((g) => ({ ...g, collapsed: g.id === "g1" })),
    };
    expect(move(s, 1).sidebarCursor).toEqual({ kind: "group", groupId: "g2" });
  });

  test("group-create trims the name, ignores an empty one and puts the cursor on the new header", () => {
    const s = reducer(grouped(), {
      type: "group-create",
      id: "g3",
      name: "  docs  ",
    });
    expect(s.groups.at(-1)).toEqual({
      id: "g3",
      name: "docs",
      collapsed: false,
    });
    expect(s.sidebarCursor).toEqual({ kind: "group", groupId: "g3" });
    expect(
      reducer(grouped(), { type: "group-create", id: "g4", name: "   " }),
    ).toEqual(grouped());
  });

  test("group-rename changes the name; an empty name changes nothing", () => {
    expect(
      reducer(grouped(), { type: "group-rename", groupId: "g1", name: " web " })
        .groups[0]!.name,
    ).toBe("web");
    expect(
      reducer(grouped(), { type: "group-rename", groupId: "g1", name: "" }),
    ).toEqual(grouped());
  });

  test("group-delete keeps its threads as ungrouped; a cursor on it moves to Ungrouped", () => {
    const onHeader = {
      ...grouped(),
      sidebarCursor: { kind: "group", groupId: "g2" } as const,
    };
    const s = reducer(onHeader, { type: "group-delete", groupId: "g2" });
    expect(s.groups.map((g) => g.id)).toEqual(["g1"]);
    expect(s.threads).toHaveLength(5);
    expect(labels(s)).toEqual(["[ui 2 ◐1 ◆1]", "a", "b", "c", "d", "e"]);
    expect(s.sidebarCursor).toEqual({ kind: "group", groupId: null });
    expect(
      reducer(grouped(), { type: "group-delete", groupId: "g2" }).sidebarCursor,
    ).toEqual({ kind: "thread", threadId: "a" });
  });

  test("thread-move changes both groups' counts and opens the target group", () => {
    const collapsed = {
      ...grouped(),
      groups: grouped().groups.map((g) => ({ ...g, collapsed: g.id === "g2" })),
    };
    const s = reducer(collapsed, {
      type: "thread-move",
      threadId: "a",
      groupId: "g2",
    });
    expect(labels(s)).toEqual([
      "[ui 1 ◐0 ◆1]",
      "b",
      "[auth 3 ◐1 ◆0]",
      "a",
      "c",
      "e",
      "d",
    ]);
  });

  test("a new thread joins the cursor's group (header or thread), opens it and gets the cursor", () => {
    const create = (s: AppState) =>
      reducer(s, {
        type: "thread-create",
        id: "n",
        projectId: "p1",
        agentId: "fake",
      });
    const onThread = create(grouped());
    expect(onThread.threads.at(-1)!.groupId).toBe("g1");
    expect(onThread.sidebarCursor).toEqual({ kind: "thread", threadId: "n" });
    const onClosedHeader = reducer(grouped(), {
      type: "group-toggle",
      groupId: "g2",
    });
    const s = create(onClosedHeader);
    expect(s.threads.at(-1)!.groupId).toBe("g2");
    expect(labels(s)).toContain("n");
    const onUngrouped = create({
      ...grouped(),
      sidebarCursor: { kind: "group", groupId: null },
    });
    expect(onUngrouped.threads.at(-1)!.groupId).toBe(null);
  });

  test("thread-rename trims the title; a blank one changes nothing", () => {
    const s = reducer(grouped(), {
      type: "thread-rename",
      threadId: "c",
      title: "  login  ",
    });
    expect(s.threads.find((t) => t.id === "c")!.title).toBe("login");
    expect(
      reducer(grouped(), { type: "thread-rename", threadId: "c", title: "  " }),
    ).toEqual(grouped());
  });

  test("thread-delete of the active thread makes the next visible thread active, else the previous", () => {
    const del = (s: AppState, threadId: string) =>
      reducer(s, { type: "thread-delete", threadId });
    let s = del(grouped(), "a");
    expect(labels(s)).toEqual([
      "[ui 1 ◐0 ◆1]",
      "b",
      "[auth 2 ◐0 ◆0]",
      "c",
      "e",
      "d",
    ]);
    expect([s.activeThreadId, s.sidebarCursor]).toEqual([
      "b",
      { kind: "thread", threadId: "b" },
    ]);
    s = del(reducer(grouped(), { type: "thread-select", threadId: "d" }), "d"); // the last row: the previous one
    expect([s.activeThreadId, s.sidebarCursor]).toEqual([
      "e",
      { kind: "thread", threadId: "e" },
    ]);
    s = del(grouped(), "c"); // not active: the active thread and the cursor stay
    expect([s.activeThreadId, s.sidebarCursor]).toEqual([
      "a",
      { kind: "thread", threadId: "a" },
    ]);
  });

  test("SPEC-v2 step 4: thread-delete of a parent deletes its children and their queues; the next thread is not a child", () => {
    const g = grouped();
    const s0 = {
      ...g,
      threads: g.threads.map((t) =>
        t.id === "b" ? { ...t, parentId: "a" } : t,
      ),
      queues: { a: ["x"], b: ["y"], c: ["z"] },
    };
    const s = reducer(s0, { type: "thread-delete", threadId: "a" });
    expect(s.threads.map((t) => t.id)).not.toContain("b");
    expect(s.queues).toEqual({ c: ["z"] });
    expect([s.activeThreadId, s.sidebarCursor]).toEqual([
      "c",
      { kind: "thread", threadId: "c" },
    ]);
    const child = reducer(s0, { type: "thread-delete", threadId: "b" }); // a child alone: its parent stays
    expect(child.threads.map((t) => t.id)).toContain("a");
  });

  test("thread-delete of the last thread: no active thread, the cursor on its group header", () => {
    const one = {
      ...grouped(),
      threads: [thread("c", { groupId: "g2" })],
      activeThreadId: "c",
      sidebarCursor: { kind: "thread", threadId: "c" } as const,
    };
    const s = reducer(one, { type: "thread-delete", threadId: "c" });
    expect(s.threads).toEqual([]);
    expect([s.activeThreadId, s.sidebarCursor]).toEqual([
      null,
      { kind: "group", groupId: "g2" },
    ]);
  });

  test("thread-rename keeps 40 characters; a renamed new thread keeps its name after the first prompt", () => {
    let s = reducer(start(), {
      type: "thread-rename",
      threadId: "t1",
      title: "x".repeat(100),
    });
    expect(t1(s).title).toBe("x".repeat(40));
    s = reducer(s, {
      type: "thread-rename",
      threadId: "t1",
      title: "auth work",
    });
    s = reducer(s, {
      type: "user-message",
      threadId: "t1",
      text: "please fix the login form",
      at: 1000,
    });
    expect(t1(s).title).toBe("auth work");
    expect(t1(running()).title).toBe("add dark mode"); // a thread not renamed still takes its first prompt
  });

  test("thread-delete when every other thread is in a collapsed group: that thread opens, with its group", () => {
    const base = grouped();
    const only = {
      ...base,
      threads: [thread("a", { groupId: "g1" }), thread("c", { groupId: "g2" })],
      activeThreadId: "a",
      sidebarCursor: { kind: "thread", threadId: "a" } as const,
    };
    const closed = {
      ...only,
      groups: only.groups.map((g) => ({ ...g, collapsed: g.id === "g2" })),
    };
    const s = reducer(closed, { type: "thread-delete", threadId: "a" });
    expect([s.activeThreadId, s.sidebarCursor]).toEqual([
      "c",
      { kind: "thread", threadId: "c" },
    ]);
    expect(s.groups.find((g) => g.id === "g2")!.collapsed).toBe(false);
  });

  test("group-toggle does nothing while a filter is set: every group shows open then", () => {
    const filtered = { ...grouped(), sidebarFilter: "a" };
    expect(reducer(filtered, { type: "group-toggle", groupId: "g1" })).toBe(
      filtered,
    );
    const blank = { ...grouped(), sidebarFilter: " " };
    expect(
      reducer(blank, { type: "group-toggle", groupId: "g1" }).groups.find(
        (g) => g.id === "g1",
      )!.collapsed,
    ).toBe(true);
  });

  test("events for a deleted thread change nothing", () => {
    const s = reducer(grouped(), { type: "thread-delete", threadId: "b" });
    expect(
      events(s, [{ type: "done", reason: "cancelled" }], 2000, "b"),
    ).toEqual(s);
  });

  test("thread-select puts the sidebar cursor on the thread", () => {
    expect(
      reducer(grouped(), { type: "thread-select", threadId: "c" })
        .sidebarCursor,
    ).toEqual({ kind: "thread", threadId: "c" });
  });
});

test("queue: add keeps the order, a blank prompt is ignored, remove takes one, delete drops the thread's queue", () => {
  let s = reducer(start(), { type: "queue-add", threadId: "t1", text: "a" });
  s = reducer(s, { type: "queue-add", threadId: "t1", text: "  " });
  s = reducer(s, { type: "queue-add", threadId: "t1", text: "b" });
  s = reducer(s, { type: "queue-add", threadId: "t2", text: "c" });
  expect(s.queues).toEqual({ t1: ["a", "b"], t2: ["c"] });
  expect(
    reducer(s, { type: "queue-add", threadId: "t1", text: "z", front: true })
      .queues.t1,
  ).toEqual(["z", "a", "b"]); // an earlier Send now
  s = reducer(s, { type: "queue-remove", threadId: "t1", index: 0 });
  expect(s.queues.t1).toEqual(["b"]);
  s = reducer(s, { type: "thread-delete", threadId: "t2" });
  expect(s.queues).toEqual({ t1: ["b"] });
});

test("user-steer: the prompt waits above the composer while the turn runs; ignored when idle", () => {
  let s = events(running(), [{ type: "text", delta: "Working" }]);
  const before = t1(s).messages;
  s = reducer(s, {
    type: "user-steer",
    threadId: "t1",
    text: "use tabs",
    at: 3000,
  });
  expect(t1(s).status).toBe("running");
  expect(t1(s).messages).toBe(before);
  expect(t1(s).steers).toEqual([{ text: "use tabs", at: 3000 }]);
  expect(
    reducer(start(), { type: "user-steer", threadId: "t1", text: "x", at: 1 }),
  ).toEqual(start());
});

test("steer status: read at the next finished tool call or a turn that ends well; unread when cancelled", () => {
  const steered = (s: AppState) =>
    t1(s).messages.find((m) => m.role === "user" && m.steer)!;
  const s = reducer(running(), {
    type: "user-steer",
    threadId: "t1",
    text: "use tabs",
    at: 3000,
  });
  expect(
    steered(events(s, [{ type: "tool-call", call: call("running") }])),
  ).toBeUndefined();
  expect(
    t1(events(s, [{ type: "tool-call", call: call("done") }])).steers,
  ).toBeUndefined();
  expect(
    steered(events(s, [{ type: "tool-call", call: call("done") }])),
  ).toMatchObject({ steer: "read" });
  expect(steered(events(s, [{ type: "done", reason: "end" }]))).toMatchObject({
    steer: "read",
  });
  expect(
    steered(events(s, [{ type: "done", reason: "cancelled" }])),
  ).toMatchObject({ steer: "unread" });
  expect(
    steered(events(s, [{ type: "error", message: "x", kind: "other" }])),
  ).toMatchObject({ steer: "unread" });
});

test("sidebar-menu: opens and closes; moving away from the row closes it, a click in the same pane does not", () => {
  const open = reducer(start(), { type: "sidebar-menu", at: { x: 4, y: 7 } });
  expect(open.sidebarMenu).toEqual({ x: 4, y: 7 });
  expect(
    reducer(open, { type: "sidebar-menu", at: null }).sidebarMenu,
  ).toBeNull();
  expect(
    reducer(open, { type: "focus", pane: open.focus }).sidebarMenu,
  ).toEqual({ x: 4, y: 7 });
  expect(
    reducer(open, {
      type: "focus",
      pane: open.focus === "sidebar" ? "prompt" : "sidebar",
    }).sidebarMenu,
  ).toBeNull();
  expect(
    reducer(open, { type: "sidebar-move", dir: 1 }).sidebarMenu,
  ).toBeNull();
  expect(
    reducer(open, { type: "route", route: { name: "help" } }).sidebarMenu,
  ).toBeNull();
});

test("queue-pick: a removed last row moves the pick up; an empty queue or another pane ends it", () => {
  let s = start();
  for (const text of ["a", "b"])
    s = reducer(s, { type: "queue-add", threadId: s.activeThreadId!, text });
  s = reducer(s, { type: "queue-pick", index: 1 });
  s = reducer(s, {
    type: "queue-remove",
    threadId: s.activeThreadId!,
    index: 1,
  });
  expect(s.queuePick).toBe(0);
  expect(
    reducer(s, { type: "queue-remove", threadId: s.activeThreadId!, index: 0 })
      .queuePick,
  ).toBeNull();
  expect(
    reducer(s, {
      type: "focus",
      pane: s.focus === "sidebar" ? "prompt" : "sidebar",
    }).queuePick,
  ).toBeNull();
  expect(reducer(s, { type: "focus", pane: s.focus }).queuePick).toBe(0);
});

describe("thread-agent (SPEC-phase2 step 25)", () => {
  const user = (text: string) => ({ role: "user" as const, text, at: 1 });
  const switchTo = (s: AppState, agentId: string, model?: string) =>
    reducer(s, {
      type: "thread-agent",
      threadId: "t1",
      agentId,
      model,
      from: s.threads[0]!.agentId === "claude" ? "Claude Code" : "Codex",
      to: agentId === "claude" ? "Claude Code" : "Codex",
    });
  const base = (): AppState => ({
    ...start(),
    threads: [
      thread("t1", {
        agentId: "claude",
        sessionId: "c-1",
        model: "opus",
        messages: [user("a"), user("b")],
      }),
      thread("t2"),
    ],
  });

  test("a switch keeps the old agent's session, starts the new one fresh with the whole history, and says so", () => {
    const t = switchTo(base(), "codex", "gpt").threads[0]!;
    expect(t).toMatchObject({
      agentId: "codex",
      model: "gpt",
      sessionId: undefined,
      handoffFrom: 0,
      agentSessions: { claude: { sessionId: "c-1", seen: 2 } },
    });
    expect(t.messages.at(-1)).toEqual({
      role: "notice",
      text: "Switched agent: Claude Code -> Codex",
    });
  });

  test("switching back resumes the agent's own session and hands off only what it missed", () => {
    let s = switchTo(base(), "codex");
    // Codex got the handoff (handoff-sent) and ran a turn.
    s = reducer(s, { type: "handoff-sent", threadId: "t1" });
    s = {
      ...s,
      threads: [
        {
          ...s.threads[0]!,
          sessionId: "x-1",
          messages: [...s.threads[0]!.messages, user("c")],
        },
        s.threads[1]!,
      ],
    };
    const t = switchTo(s, "claude").threads[0]!;
    expect(t).toMatchObject({
      agentId: "claude",
      sessionId: "c-1",
      handoffFrom: 2,
      agentSessions: { codex: { sessionId: "x-1", seen: 4 } },
    });
    expect(t.agentSessions?.claude).toBeUndefined();
  });

  test("no switch while the thread runs or waits, and none to the same agent", () => {
    const running = {
      ...base(),
      threads: [
        { ...base().threads[0]!, status: "running" as const },
        thread("t2"),
      ],
    };
    expect(switchTo(running, "codex").threads[0]).toBe(running.threads[0]);
    const s = base();
    expect(switchTo(s, "claude").threads[0]).toBe(s.threads[0]);
  });

  test("switching back and forth before any prompt: the target still gets the original requirement (audit finding 1)", () => {
    let s = switchTo(base(), "codex");
    s = switchTo(s, "claude");
    s = switchTo(s, "codex");
    const t = s.threads[0]!;
    // Codex never got a prompt, so it knows nothing; Claude knows only the two messages it saw.
    expect(t).toMatchObject({
      agentId: "codex",
      handoffFrom: 0,
      agentSessions: { claude: { sessionId: "c-1", seen: 2 } },
    });
    expect(
      handoffText(t.messages.slice(t.handoffFrom), {
        from: "Claude Code",
        to: "Codex",
        cwd: "/p",
      }),
    ).toContain("[User] a");
  });

  test("an agent with no session gets the whole history, whatever it was said to have seen (audit finding 1)", () => {
    const s = base();
    const t = { ...s.threads[0]!, agentSessions: { codex: { seen: 2 } } };
    expect(
      switchTo({ ...s, threads: [t, s.threads[1]!] }, "codex").threads[0]!
        .handoffFrom,
    ).toBe(0);
  });

  test("the handoff-sent action clears the pending handoff", () => {
    const s = switchTo(base(), "codex");
    expect(
      reducer(s, { type: "handoff-sent", threadId: "t1" }).threads[0]!
        .handoffFrom,
    ).toBeUndefined();
  });

  test("switching to an agent without the current permission steps down to its highest supported mode", () => {
    const full = {
      ...base(),
      threads: [
        { ...base().threads[0]!, permission: "full" as const },
        thread("t2"),
      ],
    };
    const toAgy = reducer(full, {
      type: "thread-agent",
      threadId: "t1",
      agentId: "antigravity",
      allowed: ["supervised", "auto-edits", "auto"],
      from: "Claude Code",
      to: "Antigravity",
    });
    expect(toAgy.threads[0]!.permission).toBe("auto");

    // Switching from auto to an agent that only has supervised/auto-edits/full never escalates to full.
    const toGemini = reducer(toAgy, {
      type: "thread-agent",
      threadId: "t1",
      agentId: "gemini",
      allowed: ["supervised", "auto-edits", "full"],
      from: "Antigravity",
      to: "Gemini CLI",
    });
    expect(toGemini.threads[0]!.permission).toBe("auto-edits");

    // An agent with no permission modes (like Pi) leaves the saved permission untouched.
    const toPi = reducer(full, {
      type: "thread-agent",
      threadId: "t1",
      agentId: "pi",
      allowed: [],
      from: "Claude Code",
      to: "Pi",
    });
    expect(toPi.threads[0]!.permission).toBe("full");
  });

  test("thread-create fits defaultPermission to the agent's supported modes", () => {
    const s = {
      ...start(),
      settings: { ...defaultSettings, defaultPermission: "full" as const },
    };
    const created = reducer(s, {
      type: "thread-create",
      id: "t3",
      projectId: "p1",
      agentId: "antigravity",
      allowed: ["supervised", "auto-edits", "auto"],
    });
    expect(created.threads.at(-1)!.permission).toBe("auto");
  });
});

describe("undo (SPEC-phase2 step 21)", () => {
  const withGroup = (): AppState => {
    const s = start();
    return {
      ...s,
      groups: [{ id: "g1", name: "ui", collapsed: false }],
      threads: [
        thread("t1", { groupId: "g1" }),
        thread("t2"),
        thread("c1", { parentId: "t1" }),
      ],
      queues: { t1: ["later"] },
    };
  };
  test("a deleted thread comes back where it was, with its queue; the open thread stays open", () => {
    const before = withGroup();
    const deleted = reducer(before, { type: "thread-delete", threadId: "t1" });
    const after = reducer(deleted, {
      type: "undo",
      threads: [{ thread: before.threads[0]!, at: 0, queue: ["later"] }],
    });
    expect(after.threads.map((t) => t.id)).toEqual(["t1", "t2"]);
    expect(after.queues.t1).toEqual(["later"]);
    expect(after.activeThreadId).toBe(deleted.activeThreadId);
  });
  const backInG1 = { threadId: "t1", from: "g1", to: null };
  test("a deleted group comes back, and its threads go back into it", () => {
    const before = withGroup();
    const after = reducer(
      reducer(before, { type: "group-delete", groupId: "g1" }),
      {
        type: "undo",
        groups: [{ group: before.groups[0]!, at: 0 }],
        moves: [backInG1],
      },
    );
    expect(after.groups.map((g) => g.id)).toEqual(["g1"]);
    expect(after.threads.find((t) => t.id === "t1")!.groupId).toBe("g1");
  });
  test("a moved thread goes back to its group; other changes since then stay", () => {
    let s = reducer(withGroup(), {
      type: "thread-move",
      threadId: "t1",
      groupId: null,
    });
    s = reducer(s, { type: "thread-rename", threadId: "t2", title: "kept" });
    const after = reducer(s, { type: "undo", moves: [backInG1] });
    expect(after.threads.find((t) => t.id === "t1")!.groupId).toBe("g1");
    expect(after.threads.find((t) => t.id === "t2")!.title).toBe("kept");
  });
  test("another terminal's later change wins: moved on, brought back already, or the group is gone", () => {
    const before = withGroup();
    const t1 = before.threads[0]!;
    const moved = {
      ...before,
      groups: [...before.groups, { id: "g2", name: "b", collapsed: false }],
      threads: [{ ...t1, groupId: "g2", title: "new" }, before.threads[1]!],
    };
    const same = reducer(moved, {
      type: "undo",
      groups: [{ group: { ...before.groups[0]!, name: "old" }, at: 0 }],
      threads: [{ thread: t1, at: 0 }],
      moves: [backInG1],
    });
    expect(same.groups).toEqual(moved.groups);
    expect(same.threads).toEqual(moved.threads);
    const gone = { ...before, groups: [], threads: [before.threads[1]!] };
    expect(
      reducer(gone, { type: "undo", threads: [{ thread: t1, at: 0 }] })
        .threads[0],
    ).toEqual({ ...t1, groupId: null });
  });
});

describe("pin (SPEC-phase2 step 22)", () => {
  test("thread-pin toggles; a pinned thread is first in its group's rows", () => {
    let s = { ...start(), threads: [thread("t1"), thread("t2"), thread("t3")] };
    s = reducer(s, { type: "thread-pin", threadId: "t3" });
    expect(s.threads.find((t) => t.id === "t3")!.pinned).toBe(true);
    expect(
      sidebarRows(s).flatMap((r) => (r.kind === "thread" ? [r.thread.id] : [])),
    ).toEqual(["t3", "t1", "t2"]);
    s = reducer(s, { type: "thread-pin", threadId: "t3" });
    expect(s.threads.find((t) => t.id === "t3")!.pinned).toBe(false);
    expect(
      sidebarRows(s).flatMap((r) => (r.kind === "thread" ? [r.thread.id] : [])),
    ).toEqual(["t1", "t2", "t3"]);
  });
});

test("a usage event sets the thread's context use (SPEC-phase2 step 16)", () => {
  const s = reducer(start(), {
    type: "agent-events",
    threadId: "t1",
    events: [{ type: "usage", used: 50_000, size: 200_000, cost: 0.42 }],
    at: 1,
  });
  expect(s.threads[0]!.usage).toEqual({
    used: 50_000,
    size: 200_000,
    cost: 0.42,
  });
});

test("thread-effort sets the thread's effort (SPEC-phase2 step 18)", () => {
  const s = reducer(start(), {
    type: "thread-effort",
    threadId: "t1",
    effort: "high",
  });
  expect(s.threads[0]!.effort).toBe("high");
});

test("user events (a loaded session's replay) join into one user message; a reply after them is its own message (SPEC-phase2 step 13)", () => {
  const s = reducer(start(), {
    type: "agent-events",
    threadId: "t1",
    at: 5,
    events: [
      { type: "user", text: "why does " },
      { type: "user", text: "the build fail?" },
      { type: "text", delta: "A missing import." },
      { type: "user", text: "thanks" },
    ],
  });
  const tail = s.threads[0]!.messages.slice(-3);
  expect(tail).toEqual([
    { role: "user", text: "why does the build fail?", at: 5 },
    { role: "agent", text: "A missing import.", streaming: false, at: 5 },
    { role: "user", text: "thanks", at: 5 },
  ]);
});
