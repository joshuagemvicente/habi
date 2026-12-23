import { expect, test } from "bun:test";
import { seedThreads } from "../fixtures/sample";
import { taskReport } from "../../src/state/tasks";
import type { Thread } from "../../src/state/types";

const child = (result: string, extra: Partial<Thread> = {}): Thread => ({
  ...seedThreads[0]!,
  id: "c1",
  title: "child",
  agentId: "codex",
  parentId: "t1",
  task: { title: "Fix it", mode: "edit", status: "done", result },
  ...extra,
});

test("taskReport names the task, the agent and model, the status and the result", () => {
  expect(taskReport(child("ok", { model: "gpt-x" }))).toBe(
    'Task "Fix it" on Codex/gpt-x finished: ok\n\n[taskId c1, run 1]',
  );
  expect(taskReport(child("ok"))).toBe(
    'Task "Fix it" on Codex/default model finished: ok\n\n[taskId c1, run 1]',
  );
});

test("taskReport cuts the result at 4000 characters and says where the rest is", () => {
  const report = taskReport(child("a".repeat(4001)));
  expect(report).toContain(
    `${"a".repeat(4000)}\n[cut at 4000 characters: task_status with offset 4000 gives the rest]`,
  );
  expect(report).not.toContain("a".repeat(4001));
});
