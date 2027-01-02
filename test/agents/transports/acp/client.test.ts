// Phase 2, step 4: createAcpAgent against the fake ACP agent (a real process on stdio).
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codexModes } from "../../../../src/agents/transports/acp/map";
import { createAcpAgent } from "../../../../src/agents/transports/acp/client";
import { habiServer } from "../../../../src/agents/transports/acp/mcp";
import { startingHost } from "../../../../src/agents/mcp/habi-server";
import { createFakeAgent } from "../../../fixtures/fake-agent";
import {
  NOT_SIGNED_IN,
  type Agent,
  type AgentEvent,
  type AgentImage,
  type PermissionMode,
} from "../../../../src/agents/types";

const fake = `${import.meta.dir}/../../../fixtures/fake-acp-agent.ts`;
const agents: Agent[] = [];
const pidFiles: string[] = [];
/** A fresh path for the fake's FAKE_PID_FILE; deleted after the test, also when it fails. */
const pidFile = () =>
  pidFiles[
    pidFiles.push(join(tmpdir(), `habi-fake-${crypto.randomUUID()}.pid`)) - 1
  ]!;
afterEach(async () => {
  await Promise.all(agents.splice(0).map((a) => a.dispose()));
  await Promise.all(
    pidFiles.splice(0).map((f) =>
      Bun.file(f)
        .delete()
        .catch(() => {}),
    ),
  );
});

function make(extra: Partial<Parameters<typeof createAcpAgent>[0]> = {}) {
  const agent = createAcpAgent({
    id: "claude",
    label: "Fake",
    command: [process.execPath, fake],
    permissions: ["supervised"],
    planMode: true,
    ...extra,
  });
  agents.push(agent);
  return agent;
}

type TurnOptions = {
  threadId?: string;
  permission?: PermissionMode;
  plan?: boolean;
  sessionId?: string;
  model?: string;
  effort?: string;
  tools?: boolean;
  images?: AgentImage[];
};
async function allEvents(agent: Agent, text: string, opts: TurnOptions = {}) {
  const events: AgentEvent[] = [];
  const {
    threadId = "t1",
    permission = "supervised",
    plan = false,
    sessionId,
    model,
    effort,
    tools,
    images,
  } = opts;
  await agent.prompt(
    {
      threadId,
      cwd: process.cwd(),
      text,
      images,
      permission,
      plan,
      sessionId,
      model,
      effort,
      tools,
    },
    (e) => events.push(e),
  );
  return events;
}
/** Starts a turn; `sent` resolves at its session event, just before habi sends the prompt (REVIEW-acp X5: no fixed sleep). */
function started(agent: Agent, text: string) {
  let sent!: () => void;
  const ready = new Promise<void>((resolve) => (sent = resolve));
  const events: AgentEvent[] = [];
  const done = agent.prompt(
    {
      threadId: "t1",
      cwd: process.cwd(),
      text,
      permission: "supervised",
      plan: false,
    },
    (e) => (e.type === "session" ? sent() : events.push(e)),
  );
  return {
    sent: ready,
    events: done.then(() => events.filter((e) => e.type !== "model")),
  };
}
const quiet = ["model", "resuming"]; // events with their own tests
// Without those, for the session tests.
const withSession = async (
  agent: Agent,
  text: string,
  opts: TurnOptions = {},
) =>
  (await allEvents(agent, text, opts)).filter((e) => !quiet.includes(e.type));
// Also without the session event.
const turn = async (agent: Agent, text: string, opts: TurnOptions = {}) =>
  (await allEvents(agent, text, opts)).filter(
    (e) => e.type !== "session" && !quiet.includes(e.type),
  );

const said = (events: AgentEvent[]) =>
  events.flatMap((e) => (e.type === "text" ? [e.delta] : [])).join("");

test("a prompt streams the answer and ends with done", async () => {
  expect(await turn(make(), "ping")).toEqual([
    { type: "text", delta: "pong" },
    { type: "done", reason: "end" },
  ]);
});

test("each update kind reaches the turn; commands are kept; usage is dropped", async () => {
  const agent = make();
  const events = await turn(agent, "updates");
  expect(events.map((e) => e.type)).toEqual([
    "usage",
    "thought",
    "plan",
    "image",
    "tool-call",
    "tool-call",
    "text",
    "done",
  ]);
  expect(events[4]).toMatchObject({
    type: "tool-call",
    call: {
      id: "e1",
      kind: "edit",
      status: "running",
      diff: "--- a/a.ts\n+++ b/a.ts\n@@ -1,1 +1,1 @@\n-a\n+b",
    },
  });
  expect(events[5]).toMatchObject({
    call: { id: "e1", title: "Edit a.ts", status: "done" },
  });
  expect(agent.commands).toEqual([
    { name: "review", description: "Review", hint: "[pr]" },
  ]);
});

test("stop reasons: max_tokens and refusal are errors", async () => {
  const agent = make();
  expect(await turn(agent, "stop:max_tokens")).toEqual([
    { type: "error", kind: "other", message: "The turn stopped: max tokens." },
  ]);
  expect(await turn(agent, "stop:refusal")).toEqual([
    { type: "error", kind: "other", message: "The turn stopped: refusal." },
  ]);
});

test("errors from the agent: usage limit, auth, other", async () => {
  const agent = make();
  expect(await turn(agent, "fail:-32003")).toEqual([
    { type: "error", kind: "usage-limit", message: "Usage limit reached." },
  ]);
  expect(await turn(agent, "fail:-32000")).toMatchObject([
    { type: "error", kind: "auth" },
  ]);
  expect(await turn(agent, "fail:-32603")).toEqual([
    { type: "error", kind: "other", message: "failed with -32603" },
  ]);
  // REVIEW-acp C1: the agent's own sign-in advice.
  expect(
    await turn(make({ signIn: "Run `codex login`" }), "fail:-32000"),
  ).toEqual([
    {
      type: "error",
      kind: "auth",
      message: "Not signed in. Run `codex login`, and send again.",
    },
  ]);
});

