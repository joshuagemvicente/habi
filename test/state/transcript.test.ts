import { expect, test } from "bun:test";
import type { ToolCall } from "../../src/agents/types";
import { seedThreads } from "../fixtures/sample";
import {
  clock,
  diffCallId,
  diffPreview,
  diffTarget,
  diffStat,
  fileDiffs,
  foldedByDefault,
  isFoldable,
  shortenMiddle,
  tail,
  timeOfDay,
  transcriptBlocks,
} from "../../src/state/transcript";
import type { Message } from "../../src/state/types";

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
  expect(blocks.map((b) => b.kind)).toEqual([
    "message",
    "run",
    "message",
    "message",
  ]);
  expect(blocks[1]).toMatchObject({ kind: "run", index: 1 });
  expect(
    blocks[1]!.kind === "run" && blocks[1]!.calls.map((c) => c.id),
  ).toEqual(["a", "b", "c"]);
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
  expect([thought, run, plain, withOutput].map((b) => isFoldable(b!))).toEqual([
    true,
    true,
    false,
    true,
  ]);
  expect(
    [thought, run, plain, withOutput].map((b) => foldedByDefault(b!)),
  ).toEqual([true, true, false, true]);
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
  const two =
    "--- a/a.ts\n+++ b/a.ts\n@@ -1,1 +1,1 @@\n--- x\n+y\n--- a/c.ts\n+++ b/c.ts\n@@ -0,0 +1,2 @@\n+c\n+d";
  expect(diffStat(two)).toBe("+3 −1");
  expect(diffStat("--- a/a\n+++ b/a\n@@ -1,1 +1,9 @@\n+x")).toBe("+0 −0"); // a broken count: no throw
});

test("fileDiffs splits a patch per file, with its path and unified-view height", () => {
  const two =
    "--- a/a.ts\n+++ b/a.ts\n@@ -1,1 +1,1 @@\n-x\n+y\n--- a/c.ts\n+++ b/c.ts\n@@ -0,0 +1,2 @@\n+c\n+d";
  expect(fileDiffs(two)).toEqual([
    {
      path: "a.ts",
      diff: "--- a/a.ts\n+++ b/a.ts\n@@ -1,1 +1,1 @@\n-x\n+y",
      rows: 3,
      splitRows: 2,
    },
    {
      path: "c.ts",
      diff: "--- a/c.ts\n+++ b/c.ts\n@@ -0,0 +1,2 @@\n+c\n+d",
      rows: 3,
      splitRows: 3,
    },
  ]);
  // context, a change of 1 removed and 3 added lines, context: 1 + 1 + 3 + 1 rows split
  expect(
    fileDiffs("--- a/b\n+++ b/b\n@@ -1,3 +1,5 @@\n a\n-b\n+c\n+d\n+e\n f")[0]!
      .splitRows,
  ).toBe(6);
});

test("a subagent's calls nest under its Task call, which keeps its own block (no run)", () => {
  const tool = (id: string, parentId?: string): Message => ({
    role: "tool",
    call: { id, title: id, kind: "read", status: "done", parentId },
  });
  const blocks = transcriptBlocks([
    tool("a"),
    tool("task1"),
    tool("r1", "task1"),
    tool("r2", "task1"),
    tool("b"),
    tool("c"),
    tool("x", "gone"),
  ]);
  expect(
    blocks.map((b) =>
      b.kind === "run"
        ? `run(${b.calls.map((c) => c.id)})`
        : `${(b.message as { call: ToolCall }).call.id}${b.nested ? `[${b.nested.map((c) => c.id)}]` : ""}`,
    ),
  ).toEqual([
    "a",
    "task1[r1,r2]",
    "run(b,c,x)", // x names no call of the thread: a call of its own
  ]);
  expect(isFoldable(blocks[1]!)).toBe(true);
});

test("diffCallId: the call named if it has a diff, else the latest call with a diff", () => {
  const call = (id: string, diff?: string): ToolCall => ({
    id,
    title: id,
    kind: "edit",
    status: "done",
    diff,
  });
  const calls = [call("a", "d"), call("b", "d"), call("c")];
  expect(diffCallId(calls)).toBe("b");
  expect(diffCallId(calls, "a")).toBe("a");
  expect(diffCallId(calls, "c")).toBeUndefined();
  expect(diffCallId([])).toBeUndefined();
});

test("diffPreview shows the first file only; the other files' rows count as hidden", () => {
  const two =
    "--- a/a.ts\n+++ b/a.ts\n@@ -1,1 +1,1 @@\n-x\n+y\n--- a/c.ts\n+++ b/c.ts\n@@ -0,0 +1,2 @@\n+c\n+d";
  expect(diffPreview(two, 6)).toEqual({
    rows: [
      { n: 1, sign: "-", text: "x" },
      { n: 1, sign: "+", text: "y" },
    ],
    hidden: 2,
  });
});

test("diffTarget: the cursor's edit, else the asked edit (also a child's), else the latest", () => {
  const [demo, waiting] = seedThreads; // demo: edits e0 and e2; waiting: edit e1 asks for approval
  expect(diffTarget(demo!, [], "e0")).toEqual({
    threadId: demo!.id,
    toolCallId: "e0",
  });
  expect(diffTarget(demo!, [], undefined)).toEqual({
    threadId: demo!.id,
    toolCallId: "e2",
  });
  expect(diffTarget(waiting!, [], undefined)).toEqual({
    threadId: waiting!.id,
    toolCallId: "e1",
  });
  // A child that asks about its edit wins over the parent's own latest edit.
  expect(
    diffTarget(demo!, [{ ...waiting!, parentId: demo!.id }], undefined),
  ).toEqual({ threadId: waiting!.id, toolCallId: "e1" });
  // An approval for a call with no diff (a command) does not count.
  expect(
    diffTarget(
      demo!,
      [{ ...waiting!, approval: { ...waiting!.approval!, toolCallId: "s3" } }],
      undefined,
    ),
  ).toEqual({ threadId: demo!.id, toolCallId: "e2" });
  expect(diffTarget({ ...demo!, messages: [] }, [], undefined)).toBeUndefined();
});

test("diffPreview numbers the rows and skips the no-newline marker", () => {
  const diff =
    "--- a/z\n+++ b/z\n@@ -1,2 +1,2 @@\n a\n-b\n\\ No newline at end of file\n+c\n\\ No newline at end of file";
  expect(diffPreview(diff, 6)).toEqual({
    rows: [
      { n: 1, sign: " ", text: "a" },
      { n: 2, sign: "-", text: "b" },
      { n: 2, sign: "+", text: "c" },
    ],
    hidden: 0,
  });
});

test("blocks of a thread's end keep their place in the whole thread", () => {
  const notice = (text: string): Message => ({ role: "notice", text });
  const all = [notice("a"), notice("b"), notice("c")];
  expect(transcriptBlocks(all.slice(1), 1)).toEqual(
    transcriptBlocks(all).slice(1),
  );
});
