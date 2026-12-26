import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { sampleState } from "../fixtures/sample";
import type { Thread } from "../../src/state/types";
import { Transcript } from "../../src/components/Transcript";
import { shimmerAt, spinnerFrame, Working } from "../../src/components/Working";

test("the spinner turns and the shimmer sweeps the label, then pauses", () => {
  expect(
    new Set(Array.from({ length: 10 }, (_, i) => spinnerFrame(i))).size,
  ).toBeGreaterThan(3);
  expect([0, 1, 7].map((f) => shimmerAt(f, 8))).toEqual([0, 1, 7]);
  expect(shimmerAt(8, 8)).toBeGreaterThanOrEqual(8); // past the label: no bright character
  expect(shimmerAt(14, 8)).toBe(0); // the next sweep
});

test("Working redraws on its own; with reduce motion the glyph stays still", async () => {
  for (const reduceMotion of [false, true]) {
    const { renderOnce, captureCharFrame, renderer } = await testRender(
      <Working
        label="Thinking"
        since={Date.now()}
        reduceMotion={reduceMotion}
      />,
      { width: 40, height: 3 },
    );
    await renderOnce();
    const first = captureCharFrame().trim()[0];
    await Bun.sleep(250);
    await renderOnce();
    const later = captureCharFrame();
    expect(later).toContain("Thinking 0:00");
    expect(later.trim()[0] !== first).toBe(!reduceMotion);
    renderer.destroy();
  }
});

const thinkingThread = (): Thread => ({
  ...sampleState().threads[0]!,
  status: "running",
  turnStartedAt: Date.now(),
  messages: [
    { role: "user", text: "plan it", at: Date.now() },
    {
      role: "thought",
      text: "first idea\nsecond idea\nnewest idea",
      streaming: true,
      at: Date.now(),
      ms: null,
    },
  ],
});
const transcript = (thinking: "hide" | "show") => (
  <Transcript
    thread={thinkingThread()}
    projectName="p"
    projectPath="/p"
    width={70}
    focused
    onFocus={() => {}}
    thinking={thinking}
  />
);

test("a streaming thought: folded shows the newest line, Enter opens it all while it streams", async () => {
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(transcript("hide"), { width: 80, height: 20 });
  await renderOnce();
  expect(captureCharFrame()).toContain("newest idea");
  expect(captureCharFrame()).not.toContain("first idea");
  mockInput.pressKey("]");
  await renderOnce();
  mockInput.pressEnter();
  await renderOnce();
  expect(captureCharFrame()).toContain("first idea");
  expect(captureCharFrame()).toContain("Thinking 0:0");
  renderer.destroy();
});

test("the thinking setting show starts a thought open", async () => {
  const { renderOnce, captureCharFrame, renderer } = await testRender(
    transcript("show"),
    { width: 80, height: 20 },
  );
  await renderOnce();
  expect(captureCharFrame()).toContain("first idea");
  renderer.destroy();
});

test("activity paths use the resolved workspace after a child is moved", async () => {
  const thread = {
    ...sampleState().threads[0]!,
    workspaceId: "current",
    task: {
      title: "child",
      mode: "edit" as const,
      status: "done" as const,
      worktree: "/old",
    },
    messages: [
      {
        role: "tool" as const,
        call: {
          id: "read",
          kind: "read" as const,
          title: "/current/a.ts",
          status: "done" as const,
        },
      },
    ],
  };
  const ui = await testRender(
    <Transcript
      thread={thread}
      projectName="p"
      projectPath="/current"
      width={70}
      focused={false}
      onFocus={() => {}}
    />,
    { width: 80, height: 10 },
  );
  try {
    await ui.renderOnce();
    expect(ui.captureCharFrame()).toContain("Read a.ts");
  } finally {
    ui.renderer.destroy();
  }
});
