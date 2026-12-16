import { describe, expect, test } from "bun:test";
import { createMockAgent } from "../agents/mock";
import type { AgentEvent, ToolCall } from "../agents/types";
import { reducer } from "./reducer";
import { defaultSettings } from "./settings";
import type { AppState, Thread } from "./types";

const thread = (id: string, extra: Partial<Thread> = {}): Thread => ({
  id,
  title: "New thread",
  agentId: "mock",
  projectId: "p1",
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
  projects: [{ id: "p1", name: "likha", path: "/tmp/likha" }],
  threads: [thread("t1"), thread("t2")],
  activeThreadId: "t1",
  route: { name: "main" },
  focus: "prompt",
  settings: defaultSettings,
});

/** A thread t1 with a running turn that started at 1000. */
const running = () => reducer(start(), { type: "user-message", threadId: "t1", text: "add dark mode", at: 1000 });
const events = (state: AppState, list: AgentEvent[], at = 2000, threadId = "t1") =>
  reducer(state, { type: "agent-events", threadId, events: list, at });
const t1 = (state: AppState) => state.threads.find((t) => t.id === "t1")!;
const call = (status: ToolCall["status"]): ToolCall => ({ id: "c1", title: "src/a.ts", kind: "edit", status });

describe("navigation", () => {
  test("focus-cycle goes forward and back with wrap-around", () => {
    const s = reducer(start(), { type: "focus-cycle", dir: 1 });
    expect(s.focus).toBe("sidebar");
    expect(reducer(start(), { type: "focus-cycle", dir: -1 }).focus).toBe("transcript");
  });

  test("thread-select makes it active and clears unread", () => {
    const s = reducer({ ...start(), threads: [thread("t1"), thread("t2", { unread: true })] }, { type: "thread-select", threadId: "t2" });
    expect(s.activeThreadId).toBe("t2");
    expect(s.threads[1]!.unread).toBe(false);
  });

  test("thread-create adds an active thread, focuses the prompt and goes to main", () => {
    const s = reducer({ ...start(), route: { name: "new-thread" }, focus: "sidebar" }, { type: "thread-create", id: "t3", projectId: "p1", agentId: "mock" });
    expect(s.threads.at(-1)).toMatchObject({ id: "t3", title: "New thread", status: "idle", permission: "supervised" });
    expect([s.activeThreadId, s.focus, s.route.name]).toEqual(["t3", "prompt", "main"]);
  });

  test("permission-cycle goes through the modes and wraps", () => {
    let s = start();
    const seen = [];
    for (let i = 0; i < 4; i++) seen.push(t1((s = reducer(s, { type: "permission-cycle", threadId: "t1" }))).permission);
    expect(seen).toEqual(["auto-edits", "auto", "full", "supervised"]);
  });
});

test("thread-create takes permission and plan mode from the settings; settings replaces them", () => {
  const settings = { ...defaultSettings, defaultPermission: "full" as const, defaultPlan: true };
  const s = reducer(start(), { type: "settings", settings });
  expect(s.settings).toEqual(settings);
  const created = reducer(s, { type: "thread-create", id: "t3", projectId: "p1", agentId: "mock" });
  expect(created.threads.at(-1)).toMatchObject({ permission: "full", plan: true });
});

test("plan-toggle flips plan mode for one thread", () => {
  const s = reducer(start(), { type: "plan-toggle", threadId: "t1" });
  expect([t1(s).plan, s.threads[1]!.plan]).toEqual([true, false]);
  expect(t1(reducer(s, { type: "plan-toggle", threadId: "t1" })).plan).toBe(false);
});

describe("user-message", () => {
  test("adds the prompt, sets running, the start time and the title", () => {
    const t = t1(running());
    expect(t).toMatchObject({ status: "running", turnStartedAt: 1000, title: "add dark mode" });
    expect(t.messages).toEqual([{ role: "user", text: "add dark mode", at: 1000 }]);
  });

  test("keeps the title after the first prompt, cuts it at 40 characters", () => {
    const long = reducer(start(), { type: "user-message", threadId: "t1", text: "x".repeat(50), at: 1 });
    expect(t1(long).title).toHaveLength(40);
    const second = reducer(events(long, [{ type: "done", reason: "end" }]), { type: "user-message", threadId: "t1", text: "again", at: 3 });
    expect(t1(second).title).toBe("x".repeat(40));
  });

  test("is ignored while a turn runs or for blank text", () => {
    const s = running();
    expect(reducer(s, { type: "user-message", threadId: "t1", text: "more", at: 1500 })).toEqual(s);
    expect(reducer(start(), { type: "user-message", threadId: "t1", text: "  ", at: 1 })).toEqual(start());
  });
});

