import { expect, test } from "bun:test";
import { sendingText } from "../../src/state/queue";
import type { Thread } from "../../src/state/types";
import { sampleState } from "../fixtures/sample";

const base = sampleState().threads[0]!;
const thread = (over: Partial<Thread>): Thread => ({
  ...base,
  agentId: "claude",
  workspaceId: "w",
  plan: false,
  ...over,
});

test("the first queued prompt says what it waits for", () => {
  const me = thread({ id: "me", status: "running" });
  const at = { thread: me, threads: [me], now: false };
  expect(sendingText(at)).toBeNull();
  expect(sendingText({ ...at, now: true })).toBe(
    "Sending now · stopping Claude Code…",
  );
  expect(
    sendingText({ ...at, thread: { ...me, status: "idle" }, now: true }),
  ).toBeNull();

  const waits = thread({ id: "me", status: "idle", waitingCheckout: true });
  const others = [
    thread({
      id: "far",
      status: "running",
      workspaceId: "other",
      title: "Far",
    }),
    thread({ id: "plan", status: "running", plan: true, title: "Plan" }),
    thread({ id: "busy", status: "waiting", title: "Fix login bug" }),
  ];
  expect(
    sendingText({ thread: waits, threads: [waits, ...others], now: false }),
  ).toBe('Waiting for "Fix login bug" to finish in this folder');
  expect(sendingText({ thread: waits, threads: [waits], now: true })).toBe(
    "Waiting for this folder to be free",
  );
});