test("models: listed after the first session; a thread with no model learns the session's", async () => {
  const agent = make();
  expect(agent.models).toEqual([]);
  const events = await allEvents(agent, "model?");
  expect(events).toContainEqual({ type: "model", model: "fake-a" });
  expect(said(events)).toBe("fake-a");
  expect(agent.models).toEqual([
    { id: "fake-a", name: "Fake A" },
    { id: "fake-b", name: "Fake B" },
  ]); // groups flattened
});

test("the thread's model is set before the prompt; the same model sends no event", async () => {
  const agent = make();
  await turn(agent, "ping"); // the list comes with the first session
  const events = await allEvents(agent, "model?", { model: "fake-b" });
  expect(said(events)).toBe("fake-b");
  expect(events.some((e) => e.type === "model")).toBe(false);
  expect(said(await turn(agent, "model?", { model: "fake-b" }))).toBe("fake-b");
});

test("a model the agent does not offer: a notice, and the session's model comes back", async () => {
  const agent = make();
  await turn(agent, "ping");
  const events = await allEvents(agent, "model?", { model: "gone" });
  expect(events).toContainEqual({
    type: "notice",
    text: "The agent does not offer the model gone; this turn uses fake-a.",
  });
  expect(events).toContainEqual({ type: "model", model: "fake-a" });
});

test("the agent changes its own model: a model event in the turn", async () => {
  const agent = make();
  expect(
    await allEvents(agent, "switch:fake-b", { model: "fake-a" }),
  ).toContainEqual({ type: "model", model: "fake-b" });
});

test("an agent with its own mode ids (codex) gets them in session/set_mode", async () => {
  const agent = createAcpAgent({
    id: "codex",
    label: "Fake codex",
    command: [process.execPath, fake],
    env: { FAKE_MODES: Object.values(codexModes).join(",") },
    permissions: ["supervised", "full"],
    planMode: false,
    modes: codexModes,
  });
  agents.push(agent);
  expect(said(await turn(agent, "mode?"))).toBe("read-only");
  expect(said(await turn(agent, "mode?", { permission: "full" }))).toBe(
    "agent-full-access",
  );
  expect(await turn(agent, "leave:agent")).toContainEqual({
    type: "mode",
    permission: "auto",
    plan: false,
  });
});

test("the mode is set before the prompt and follows plan and permission", async () => {
  const agent = make();
  expect(said(await turn(agent, "mode?"))).toBe("default"); // the session starts in auto
  expect(said(await turn(agent, "mode?", { plan: true }))).toBe("plan");
  expect(said(await turn(agent, "mode?", { permission: "auto-edits" }))).toBe(
    "acceptEdits",
  );
});

test("the agent leaves plan mode: a mode event, and the next plan prompt sets plan again", async () => {
  const agent = make();
  expect(await turn(agent, "leave:acceptEdits", { plan: true })).toEqual([
    { type: "mode", permission: "auto-edits", plan: false },
    { type: "done", reason: "end" },
  ]);
  expect(said(await turn(agent, "mode?", { plan: true }))).toBe("plan");
});

test("an unavailable mode fails the turn with the agent's -32602 message", async () => {
  const events = await turn(make(), "ping", { permission: "full" }); // the fake has no bypassPermissions
  expect(events).toEqual([
    {
      type: "error",
      kind: "other",
      message: "Invalid params: no mode bypassPermissions",
    },
  ]);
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
  const waiting = started(agent, "wait");
  await waiting.sent;
  agent.cancel("t1");
  expect(await waiting.events).toEqual([{ type: "done", reason: "cancelled" }]);

  const early = turn(agent, "ping", { threadId: "t2" });
  agent.cancel("t2"); // before session/new returns
  expect(await early).toEqual([{ type: "done", reason: "cancelled" }]);
});

test("a second prompt in a running thread is refused", async () => {
  const agent = make();
  const waiting = turn(agent, "wait");
  expect(await turn(agent, "ping")).toEqual([
    {
      type: "error",
      kind: "other",
      message: "A turn is already running in this thread.",
    },
  ]);
  agent.cancel("t1");
  await waiting;
});

// SPEC-v1 step 13: claude-agent-acp's _session/steering extension.
test("steer puts a prompt into the running turn; with no turn it is not taken", async () => {
  const agent = make();
  expect(agent.canSteer).toBe(true); // not known before initialize: habi tries, and queues if it cannot
  expect(await agent.steer("t1", "no turn")).toBe(false);
  const waiting = started(agent, "wait");
  await waiting.sent; // initialize has answered
  expect(agent.canSteer).toBe(true);
  expect(await agent.steer("t1", "use tabs")).toBe(true);
  expect(await waiting.events).toEqual([
    { type: "text", delta: "steered: use tabs" },
    { type: "done", reason: "end" },
  ]);
  expect(await agent.steer("t1", "after the turn")).toBe(false);
  // A running turn that the agent does not steer: the adapter answers promptRequired.
  const other = turn(agent, "updates", { threadId: "t2" });
  expect(await agent.steer("t2", "x")).toBe(false);
  await other;
});

test("a steer sent while the turn still starts (session/resume, set_mode) is taken once the prompt is sent", async () => {
  const agent = make();
  const waiting = turn(agent, "wait", { sessionId: "saved-1" }); // a restarted thread: session/resume first
  expect(await agent.steer("t1", "now")).toBe(true);
  expect(await waiting).toEqual([
    { type: "text", delta: "steered: now" },
    { type: "done", reason: "end" },
  ]);
});

