// Phase 2, step 4: createAcpAgent against the fake ACP agent (a real process on stdio).
import { afterEach, expect, test } from "bun:test";
import { createAcpAgent } from "./acp-agent";
import type { Agent, AgentEvent, PermissionMode } from "./types";

const fake = `${import.meta.dir}/fixtures/fake-acp-agent.ts`;
const agents: Agent[] = [];
afterEach(async () => {
  await Promise.all(agents.splice(0).map((a) => a.dispose()));
});

function make() {
  const agent = createAcpAgent({ id: "claude", label: "Fake", command: [process.execPath, fake], permissions: ["supervised"], planMode: true });
  agents.push(agent);
  return agent;
}

async function turn(agent: Agent, text: string, opts: { threadId?: string; permission?: PermissionMode; plan?: boolean } = {}) {
  const events: AgentEvent[] = [];
  await agent.prompt({ threadId: opts.threadId ?? "t1", cwd: process.cwd(), text, permission: opts.permission ?? "supervised", plan: opts.plan ?? false }, (e) => events.push(e));
  return events;
}

const said = (events: AgentEvent[]) => events.flatMap((e) => (e.type === "text" ? [e.delta] : [])).join("");

test("a prompt streams the answer and ends with done", async () => {
  expect(await turn(make(), "ping")).toEqual([{ type: "text", delta: "pong" }, { type: "done", reason: "end" }]);
});

test("each update kind reaches the turn; commands are kept; usage is dropped", async () => {
  const agent = make();
  const events = await turn(agent, "updates");
  expect(events.map((e) => e.type)).toEqual(["thought", "plan", "image", "tool-call", "tool-call", "text", "done"]);
  expect(events[3]).toMatchObject({ type: "tool-call", call: { id: "e1", kind: "edit", status: "running", diff: "--- a/a.ts\n+++ b/a.ts\n@@ -1,1 +1,1 @@\n-a\n+b" } });
  expect(events[4]).toMatchObject({ call: { id: "e1", title: "Edit a.ts", status: "done" } });
  expect(agent.commands).toEqual([{ name: "review", description: "Review", hint: "[pr]" }]);
});

test("stop reasons: max_tokens and refusal are errors", async () => {
  const agent = make();
  expect(await turn(agent, "stop:max_tokens")).toEqual([{ type: "error", kind: "other", message: "The turn stopped: max tokens." }]);
  expect(await turn(agent, "stop:refusal")).toEqual([{ type: "error", kind: "other", message: "The turn stopped: refusal." }]);
});

test("errors from the agent: usage limit, auth, other", async () => {
  const agent = make();
  expect(await turn(agent, "fail:-32003")).toEqual([{ type: "error", kind: "usage-limit", message: "Usage limit reached." }]);
  expect(await turn(agent, "fail:-32000")).toMatchObject([{ type: "error", kind: "auth" }]);
  expect(await turn(agent, "fail:-32603")).toEqual([{ type: "error", kind: "other", message: "failed with -32603" }]);
});

test("the mode is set before the prompt and follows plan and permission", async () => {
  const agent = make();
  expect(said(await turn(agent, "mode?"))).toBe("default"); // the session starts in auto
  expect(said(await turn(agent, "mode?", { plan: true }))).toBe("plan");
  expect(said(await turn(agent, "mode?", { permission: "auto-edits" }))).toBe("acceptEdits");
});

test("an unavailable mode fails the turn with the agent's -32602 message", async () => {
  const events = await turn(make(), "ping", { permission: "full" }); // the fake has no bypassPermissions
  expect(events).toEqual([{ type: "error", kind: "other", message: "Invalid params: no mode bypassPermissions" }]);
});

test("one session per thread, kept across turns", async () => {
  const agent = make();
  const a1 = said(await turn(agent, "session?", { threadId: "a" }));
  const a2 = said(await turn(agent, "session?", { threadId: "a" }));
  const b = said(await turn(agent, "session?", { threadId: "b" }));
  expect(a1).toBe(a2);
  expect(b).not.toBe(a1);
});

test("cancel during a prompt ends the turn with cancelled; cancel before it is sent too", async () => {
  const agent = make();
  const waiting = turn(agent, "wait");
  await Bun.sleep(300);
  agent.cancel("t1");
  expect(await waiting).toEqual([{ type: "done", reason: "cancelled" }]);

  const early = turn(agent, "ping", { threadId: "t2" });
  agent.cancel("t2"); // before session/new returns
  expect(await early).toEqual([{ type: "done", reason: "cancelled" }]);
});

test("a second prompt in a running thread is refused", async () => {
  const agent = make();
  const waiting = turn(agent, "wait");
  expect(await turn(agent, "ping")).toEqual([{ type: "error", kind: "other", message: "A turn is already running in this thread." }]);
  agent.cancel("t1");
  await waiting;
});

test("dispose during a turn resolves the prompt without more events", async () => {
  const agent = make();
  const waiting = turn(agent, "wait");
  await Bun.sleep(300);
  await agent.dispose();
  expect(await waiting).toEqual([]);
});
