import { describe, expect, test } from "bun:test";
import { bufferEvents } from "./buffer";
import { createMockAgent } from "./mock";
import type { AgentEvent, ApprovalRequest, PermissionMode, PromptRequest } from "./types";

const request = (text: string, extra: Partial<PromptRequest> = {}): PromptRequest => ({
  threadId: "t1",
  cwd: "/tmp",
  text,
  permission: "supervised" as PermissionMode,
  plan: false,
  ...extra,
});

/** Runs one mock turn to the end; answers an approval with `answer` if one comes. */
async function run(text: string, extra: Partial<PromptRequest> = {}, answer?: string) {
  const agent = createMockAgent({ tickMs: 1 });
  const events: AgentEvent[] = [];
  await agent.prompt(request(text, extra), (event) => {
    events.push(event);
    if (event.type === "approval-request" && answer) agent.respond("t1", event.request.id, answer);
  });
  return events;
}

const calls = (events: AgentEvent[]) => events.flatMap((e) => (e.type === "tool-call" ? [e.call] : []));

describe("bufferEvents", () => {
  test("merges neighbouring deltas and flushes after the timer", async () => {
    const batches: AgentEvent[][] = [];
    const buffer = bufferEvents((events) => batches.push(events), 5);
    buffer.push({ type: "text", delta: "a" });
    buffer.push({ type: "text", delta: "b" });
    buffer.push({ type: "thought", delta: "c" });
    buffer.push({ type: "text", delta: "d" });
    expect(batches).toEqual([]);
    await Bun.sleep(15);
    expect(batches).toEqual([[{ type: "text", delta: "ab" }, { type: "thought", delta: "c" }, { type: "text", delta: "d" }]]);
  });

  test("done, error and approval-request flush at once", () => {
    const batches: AgentEvent[][] = [];
    const buffer = bufferEvents((events) => batches.push(events), 1000);
    buffer.push({ type: "text", delta: "a" });
    buffer.push({ type: "done", reason: "end" });
    expect(batches).toEqual([[{ type: "text", delta: "a" }, { type: "done", reason: "end" }]]);
  });

  test("a burst of text comes out over several ticks, at most an eighth of it each; a later event waits its turn (SPEC-phase2 10c)", async () => {
    const batches: AgentEvent[][] = [];
    const buffer = bufferEvents((events) => batches.push(events), 5);
    const burst = "x".repeat(240); // as Claude: about 220 characters in 8 ms
    buffer.push({ type: "text", delta: burst });
    buffer.push({ type: "tool-call", call: { id: "c1", title: "ls", kind: "execute", status: "running" } });
    await Bun.sleep(200);
    const texts = batches.flat().flatMap((e) => (e.type === "text" ? [e.delta] : []));
    expect(texts.join("")).toBe(burst);
    expect(texts.length).toBeGreaterThanOrEqual(5);
    expect(batches.filter((b) => b.some((e) => e.type === "text")).length).toBeGreaterThanOrEqual(5); // over several ticks
    expect(Math.max(...texts.map((t) => t.length))).toBeLessThanOrEqual(30);
    expect(batches.flat().at(-1)?.type).toBe("tool-call"); // only after all the text
    expect(batches.at(-1)!.filter((e) => e.type === "tool-call")).toHaveLength(1);
  });

  test("one tick's budget covers all its text, also text split by a thought", async () => {
    const batches: AgentEvent[][] = [];
    const buffer = bufferEvents((events) => batches.push(events), 5);
    buffer.push({ type: "text", delta: "a".repeat(10) });
    buffer.push({ type: "thought", delta: "c" });
    buffer.push({ type: "text", delta: "b".repeat(100) }); // 110 wait: 14 this tick
    await Bun.sleep(8);
    const first = batches[0]!.flatMap((e) => (e.type === "text" ? [e.delta] : [])).join("");
    expect(first).toBe(`${"a".repeat(10)}bbbb`);
  });

  test("done flushes paced text at once", () => {
    const batches: AgentEvent[][] = [];
    const buffer = bufferEvents((events) => batches.push(events), 1000);
    buffer.push({ type: "text", delta: "y".repeat(500) });
    buffer.push({ type: "done", reason: "end" });
    expect(batches).toEqual([[{ type: "text", delta: "y".repeat(500) }, { type: "done", reason: "end" }]]);
  });

  test("stop flushes the rest and the timer does not fire again", async () => {
    const batches: AgentEvent[][] = [];
    const buffer = bufferEvents((events) => batches.push(events), 5);
    buffer.push({ type: "text", delta: "a" });
    buffer.stop();
    await Bun.sleep(15);
    expect(batches).toEqual([[{ type: "text", delta: "a" }]]);
  });
});