test("a steer of a turn that is cancelled before its prompt is not taken", async () => {
  const agent = make();
  const early = turn(agent, "wait");
  const steered = agent.steer("t1", "now");
  agent.cancel("t1");
  expect(await steered).toBe(false);
  await early;
});

test("dispose during a turn resolves the prompt without more events", async () => {
  const agent = make();
  const waiting = started(agent, "wait");
  await waiting.sent;
  await agent.dispose();
  expect(await waiting.events).toEqual([]);
});

test("X3: a prompt after dispose starts no process and gives no event", async () => {
  const file = pidFile();
  const agent = make({ env: { FAKE_PID_FILE: file } });
  await agent.dispose();
  expect(await allEvents(agent, "ping")).toEqual([]);
  await Bun.sleep(300);
  expect(await Bun.file(file).exists()).toBe(false);
});

test("pasted images go after the text as ACP image blocks, with their type; an image alone sends no text block", async () => {
  const png = { name: "shot.png", source: Uint8Array.from([1, 2, 3]) };
  expect(
    said(
      await turn(make(), "look", {
        images: [png, { name: "b.jpg", source: Uint8Array.from([4]) }],
      }),
    ),
  ).toBe(
    '3 blocks, text "look", images: image/png 3 bytes, image/jpeg 1 bytes',
  );
  expect(said(await turn(make(), "", { images: [png] }))).toBe(
    '1 blocks, text "", images: image/png 3 bytes',
  );
});

test("startEnv is read at each start; restart() makes the next prompt start a new process with the new value", async () => {
  let key = "sk-1";
  const agent = make({ startEnv: async () => ({ ANTHROPIC_API_KEY: key }) });
  expect(said(await turn(agent, "key?"))).toBe("sk-1");
  key = "sk-2";
  expect(said(await turn(agent, "key?"))).toBe("sk-1"); // the same process until a restart
  await agent.restart!();
  expect(said(await turn(agent, "key?"))).toBe("sk-2");
  await agent.dispose();
});

// PLAN-inline-subagents phase 3: Claude's own subagent.
test("a subagent's calls keep their Task call's id; its text is that call's output, not reply text", async () => {
  const events = await turn(make(), "subagent");
  expect(said(events)).toBe("All explored.");
  const calls = events.flatMap((e) => (e.type === "tool-call" ? [e.call] : []));
  expect(calls.find((c) => c.id === "r1")?.parentId).toBe("task1");
  expect(calls.filter((c) => c.id === "task1").at(-1)).toMatchObject({
    status: "done",
    output: "found 3 files",
  });
});

// PLAN-inline-subagents phase 1: the session (and its / commands) before the first prompt.
describe("open: a session with no prompt", () => {
  const request = {
    threadId: "t1",
    cwd: process.cwd(),
    permission: "supervised" as const,
    plan: false,
  };

  test("open sets up the session; its commands come with no prompt, and onChange says so", async () => {
    const agent = make();
    const seen: number[] = []; // the command count at each onChange
    const off = agent.onChange!(() => seen.push(agent.commands.length));
    await agent.open!(request);
    for (let i = 0; i < 50 && !agent.commands.length; i++) await Bun.sleep(10);
    expect(agent.commands).toEqual([
      { name: "init", description: "Set up the project" },
    ]);
    expect(seen).toContain(1); // a call once the list is there
    off();
  });

  test("a prompt after open uses that session: no second session, and the session event still comes", async () => {
    const agent = make();
    const opened = agent.open!(request);
    const events = await withSession(agent, "session?"); // sent while open is still in flight
    await opened;
    const id = said(events);
    expect(events[0]).toEqual({ type: "session", sessionId: id });
    expect(said(await turn(agent, "session?"))).toBe(id);
    expect(said(await turn(agent, "sessions?"))).toBe("1");
  });

  test("open emits nothing, so an unprompted session id is never saved", async () => {
    const agent = make();
    await agent.open!(request);
    const events = await withSession(agent, "ping");
    expect(events.filter((e) => e.type === "session")).toHaveLength(1); // only the prompt's
  });

  test("a resume that fails in open still shows its notice at the first prompt", async () => {
    const agent = make();
    await agent.open!({ ...request, sessionId: "bad-1" });
    const events = await turn(agent, "ping", { sessionId: "bad-1" });
    expect(events[0]).toMatchObject({ type: "notice" });
    expect((events[0] as { text: string }).text).toContain("Could not resume");
  });
});

// Phase 2, step 5: approvals and cancel.
/** Starts a turn and answers each approval request with answer(request); returns the events. */
function answering(
  agent: Agent,
  text: string,
  answer: (
    r: Extract<AgentEvent, { type: "approval-request" }>["request"],
  ) => string | undefined,
) {
  const events: AgentEvent[] = [];
  const done = agent
    .prompt(
      {
        threadId: "t1",
        cwd: process.cwd(),
        text,
        permission: "supervised",
        plan: false,
      },
      (e) => {
        events.push(e);
        if (e.type !== "approval-request") return;
        const optionId = answer(e.request);
        // Like the store: respond, and only then does the next request arrive.
        if (optionId) agent.respond("t1", e.request.id, optionId);
      },
    )
    .then(() => events);
  return done;
}
const statuses = (events: AgentEvent[], id: string) =>
  events.flatMap((e) =>
    e.type === "tool-call" && e.call.id === id ? [e.call.status] : [],
  );

