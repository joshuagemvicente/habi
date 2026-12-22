import { describe, expect, test } from "bun:test";
import { bufferEvents } from "../../src/agents/buffer";
import type { AgentEvent } from "../../src/agents/types";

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
    expect(batches).toEqual([
      [
        { type: "text", delta: "ab" },
        { type: "thought", delta: "c" },
        { type: "text", delta: "d" },
      ],
    ]);
  });

  test("done, error and approval-request flush at once", () => {
    const batches: AgentEvent[][] = [];
    const buffer = bufferEvents((events) => batches.push(events), 1000);
    buffer.push({ type: "text", delta: "a" });
    buffer.push({ type: "done", reason: "end" });
    expect(batches).toEqual([
      [
        { type: "text", delta: "a" },
        { type: "done", reason: "end" },
      ],
    ]);
  });

  test("a burst of text comes out over several ticks, at most an eighth of it each; a later event waits its turn", async () => {
    const batches: AgentEvent[][] = [];
    const buffer = bufferEvents((events) => batches.push(events), 5);
    const burst = "x".repeat(240);
    buffer.push({ type: "text", delta: burst });
    buffer.push({
      type: "tool-call",
      call: { id: "c1", title: "ls", kind: "execute", status: "running" },
    });
    await Bun.sleep(200);
    const texts = batches
      .flat()
      .flatMap((e) => (e.type === "text" ? [e.delta] : []));
    expect(texts.join("")).toBe(burst);
    expect(texts.length).toBeGreaterThanOrEqual(5);
    expect(
      batches.filter((b) => b.some((e) => e.type === "text")).length,
    ).toBeGreaterThanOrEqual(5);
    expect(Math.max(...texts.map((t) => t.length))).toBeLessThanOrEqual(30);
    expect(batches.flat().at(-1)?.type).toBe("tool-call");
    expect(batches.at(-1)!.filter((e) => e.type === "tool-call")).toHaveLength(
      1,
    );
  });

  test("one tick's budget covers all its text, also text split by a thought", async () => {
    const batches: AgentEvent[][] = [];
    const buffer = bufferEvents((events) => batches.push(events), 5);
    buffer.push({ type: "text", delta: "a".repeat(10) });
    buffer.push({ type: "thought", delta: "c" });
    buffer.push({ type: "text", delta: "b".repeat(100) });
    await Bun.sleep(8);
    const first = batches[0]!
      .flatMap((e) => (e.type === "text" ? [e.delta] : []))
      .join("");
    expect(first).toBe(`${"a".repeat(10)}bbbb`);
  });

  test("done flushes paced text at once", () => {
    const batches: AgentEvent[][] = [];
    const buffer = bufferEvents((events) => batches.push(events), 1000);
    buffer.push({ type: "text", delta: "y".repeat(500) });
    buffer.push({ type: "done", reason: "end" });
    expect(batches).toEqual([
      [
        { type: "text", delta: "y".repeat(500) },
        { type: "done", reason: "end" },
      ],
    ]);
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
