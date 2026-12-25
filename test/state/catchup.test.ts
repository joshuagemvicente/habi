import { expect, test } from "bun:test";
import { defaultSettings } from "../../src/core/settings";
import { catchUp } from "../../src/state/catchup";
import type { Message, Thread } from "../../src/state/types";
import { sampleState } from "../fixtures/sample";

const user = (text: string, at = 1000, over = {}): Message => ({
  ...{ role: "user", text, at, ...over },
});
const agent = (text: string, at = 2000): Message => ({
  ...{ role: "agent", text, at, streaming: false },
});
const end = (reason: "end" | "cancelled" | "error" = "end"): Message => ({
  ...{ role: "turn-end", reason, ms: 5 },
});
const error = (text: string): Message => ({ role: "error", text });
const plan = (...status: ("pending" | "running" | "done")[]): Message => ({
  role: "plan",
  entries: status.map((s, i) => ({ text: `step ${i}`, status: s })),
});
const thread = (messages: Message[], over: Partial<Thread> = {}): Thread => ({
  ...sampleState(defaultSettings).threads[0]!,
  ...{ status: "idle", approval: null, plan: false, task: undefined },
  ...{ turnStartedAt: null, messages, ...over },
});
const stage = (messages: Message[], over: Partial<Thread> = {}, queued = 0) =>
  catchUp(thread(messages, over), "/repo", queued).stage;

test("the stage: what the thread waits for comes first, then how its latest turn ended", () => {
  const done = [user("go"), agent("ok"), end()];
  const approval = { title: "rm x" } as Thread["approval"];
  expect(stage(done, { status: "waiting", approval })).toBe(
    "Waiting for approval · rm x",
  );
  expect(stage(done, { status: "running" })).toBe("Working");
  expect(stage(done)).toBe("Finished last turn");
  expect(stage([])).toBe("Idle · no prompt sent");
  // A prompt after the footer: that footer says nothing about it.
  expect(stage([...done, user("more")])).toBe(
    "Idle · no turn outcome recorded",
  );
  expect(stage([...done, user("more"), end("cancelled")])).toBe("Cancelled");
  expect(stage(done, { waitingCheckout: true }, 1)).toBe(
    "Queued · waiting for checkout · 1 queued prompt",
  );
  // After a restart a saved queue waits for the user, not for the checkout.
  expect(stage(done, {}, 2)).toBe("Finished last turn · 2 queued prompts");
  const task = { title: "t", mode: "edit", status: "queued" } as const;
  expect(
    stage([], { task: { ...task, waitingFor: "service-limit" } }),
  ).toContain("Queued · queued (");
  expect(stage(done, { plan: true })).toBe("Finished last turn · plan mode");
});

test("an error is the one of the latest turn", () => {
  const old = [user("a"), error("old"), end("error")];
  expect(stage([...old, user("b"), error("new"), end("error")])).toBe(
    "Error · new",
  );
  expect(stage([...old, user("b"), end("error")])).toBe("Error");
  expect(stage([...old, user("b"), end()])).toBe("Finished last turn");
  expect(stage([...old, user("b"), error("new")], { status: "error" })).toBe(
    "Error · new",
  );
});

test("a plan is proposed only while none of the latest turn's steps began", () => {
  expect(stage([user("a"), plan("pending", "pending"), end()])).toBe(
    "Plan proposed",
  );
  expect(stage([user("a"), plan("done", "pending"), end()])).toBe(
    "Finished last turn",
  );
  expect(stage([user("a"), plan("pending"), end(), user("b"), end()])).toBe(
    "Finished last turn",
  );
});

test("goal, last ask, what it did, last reply, plan and time", () => {
  const call = (id: string, kind: string, status: string): Message =>
    ({
      role: "tool",
      call: { id, kind, status, title: "$ bun test", command: "bun test" },
    }) as unknown as Message;
  const summary = catchUp(
    thread([
      user("Add export", 1000),
      agent("First", 2000),
      plan("done", "pending"),
      call("1", "execute", "done"),
      call("2", "edit", "done"),
      call("3", "execute", "failed"),
      agent("The export works.\n", 9000),
      agent("  ", 3000),
      user("", 4000, { steer: "unread" }),
      end("cancelled"),
    ]),
    "/repo",
    0,
  );
  expect(summary).toMatchObject({
    goal: "Add export",
    lastAsk: "Attachment-only prompt (unread steer)",
    lastReply: "The export works.",
    lastMessageAt: 9000,
  });
  expect(summary.did).toStartWith("Ran 1 command"); // no edit, and not the one that failed
  expect(summary.plan).toHaveLength(2);
  const none = catchUp(thread([user("only")]), "/repo", 0);
  expect([none.lastAsk, none.did, none.lastReply, none.plan]).toEqual([
    ...[undefined, undefined, undefined, undefined],
  ]);
});