test("allow: the call waits as pending, then runs, and the agent goes on", async () => {
  const events = await answering(make(), "touch probe.txt", () => "allow-once");
  expect(events.find((e) => e.type === "approval-request")).toMatchObject({
    request: {
      toolCallId: "c1",
      title: "touch probe.txt",
      options: [
        { id: "allow-once", label: "Yes", kind: "allow" },
        { id: "reject", label: "No", kind: "reject" },
      ],
    },
  });
  expect(statuses(events, "c1")).toEqual([
    "running",
    "pending",
    "running",
    "done",
  ]);
  expect(said(events)).toBe("hi");
  expect(events.at(-1)).toEqual({ type: "done", reason: "end" });
});

test("reject: the call stays rejected after the adapter says failed", async () => {
  const events = await answering(make(), "touch probe.txt", () => "reject");
  expect(statuses(events, "c1")).toEqual([
    "running",
    "pending",
    "rejected",
    "rejected",
  ]);
  expect(said(events)).toBe("I did not run it.");
});

test("two open requests are shown one at a time, each answered by its own id", async () => {
  const shown: string[] = [];
  const events = await answering(
    make(),
    "two",
    (r) => (
      shown.push(r.title),
      r.toolCallId === "a" ? "allow-once" : "reject"
    ),
  );
  expect(shown).toEqual(["touch a", "touch b"]); // the request has no title: the call's own is shown
  expect(said(events)).toBe("a:allow-once b:reject");
});

test("an answer to a request that is not shown, or with an unknown option, is ignored", async () => {
  const agent = make();
  const events = await answering(agent, "touch probe.txt", (r) => {
    agent.respond("t1", "approval-0", "allow-once");
    agent.respond("t1", r.id, "no-such-option");
    setTimeout(() => agent.respond("t1", r.id, "reject"), 50);
    return undefined;
  });
  expect(said(events)).toBe("I did not run it.");
});

test("Esc while an approval is open: the request is cancelled and the turn ends cancelled", async () => {
  const agent = make();
  const events = await answering(
    agent,
    "two",
    () => (setTimeout(() => agent.cancel("t1"), 20), undefined),
  );
  expect(events.filter((e) => e.type === "approval-request")).toHaveLength(1);
  expect(events.at(-1)).toEqual({ type: "done", reason: "cancelled" });
});

// Phase 2, step 6: process start and stop.
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("a crash gives one error with the exit code and stderr; the next prompt starts a new process", async () => {
  const agent = make();
  const first = said(await turn(agent, "session?"));
  const events = await turn(agent, "crash");
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ type: "error", kind: "other" });
  const message = (events[0] as { message: string }).message;
  expect(message).toContain("exit code 3");
  expect(message).toContain("fake agent: something broke");
  const again = await turn(agent, "session?");
  expect(again.at(-1)).toEqual({ type: "done", reason: "end" });
  expect(said(again)).not.toBe(first); // a new session in a new process
});

test("a command that cannot start gives an error, and a later prompt tries again", async () => {
  const agent = createAcpAgent({
    id: "claude",
    label: "Missing",
    command: ["/no/such/adapter"],
    permissions: ["supervised"],
    planMode: false,
  });
  agents.push(agent);
  for (let i = 0; i < 2; i++) {
    const events = await turn(agent, "ping");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "error", kind: "other" });
    expect((events[0] as { message: string }).message).toContain(
      "/no/such/adapter",
    );
  }
});

test("dispose leaves no process of the group, also the agent's own children", async () => {
  const agent = make();
  const [adapter, child] = said(await turn(agent, "child"))
    .split(" ")
    .map(Number);
  expect([alive(adapter!), alive(child!)]).toEqual([true, true]);
  await agent.dispose();
  await Bun.sleep(100);
  expect([alive(adapter!), alive(child!)]).toEqual([false, false]);
});

test("dispose kills an adapter that ignores stdin EOF and SIGTERM, within the quit time", async () => {
  const agent = createAcpAgent({
    id: "claude",
    label: "Stubborn",
    command: [process.execPath, fake],
    env: { FAKE_STUBBORN: "1" },
    permissions: ["supervised"],
    planMode: false,
  });
  agents.push(agent);
  const [adapter, child] = said(await turn(agent, "child"))
    .split(" ")
    .map(Number);
  const start = Date.now();
  await agent.dispose();
  expect(Date.now() - start).toBeLessThan(2000); // store.tsx quitTimeoutMs
  await Bun.sleep(100);
  expect([alive(adapter!), alive(child!)]).toEqual([false, false]);
});

// REVIEW-acp X1 and X2: habi owns the adapter's process group from the spawn on, not from initialize's answer.
const pidsOf = async (file: string) => {
  for (let i = 0; i < 100 && !(await Bun.file(file).exists()); i++)
    await Bun.sleep(20);
  return (await Bun.file(file).text()).split(" ").map(Number);
};

test("X1: dispose stops an adapter that never answers initialize, and its prompt ends", async () => {
  const file = pidFile();
  const agent = make({ env: { FAKE_NO_INIT: "1", FAKE_PID_FILE: file } });
  const events: AgentEvent[] = [];
  const prompt = agent.prompt(
    {
      threadId: "t1",
      cwd: process.cwd(),
      text: "ping",
      permission: "supervised",
      plan: false,
    },
    (e) => events.push(e),
  );
  const [adapter, child] = await pidsOf(file);
  expect([alive(adapter!), alive(child!)]).toEqual([true, true]);
  const start = Date.now();
  await agent.dispose();
  expect(Date.now() - start).toBeLessThan(2000); // store.tsx quitTimeoutMs
  expect(
    await Promise.race([
      prompt.then(() => "ended"),
      Bun.sleep(1000).then(() => "still waiting"),
    ]),
  ).toBe("ended");
  expect(events).toEqual([]); // disposed: no event
  await Bun.sleep(100);
  expect([alive(adapter!), alive(child!)]).toEqual([false, false]);
});

