import { expect, test } from "bun:test";
import type { ToolCall } from "../agents/types";
import { clock, foldedByDefault, isFoldable, shortenMiddle, tail, timeOfDay, transcriptBlocks } from "./transcript";
import type { Message } from "./types";

const call = (id: string, extra: Partial<ToolCall> = {}): Message => ({
  role: "tool",
  call: { id, title: id, kind: "read", status: "done", ...extra },
});

test("consecutive tool calls become one run; a lone one stays a message", () => {
  const messages: Message[] = [
    { role: "user", text: "hi", at: 0 },
    call("a"),
    call("b"),
    call("c"),
    { role: "agent", text: "ok", streaming: false, at: 0 },
    call("d"),
  ];
  const blocks = transcriptBlocks(messages);
  expect(blocks.map((b) => b.kind)).toEqual(["message", "run", "message", "message"]);
  expect(blocks[1]).toMatchObject({ kind: "run", index: 1 });
  expect(blocks[1]!.kind === "run" && blocks[1]!.calls.map((c) => c.id)).toEqual(["a", "b", "c"]);
  expect(blocks[3]).toMatchObject({ kind: "message", index: 5 });
});

test("thoughts, runs and tool calls with output or a diff fold, and start folded", () => {
  const [thought, run, plain, withOutput] = transcriptBlocks([
    { role: "thought", text: "hm", streaming: false, at: 0, ms: 1000 },
    call("a"),
    call("b"),
    { role: "agent", text: "x", streaming: false, at: 0 },
    call("c"),
    { role: "agent", text: "y", streaming: false, at: 0 },
    call("d", { output: "line" }),
  ]).filter((b) => b.kind === "run" || b.message.role !== "agent");
  expect([thought, run, plain, withOutput].map((b) => isFoldable(b!))).toEqual([true, true, false, true]);
  expect([thought, run, plain, withOutput].map((b) => foldedByDefault(b!))).toEqual([true, true, false, true]);
});

test("clock, timeOfDay, tail and shortenMiddle format for the transcript", () => {
  expect(clock(42_000)).toBe("0:42");
  expect(clock(3_723_000)).toBe("1:02:03");
  expect(timeOfDay(new Date(2026, 11, 16, 9, 5).getTime())).toBe("09:05");
  expect(tail("a\nb\nc\nd\n", 2)).toEqual({ lines: ["c", "d"], hidden: 2 });
  expect(tail("a", 3)).toEqual({ lines: ["a"], hidden: 0 });
  expect(shortenMiddle("src/settings/page.tsx", 12)).toBe("src/s…ge.tsx");
  expect(shortenMiddle("short", 12)).toBe("short");
});