describe("mock agent", () => {
  test("a plain prompt streams a markdown reply and ends with done", async () => {
    const events = await run("hello");
    const text = events.flatMap((e) => (e.type === "text" ? [e.delta] : [])).join("");
    expect(events[0]?.type).toBe("thought");
    expect(text).toContain("```ts");
    expect(events.at(-1)).toEqual({ type: "done", reason: "end" });
  });

  test("edit asks for approval; allow applies the edit", async () => {
    const events = await run("edit the settings", {}, "allow-once");
    const approval = events.find((e) => e.type === "approval-request") as { request: ApprovalRequest };
    // F-32: the ids and labels of claude-agent-acp 0.118.1 for a file edit.
    expect(approval.request.options.map((o) => [o.id, o.label])).toEqual([
      ["allow-once", "Yes"],
      ["allow-with-updates", "Yes, allow all edits during this session"],
      ["reject", "No"],
    ]);
    expect(calls(events).filter((c) => c.kind === "edit").map((c) => c.status)).toEqual(["pending", "done"]);
    expect(events.at(-1)).toEqual({ type: "done", reason: "end" });
  });

  test("edit rejected leaves the edit rejected", async () => {
    const events = await run("edit", {}, "reject");
    expect(calls(events).filter((c) => c.kind === "edit").at(-1)?.status).toBe("rejected");
    expect(events.at(-1)?.type).toBe("done");
  });

  test("auto-edits applies the edit without asking", async () => {
    const events = await run("edit", { permission: "auto-edits" });
    expect(events.some((e) => e.type === "approval-request")).toBe(false);
    expect(calls(events).filter((c) => c.kind === "edit").at(-1)?.status).toBe("done");
  });

  test("plan mode sends a plan and changes no files", async () => {
    const events = await run("edit", { plan: true });
    expect(events.some((e) => e.type === "plan")).toBe(true);
    expect(calls(events).some((c) => c.kind === "edit")).toBe(false);
  });

  test("run asks before the command, then shows an execute call with 15 output lines", async () => {
    const events = await run("run the tests", {}, "allow-once");
    const approval = events.find((e) => e.type === "approval-request") as { request: ApprovalRequest };
    expect(approval.request.options.map((o) => o.label)).toEqual(["Yes", "Yes, and don't ask again for bun test commands", "No"]);
    const call = calls(events).at(-1)!;
    expect(call).toMatchObject({ kind: "execute", status: "done", summary: "exit 0 · 0:02" });
    expect(call.output?.split("\n")).toHaveLength(15);
  });

  test("auto-edits still asks before a command; auto and full do not", async () => {
    const asks = async (permission: PermissionMode) =>
      (await run("run", { permission }, "reject")).some((e) => e.type === "approval-request");
    expect([await asks("auto-edits"), await asks("auto"), await asks("full")]).toEqual([true, false, false]);
    expect(calls(await run("run", {}, "reject")).at(-1)?.status).toBe("rejected");
  });

  test("image sends the sample image", async () => {
    const image = (await run("show an image")).find((e) => e.type === "image");
    expect(image).toMatchObject({ image: { name: "sample.png" } });
    expect(await Bun.file((image as { image: { source: string } }).image.source).exists()).toBe(true);
  });

  test("fail ends with an error and no done", async () => {
    const events = await run("fail");
    expect(events.at(-1)).toMatchObject({ type: "error", kind: "other" });
    expect(events.some((e) => e.type === "done")).toBe(false);
  });

  test("demo has five tool calls in a row", async () => {
    const events = await run("demo");
    const start = events.findIndex((e) => e.type === "tool-call");
    expect(events.slice(start, start + 5).every((e) => e.type === "tool-call")).toBe(true);
  });

  test("cancel ends the turn with done cancelled", async () => {
    const agent = createMockAgent({ tickMs: 1 });
    const events: AgentEvent[] = [];
    const turn = agent.prompt(request("hello"), (e) => events.push(e));
    agent.cancel("t1");
    await turn;
    expect(events).toEqual([{ type: "done", reason: "cancelled" }]);
  });

  test("a second prompt in a running thread is an error; the first turn goes on", async () => {
    const agent = createMockAgent({ tickMs: 1 });
    const first: AgentEvent[] = [];
    const second: AgentEvent[] = [];
    const turn = agent.prompt(request("hello"), (e) => first.push(e));
    await agent.prompt(request("again"), (e) => second.push(e));
    await turn;
    expect(second).toEqual([{ type: "error", message: "A turn is already running in this thread.", kind: "other" }]);
    expect(first.at(-1)).toEqual({ type: "done", reason: "end" });
  });

  test("dispose resolves running turns without more events", async () => {
    const agent = createMockAgent({ tickMs: 1 });
    const events: AgentEvent[] = [];
    const turn = agent.prompt(request("hello"), (e) => events.push(e));
    await agent.dispose();
    await turn;
    expect(events).toEqual([]);
  });
});
