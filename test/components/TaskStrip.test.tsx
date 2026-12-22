import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { sampleState } from "../fixtures/sample";
import type { Thread } from "../../src/state/types";
import { TaskStrip } from "../../src/components/TaskStrip";

const child = (id: string, title: string, agentId: string, over: Partial<Thread> = {}): Thread => ({
  ...sampleState().threads[0]!,
  id,
  title,
  agentId,
  parentId: "parent",
  status: "running",
  turnStartedAt: Date.now(),
  task: { title, mode: "review", status: "running" },
  ...over,
});

test("lists running subagents under the composer, hides finished ones, and caps the rows", async () => {
  const tasks = [
    child("a", "Review service", "codex"),
    child("b", "Review UI", "claude", { status: "waiting" }),
    child("c", "Finished one", "claude", { task: { title: "Finished one", mode: "review", status: "done" } }),
    ...["d", "e", "f"].map((id) => child(id, `Extra ${id}`, "codex")),
  ];
  const { renderOnce, captureCharFrame, renderer } = await testRender(<TaskStrip tasks={tasks} activeId="x" width={70} onOpen={() => {}} />, { width: 70, height: 8 });
  await renderOnce();
  const frame = captureCharFrame();
  expect(frame).toContain("Review service");
  expect(frame).toContain("needs approval");
  expect(frame).not.toContain("Finished one");
  expect(frame).toContain("+1 more subagents running");
  renderer.destroy();
});

test("renders nothing when no subagent runs", async () => {
  const { renderOnce, captureCharFrame, renderer } = await testRender(<TaskStrip tasks={[]} activeId="x" width={40} onOpen={() => {}} />, { width: 40, height: 3 });
  await renderOnce();
  expect(captureCharFrame().trim()).toBe("");
  renderer.destroy();
});