describe("agent-events", () => {
  test("text deltas append to one streaming reply", () => {
    const s = events(running(), [{ type: "text", delta: "Hello" }, { type: "text", delta: " there" }]);
    expect(t1(s).messages.at(-1)).toEqual({ role: "agent", text: "Hello there", streaming: true, at: 2000 });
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
    expect(m.filter((x) => x.role === "tool")).toEqual([{ role: "tool", call: { ...call("done"), summary: "+2 -0" } }]);
  });

  test("a new plan in the same turn replaces the old one; a new turn adds one", () => {
    const plan = (text: string): AgentEvent => ({ type: "plan", entries: [{ text, status: "pending" }] });
    let s = events(running(), [plan("a"), { type: "text", delta: "x" }, plan("b")]);
    expect(t1(s).messages.filter((m) => m.role === "plan")).toEqual([{ role: "plan", entries: [{ text: "b", status: "pending" }] }]);
    s = events(s, [{ type: "done", reason: "end" }]);
    s = reducer(s, { type: "user-message", threadId: "t1", text: "next", at: 3000 });
    s = events(s, [plan("c")], 3100);
    expect(t1(s).messages.filter((m) => m.role === "plan")).toHaveLength(2);
  });

  test("approval-request sets waiting; approval-resolved goes back to running", () => {
    const request = { id: "a1", toolCallId: "c1", title: "Edit", options: [] };
    const s = events(running(), [{ type: "approval-request", request }]);
    expect(t1(s)).toMatchObject({ status: "waiting", approval: request });
    expect(t1(reducer(s, { type: "approval-resolved", threadId: "t1" }))).toMatchObject({ status: "running", approval: null });
  });

  test("done ends the turn: footer with duration, idle, open tool calls fail", () => {
    const s = events(running(), [{ type: "tool-call", call: call("running") }, { type: "done", reason: "cancelled" }], 4000);
    const t = t1(s);
    expect(t).toMatchObject({ status: "idle", turnStartedAt: null, approval: null });
    expect(t.messages.at(-2)).toEqual({ role: "tool", call: call("failed") });
    expect(t.messages.at(-1)).toEqual({ role: "turn-end", reason: "cancelled", ms: 3000 });
  });

  test("error adds the error line and an error footer, status error", () => {
    const t = t1(events(running(), [{ type: "text", delta: "Let me" }, { type: "error", message: "boom", kind: "other" }], 1500));
    expect(t.status).toBe("error");
    expect(t.messages.slice(-2)).toEqual([{ role: "error", text: "boom" }, { role: "turn-end", reason: "error", ms: 500 }]);
    expect(t.messages[1]).toMatchObject({ role: "agent", streaming: false });
  });

  test("events on a thread that is not active mark it unread", () => {
    const s = events(start(), [{ type: "text", delta: "x" }], 1, "t2");
    expect(s.threads[1]!.unread).toBe(true);
    expect(t1(events(running(), [{ type: "text", delta: "x" }])).unread).toBe(false);
  });
});

test("a whole mock edit turn, allowed, ends idle with the edit done", async () => {
  const agent = createMockAgent({ tickMs: 1 });
  let s = running();
  await agent.prompt({ threadId: "t1", cwd: "/tmp", text: "edit", permission: "supervised", plan: false }, (e) => {
    s = events(s, [e], Date.now());
    if (e.type === "approval-request") {
      agent.respond("t1", e.request.id, "allow-once");
      s = reducer(s, { type: "approval-resolved", threadId: "t1" });
    }
  });
  const t = t1(s);
  expect(t.status).toBe("idle");
  expect(t.messages.find((m) => m.role === "tool" && m.call.kind === "edit")).toMatchObject({ call: { status: "done" } });
  expect(t.messages.at(-1)).toMatchObject({ role: "turn-end", reason: "end" });
});