test("X2: when the adapter crashes, its own children are stopped too", async () => {
  const agent = make();
  const [adapter, child] = said(await turn(agent, "child"))
    .split(" ")
    .map(Number);
  await turn(agent, "crash");
  for (let i = 0; i < 40 && alive(child!); i++) await Bun.sleep(50);
  expect([alive(adapter!), alive(child!)]).toEqual([false, false]);
});

test("a new session emits a session event with its id", async () => {
  const events = await withSession(make(), "session?");
  expect(events[0]).toEqual({ type: "session", sessionId: said(events) });
  expect(events.at(-1)).toEqual({ type: "done", reason: "end" });
});

test("a new process resumes the saved session: the same id, no new session event", async () => {
  const first = await withSession(make(), "session?");
  const id = said(first);
  const events = await withSession(make(), "session?", { sessionId: id });
  expect(events).toEqual([
    { type: "text", delta: id },
    { type: "done", reason: "end" },
  ]);
});

test("no session event before the first prompt: a turn cancelled before it saves no id; the next turn does", async () => {
  const agent = make();
  const early = withSession(agent, "ping");
  agent.cancel("t1"); // before session/new returns
  expect(await early).toEqual([{ type: "done", reason: "cancelled" }]);
  const events = await withSession(agent, "session?");
  expect(events[0]).toEqual({ type: "session", sessionId: said(events) });
});

test("forget drops the thread's session: the next prompt in that thread gets a new one", async () => {
  const agent = make();
  const first = said(await turn(agent, "session?"));
  agent.forget("t1");
  const events = await withSession(agent, "session?");
  expect(said(events)).not.toBe(first);
  expect(events[0]).toEqual({ type: "session", sessionId: said(events) });
});

describe("a goal that the agent goes on with after its prompt", () => {
  const goal = (agent: Agent, text: string, events: AgentEvent[] = []) =>
    agent
      .prompt(
        {
          ...{ threadId: "t1", cwd: process.cwd(), text, goal: true },
          ...{ permission: "supervised", plan: false },
        },
        (e) => events.push(e),
      )
      .then(() => events);

  test("the turn lasts until the agent rests, and the steps are two paragraphs", async () => {
    const at = Date.now();
    const events = await goal(make(), "/goal short");
    expect(said(events)).toBe("step one\n\nstep two");
    expect(events.at(-1)).toEqual({ type: "done", reason: "end" });
    expect(Date.now() - at).toBeGreaterThan(2000); // longer than one rest: the second step counts
  });

  test("a cancel stops a step that the agent took by itself", async () => {
    const agent = make();
    const events: AgentEvent[] = [];
    const done = goal(agent, "/goal long", events);
    while (!said(events).includes("step two")) await Bun.sleep(10);
    agent.cancel("t1");
    await done;
    expect(events.at(-1)).toEqual({ type: "done", reason: "cancelled" });
  });
});

describe("release closes a session that has no turn", () => {
  const closable = (env: Record<string, string> = {}) => {
    const log = join(mkdtempSync(join(tmpdir(), "habi-close-")), "log");
    const agent = make({ env: { FAKE_CLOSE: log, ...env } });
    return { agent, log: () => readFileSync(log, "utf8").trim().split("\n") };
  };

  test("the next prompt says that it resumes, waits for the close, and goes on in the same session", async () => {
    const { agent, log } = closable();
    const id = said(await turn(agent, "session?"));
    const released = agent.release!("t1");
    await Bun.sleep(5); // the close is on its way
    const events = await allEvents(agent, "session?", { sessionId: id });
    expect(events.filter((e) => e.type !== "model")).toEqual([
      { type: "resuming", on: true },
      { type: "resuming", on: false },
      { type: "text", delta: id },
      { type: "done", reason: "end" },
    ]);
    expect(await released).toBe(true);
    expect(log()).toEqual([`close ${id}`, `closed ${id}`, `resume ${id}`]);
    // Open again: nothing to resume.
    expect(
      (await allEvents(agent, "ping", { sessionId: id })).some(
        (e) => e.type === "resuming",
      ),
    ).toBe(false);
  });

  test.each(["background:claude", "background:codex", "goes on"])(
    "%s: work goes on after the turn, so the session stays",
    async (prompt) => {
      const { agent } = closable();
      const id = said(await turn(agent, "session?"));
      await turn(agent, prompt);
      expect(await agent.release!("t1")).toBe(false);
      expect(said(await turn(agent, "session?"))).toBe(id);
    },
  );

  test("not during a turn, and not for an agent that cannot close", async () => {
    const { agent } = closable();
    const running = started(agent, "wait");
    await running.sent;
    expect(await agent.release!("t1")).toBe(false);
    agent.cancel("t1");
    await running.events;

    const other = make();
    await turn(other, "ping");
    expect(await other.release!("t1")).toBe(false);
  });
});

test("a session that cannot be resumed: a notice, a new session, and the turn ends normally", async () => {
  const events = await withSession(make(), "session?", { sessionId: "bad-1" });
  expect(events.map((e) => e.type)).toEqual([
    "notice",
    "session",
    "text",
    "done",
  ]);
  expect(events[0]).toMatchObject({
    type: "notice",
    text: expect.stringContaining("Could not resume the earlier session"),
  });
  expect(events[1]).toEqual({ type: "session", sessionId: said(events) });
  expect(said(events)).not.toBe("bad-1");
});

