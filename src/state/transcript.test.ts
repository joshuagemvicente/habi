import { expect, test } from "bun:test";
import type { ToolCall } from "../agents/types";
import { clock, diffPreview, diffStat, fileDiffs, foldedByDefault, isFoldable, shortenMiddle, tail, timeOfDay, transcriptBlocks } from "./transcript";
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

// REVIEW-acp C3/C4 and F3: the diff helpers parse the patch, so every file counts and markers are no rows.
test("diffStat counts every file of a patch, also a removed line that starts with --", () => {
  const two = "--- a/a.ts\n+++ b/a.ts\n@@ -1,1 +1,1 @@\n--- x\n+y\n--- a/c.ts\n+++ b/c.ts\n@@ -0,0 +1,2 @@\n+c\n+d";
  expect(diffStat(two)).toBe("+3 −1");
  expect(diffStat("--- a/a\n+++ b/a\n@@ -1,1 +1,9 @@\n+x")).toBe("+0 −0"); // a broken count: no throw
});

test("fileDiffs splits a patch per file, with its path and unified-view height", () => {
  const two = "--- a/a.ts\n+++ b/a.ts\n@@ -1,1 +1,1 @@\n-x\n+y\n--- a/c.ts\n+++ b/c.ts\n@@ -0,0 +1,2 @@\n+c\n+d";
  expect(fileDiffs(two)).toEqual([
    { path: "a.ts", diff: "--- a/a.ts\n+++ b/a.ts\n@@ -1,1 +1,1 @@\n-x\n+y", rows: 3 },
    { path: "c.ts", diff: "--- a/c.ts\n+++ b/c.ts\n@@ -0,0 +1,2 @@\n+c\n+d", rows: 3 },
  ]);
});

test("diffPreview numbers the rows and skips the no-newline marker", () => {
  const diff = "--- a/z\n+++ b/z\n@@ -1,2 +1,2 @@\n a\n-b\n\\ No newline at end of file\n+c\n\\ No newline at end of file";
  expect(diffPreview(diff, 6)).toEqual({
    rows: [
      { n: 1, sign: " ", text: "a" },
      { n: 2, sign: "-", text: "b" },
      { n: 2, sign: "+", text: "c" },
    ],
    hidden: 0,
  });
});