describe("SPEC-v2 step 5: the habi MCP server over ACP", () => {
  const withServer = () => {
    const listed = [createFakeAgent()];
    const agent = createAcpAgent({
      id: "claude",
      label: "Fake",
      command: [process.execPath, fake],
      permissions: ["supervised"],
      planMode: true,
      servers: [habiServer(startingHost(() => listed, "no"))],
    });
    agents.push(agent);
    return agent;
  };
  const listAgents = JSON.stringify([
    {
      id: "fake",
      label: "Fake",
      modelsKnown: true,
      models: [
        { id: "fake-fast", name: "Fake Fast" },
        { id: "fake-deep", name: "Fake Deep" },
      ],
      efforts: [],
      permissionModes: ["supervised", "auto-edits", "auto", "full"],
      planMode: true,
      reviewEnforcement: "agent-plan-mode",
      usageLimits: [],
    },
  ]);
  const tools =
    "get_context,list_agents,delegate_task,send_to_task,list_tasks,task_status,cancel_task";

  test("a session with tools lists them and calls list_agents", async () => {
    expect(said(await turn(withServer(), "tools?", { tools: true }))).toBe(
      `${tools} | ${listAgents}`,
    );
  });

  test("a session without tools (a child thread) is not declared the server", async () => {
    expect(said(await turn(withServer(), "tools?", { tools: false }))).toBe(
      "no habi server",
    );
  });

  test("a resumed session is declared the server again", async () => {
    expect(
      said(
        await turn(withServer(), "tools?", { tools: true, sessionId: "s-old" }),
      ),
    ).toBe(`${tools} | ${listAgents}`);
  });

  test("a tool call that names no session, or a session not declared the server, is rejected", async () => {
    const agent = withServer();
    expect(
      said(await turn(agent, "tools:nosession", { tools: true })),
    ).toContain("needs to know which ACP session the request is for");
    expect(said(await turn(agent, "tools:other", { tools: true }))).toContain(
      'rejected sessionId "other"',
    );
  });

  // REVIEW-acp X4: a session's permission to call tools ends with the session, the process, or its tools.
  const sessionOf = async (agent: Agent, threadId: string) =>
    said(await turn(agent, "session?", { threadId, tools: true }));

  test("X4: after forget, a call that names the old session is rejected", async () => {
    const agent = withServer();
    const old = await sessionOf(agent, "a");
    expect(
      said(
        await turn(agent, `tools:as:${old}`, { threadId: "b", tools: true }),
      ),
    ).toContain(listAgents); // still live
    agent.forget("a");
    expect(
      said(
        await turn(agent, `tools:as:${old}`, { threadId: "b", tools: true }),
      ),
    ).toContain(`rejected sessionId "${old}"`);
  });

  test("X4: after the process exits, a call that names a session of the old process is rejected", async () => {
    const agent = withServer();
    const old = await sessionOf(agent, "a");
    await turn(agent, "crash", { threadId: "c" });
    expect(
      said(
        await turn(agent, `tools:as:${old}`, { threadId: "b", tools: true }),
      ),
    ).toContain(`rejected sessionId "${old}"`);
  });

  test("X4: a session made without the servers gets no permission from a later prompt with tools", async () => {
    const agent = withServer();
    const child = said(
      await turn(agent, "session?", { threadId: "a", tools: false }),
    );
    await turn(agent, "ping", { threadId: "a", tools: true });
    expect(
      said(
        await turn(agent, `tools:as:${child}`, { threadId: "b", tools: true }),
      ),
    ).toContain(`rejected sessionId "${child}"`);
  });

  test("X4: a session prompted again with tools: false loses its permission", async () => {
    const agent = withServer();
    await sessionOf(agent, "a");
    expect(
      said(await turn(agent, "tools?", { threadId: "a", tools: false })),
    ).toContain("rejected sessionId");
  });
});

// SPEC-phase2 step 14: AskUserQuestion comes as a form elicitation, shown in the approval queue.
describe("questionnaire form", () => {
  test("the form's fields reach the UI, and the picks go back to the agent", async () => {
    const agent = make();
    const events = await answering(agent, "ask", (r) => {
      agent.respond("t1", r.id, "accept", {
        question_0: "Bun",
        question_0_custom: "with tests",
        question_1: ["Docs"],
      });
      return undefined;
    });
    expect(events.find((e) => e.type === "approval-request")).toMatchObject({
      request: {
        toolCallId: "q1",
        title: "Please answer the following questions.",
        options: [
          { id: "accept", kind: "allow" },
          { id: "decline", kind: "reject" },
        ],
        form: [
          {
            key: "question_0",
            kind: "single",
            title: "Stack",
            description: "Which runtime?",
            options: [
              { value: "Bun", label: "Bun", description: "fast" },
              { value: "Node", label: "Node" },
            ],
          },
          { key: "question_0_custom", kind: "text", title: "Other" },
          {
            key: "question_1",
            kind: "multi",
            title: "Extras",
            options: [
              { value: "Tests", label: "Tests" },
              { value: "Docs", label: "Docs" },
            ],
          },
        ],
      },
    });
    expect(JSON.parse(said(events))).toEqual({
      action: "accept",
      content: {
        question_0: "Bun",
        question_0_custom: "with tests",
        question_1: ["Docs"],
      },
    });
  });

  test("Esc (decline) tells the agent the user skipped; the turn goes on", async () => {
    const events = await answering(make(), "ask", () => "decline");
    expect(JSON.parse(said(events))).toEqual({ action: "decline" });
    expect(events.at(-1)).toEqual({ type: "done", reason: "end" });
  });
});

test("a handoff goes as its own text block before the prompt (SPEC-phase2 step 25)", async () => {
  const events: AgentEvent[] = [];
  await make().prompt(
    {
      threadId: "t1",
      cwd: process.cwd(),
      text: "context?",
      context: "<chat-history-summary>\nearlier",
      permission: "supervised",
      plan: false,
    },
    (e) => events.push(e),
  );
  expect(said(events)).toBe(
    "2 text blocks; first: <chat-history-summary>\nearlier",
  );
});

test("an @path of a file in the folder also goes as a resource link; other @words do not (SPEC-phase2 step 17)", async () => {
  const dir = (await import("node:fs")).mkdtempSync(join(tmpdir(), "habi-at-"));
  await Bun.write(join(dir, "src/a b.ts"), "x");
  await Bun.write(join(dir, "README.md"), "x");
  const events: AgentEvent[] = [];
  const outside = `${dir}-outside.txt`; // a real file, but not in the folder
  await Bun.write(outside, "x");
  const text = `links? @README.md, @nope.txt and @../${outside.split("/").pop()}; ask @alice`;
  await make().prompt(
    { threadId: "t1", cwd: dir, text, permission: "supervised", plan: false },
    (e) => events.push(e),
  );
  expect(said(events)).toBe(
    `links: README.md file://${join(dir, "README.md")}`,
  );
});

test("a pasted text attachment goes as an embedded text resource (SPEC-phase2 step 19)", async () => {
  const events: AgentEvent[] = [];
  const images = [{ name: "pasted text 1", text: "z".repeat(40_000) }];
  await make().prompt(
    {
      threadId: "t1",
      cwd: process.cwd(),
      text: "resources?",
      images,
      permission: "supervised",
      plan: false,
    },
    (e) => events.push(e),
  );
  expect(said(events)).toBe("resources: habi:paste/1 40000");
});

test("quota/status_update: the agent keeps each limit's use and reset time, and says it changed (SPEC-phase2 step 16)", async () => {
  const agent = make();
  let seen = 0; // the limits a listener sees: commands also signal a change
  agent.onChange?.(() => (seen = agent.limits?.length ?? 0));
  await turn(agent, "quota");
  expect(agent.limits).toEqual([
    {
      label: "Current session",
      pool: "plan",
      window: "PT5H",
      usedPercent: 62,
      resetsAt: "2026-12-20T18:00:00Z",
    },
    {
      label: "Week",
      pool: "plan",
      window: "P7D",
      usedPercent: 20,
      resetsAt: "2026-12-24T00:00:00Z",
    },
  ]);
  expect(seen).toBe(2);
});

test("effort: the agent lists its levels; the thread's effort is set before the prompt; an unknown one gives a notice (SPEC-phase2 step 18)", async () => {
  const agent = make();
  expect(said(await turn(agent, "effort?", { effort: "high" }))).toBe("high");
  expect(agent.efforts).toEqual([
    { id: "default", name: "Default" },
    { id: "low", name: "Low" },
    { id: "high", name: "High" },
  ]);
  expect(agent.models.map((m) => m.id)).toContain(agent.effortsModel!);
  const events = await allEvents(agent, "effort?", { effort: "max" });
  expect(events).toContainEqual({
    type: "notice",
    text: "The agent does not offer the effort max; this turn uses high.",
  });
});

describe("listModels", () => {
  const dir = () => mkdtempSync(join(tmpdir(), "habi-models-"));
  test("reads the models in a session it deletes, and leaves no process of an unused agent", async () => {
    const at = dir();
    const [log, pid] = [join(at, "log"), join(at, "pid")];
    const agent = make({ env: { FAKE_LOG: log, FAKE_PID_FILE: pid } });
    let changes = 0;
    agent.onChange!(() => changes++);
    await agent.listModels!(process.cwd());
    expect(agent.models.map((m) => m.id)).toEqual(["fake-a", "fake-b"]);
    expect(changes).toBeGreaterThan(0);
    const [made, deleted] = readFileSync(log, "utf8").trim().split("\n");
    expect(deleted).toBe(made!.replace("new", "delete"));
    const process0 = Number(readFileSync(pid, "utf8").split(" ")[0]);
    expect(() => process.kill(process0, 0)).toThrow();
  });
  test("a running agent keeps its process and its thread's session", async () => {
    const agent = make();
    const before = await turn(agent, "session?");
    await agent.listModels!(process.cwd());
    expect(await turn(agent, "session?")).toEqual(before);
  });
  test("says why there are none: no sign-in, no answer in time, no program", async () => {
    await expect(
      make({ env: { FAKE_SIGNED_OUT: "1" } }).listModels!("/"),
    ).rejects.toThrow(NOT_SIGNED_IN);
    const pid = join(dir(), "pid");
    await expect(
      make({
        env: { FAKE_NO_INIT: "1", FAKE_PID_FILE: pid },
        modelsMs: 400,
      }).listModels!("/"),
    ).rejects.toThrow("did not answer");
    const process0 = Number(readFileSync(pid, "utf8").split(" ")[0]);
    expect(() => process.kill(process0, 0)).toThrow(); // stopped, not left behind
    await expect(
      make({ command: ["/no/such/adapter"] }).listModels!("/"),
    ).rejects.toThrow("Could not start the agent");
  });
});

describe("sessions started outside habi (SPEC-phase2 step 13)", () => {
  test("listSessions gives the folder's earlier sessions", async () => {
    const agent = make();
    expect(await agent.listSessions?.("/work")).toEqual([
      {
        sessionId: "old-1",
        title: "fix the build",
        updatedAt: "2026-12-19T10:00:00Z",
      },
      { sessionId: "old-2", updatedAt: "2026-12-18T10:00:00Z" },
    ]);
  });
  test("listSessions rejects with the reason when the agent cannot start, so it never looks like an empty list", async () => {
    const agent = createAcpAgent({
      id: "gone",
      label: "Gone",
      command: ["/no/such/adapter"],
      permissions: [],
      planMode: false,
    });
    await expect(agent.listSessions!("/work")).rejects.toThrow(
      "Could not start the agent",
    );
  });
  test("restart() returns only when the old process is gone, also one that needs SIGKILL", async () => {
    const agent = make({ env: { FAKE_STUBBORN: "1" } });
    expect((await turn(agent, "ping")).at(-1)?.type).toBe("done");
    await agent.restart!();
    expect((await turn(agent, "ping")).at(-1)?.type).toBe("done");
  });
  test("load replays the history as events (user chunks as user events); the next prompt goes on in that session", async () => {
    const agent = make();
    const events: AgentEvent[] = [];
    await agent.load?.(
      {
        threadId: "t9",
        cwd: process.cwd(),
        permission: "supervised",
        plan: false,
        sessionId: "old-1",
      },
      (e) => events.push(e),
    );
    expect(events).toEqual([
      { type: "user", text: "why does " },
      { type: "user", text: "the build fail?" },
      { type: "text", delta: "A missing import." },
    ]);
    // No saved id: only the session that load kept for the thread can answer old-1 (not a resume).
    expect(said(await turn(agent, "session?", { threadId: "t9" }))).toBe(
      "old-1",
    );
  });
  test("a load that fails gives an error event", async () => {
    const agent = make();
    const events: AgentEvent[] = [];
    await agent.load?.(
      {
        threadId: "t9",
        cwd: process.cwd(),
        permission: "supervised",
        plan: false,
        sessionId: "bad-1",
      },
      (e) => events.push(e),
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "error" });
  });
});

describe("handoff delivery (audit findings 2 and 3)", () => {
  const ask = (
    agent: Agent,
    sessionId: string | undefined,
    threadId = "t1",
  ) => {
    const events: AgentEvent[] = [];
    return agent
      .prompt(
        {
          threadId,
          cwd: process.cwd(),
          text: "context?",
          context: "<partial>",
          fullContext: "<full>",
          sessionId,
          permission: "supervised",
          plan: false,
        },
        (e) => events.push(e),
      )
      .then(() => events);
  };
  test("a resumed session gets the partial history, and the agent says the context was sent", async () => {
    const events = await ask(make(), "x-1");
    expect(said(events)).toBe("2 text blocks; first: <partial>");
    expect(events).toContainEqual({ type: "context-sent" });
  });
  test("when the resume fails, the new session gets the full history", async () => {
    expect(said(await ask(make(), "bad-1"))).toBe(
      "2 text blocks; first: <full>",
    );
  });
  test("also when open() made the new session first", async () => {
    const agent = make();
    await agent.open?.({
      threadId: "t1",
      cwd: process.cwd(),
      permission: "supervised",
      plan: false,
      sessionId: "bad-1",
    });
    expect(said(await ask(agent, "bad-1"))).toBe(
      "2 text blocks; first: <full>",
    );
  });
  test("a turn cancelled before its prompt sends no context-sent", async () => {
    const agent = make();
    const events: AgentEvent[] = [];
    const run = agent.prompt(
      {
        threadId: "t1",
        cwd: process.cwd(),
        text: "context?",
        context: "<partial>",
        permission: "supervised",
        plan: false,
      },
      (e) => events.push(e),
    );
    agent.cancel("t1");
    await run;
    expect(events).not.toContainEqual({ type: "context-sent" });
  });
});

describe("SPEC-phase3 part B: general ACP client (steps 12a, 12b, 12c)", () => {
  test("step 12a: modes: null never sends session/set_mode", async () => {
    const agent = make({
      modes: null,
      permissions: [],
      planMode: false,
      env: { FAKE_NO_MODES: "1" },
    });
    expect(said(await turn(agent, "ping"))).toBe("pong");
    expect(
      said(await turn(agent, "ping", { permission: "full", plan: true })),
    ).toBe("pong");
  });

  test("step 12b: falls back to session/load when session/resume is unsupported, without replaying duplicate history", async () => {
    const agent = make({ env: { FAKE_NO_RESUME: "1" } });
    const events = await withSession(agent, "session?", {
      sessionId: "saved-99",
    });
    expect(said(events)).toBe("saved-99");
    expect(events.some((e) => e.type === "notice")).toBe(false);
    expect(events.some((e) => e.type === "user")).toBe(false); // silent reopen drops replayed chunks
  });

  test("step 12a/16: legacy models block populates agent.models and uses session/set_model", async () => {
    const agent = make({ env: { FAKE_LEGACY_MODELS: "1" } });
    const first = await allEvents(agent, "model?");
    expect(said(first)).toBe("legacy-a");
    expect(agent.models).toEqual([
      { id: "legacy-a", name: "Legacy A" },
      { id: "legacy-b", name: "Legacy B" },
    ]);
    expect(said(await allEvents(agent, "model?", { model: "legacy-b" }))).toBe(
      "legacy-b",
    );
  });

  test("step 12c: local HTTP MCP server serves habi tools with bearer token and rejects unauthenticated calls", async () => {
    const host = startingHost(() => [
      createFakeAgent({ id: "codex", label: "Codex" }),
    ]);
    const agent = make({ httpMcp: { host } });
    expect(said(await turn(agent, "http-tools?", { tools: true }))).toContain(
      "Codex",
    );
    expect(said(await turn(agent, "http-tools:notoken", { tools: true }))).toBe(
      "status 401",
    );
    expect(
      said(
        await turn(agent, "http-tools?", {
          threadId: "t-notools",
          tools: false,
        }),
      ),
    ).toBe("no http habi server");
  });
});
