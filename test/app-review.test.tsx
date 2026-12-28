// A rejected change is named in the prompt, and Enter steers the agent that is still working (docs/specs/11-review-and-reply.md).
import { testRender } from "@opentui/react/test-utils";
import { expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { App } from "../src/app";
import { defaultSettings } from "../src/core/settings";
import { attachmentOf } from "../src/workspace/context";
import { addLine, createReviews, takeLine } from "../src/workspace/review";
import { manual, type Turn } from "./fixtures/manual-agent";
import { makeRepo, tempDir } from "./fixtures/repo";
import { sampleState } from "./fixtures/sample";

test("a line is added below what is typed, and only that line is taken out", () => {
  expect(addLine("", "a")).toBe("a\n");
  expect(addLine("typed", "a")).toBe("typed\na\n");
  expect(addLine("a\n", "b")).toBe("a\nb\n");
  expect(takeLine("typed\na\nwhy", "a")).toBe("typed\nwhy");
  expect(takeLine("I changed it", "a")).toBe("I changed it");
});

test("reject while the agent works: the prompt names the change, u takes it out, Enter steers", async () => {
  const root = tempDir();
  const repo = makeRepo(join(root, "repo"));
  const sample = sampleState(defaultSettings);
  const { workspace, repository } = attachmentOf(sample, repo);
  const reviews = createReviews(join(root, "review"));
  await reviews.begin(workspace.id, repo, "t");
  writeFileSync(join(repo, "extra.ts"), "one\n");
  await reviews.decide(
    workspace.id,
    repo,
    (await reviews.pending(workspace.id, repo)).files[0]!,
    "accept",
  );
  writeFileSync(join(repo, "extra.ts"), "one\ntwo\n");
  const steered: string[] = [];
  const turns: Turn[] = [];
  const { agent } = manual(
    "one",
    {
      canSteer: true,
      steer: async (_thread, text) => (steered.push(text), true),
    },
    turns,
  );
  const ui = await testRender(
    <App
      agents={[agent]}
      reviews={reviews}
      initialState={{
        ...sample,
        projects: sample.projects.map((p) => ({ ...p, path: repo })),
        workspaces: [workspace],
        repositories: [repository!],
        threads: [
          {
            ...sample.threads[0]!,
            ...{ id: "t", agentId: "one", messages: [], status: "idle" },
            ...{ approval: null, workspaceId: workspace.id },
          },
        ],
        activeThreadId: "t",
        queues: {},
      }}
    />,
    { width: 140, height: 30, kittyKeyboard: true },
  );
  const until = async (ok: () => boolean) => {
    for (const end = Date.now() + 8000; Date.now() < end;) {
      await Bun.sleep(20);
      await ui.renderOnce();
      if (ok()) return;
    }
    throw new Error(`not so:\n${ui.captureCharFrame()}`);
  };
  const shows = (text: string) =>
    until(() => ui.captureCharFrame().includes(text));
  await shows("Prompt");
  await ui.mockInput.typeText("go");
  ui.mockInput.pressEnter();
  await until(() => turns.length === 1);
  ui.mockInput.pressKey("g", { ctrl: true });
  await shows("1 of 1");
  ui.mockInput.pressKey("x");
  await shows("I rejected your change");
  await shows("Undo (u)"); // a key before that is not taken
  ui.mockInput.pressKey("u");
  await until(() => !ui.captureCharFrame().includes("I rejected"));
  await shows("1 of 1");
  ui.mockInput.pressKey("x");
  await shows("I rejected your change");
  ui.mockInput.pressKey("g", { ctrl: true });
  await shows("▸ Prompt");
  await ui.mockInput.typeText("keep one line");
  await shows("keep one line");
  if (process.env.SHOW) console.log(ui.captureCharFrame());
  ui.mockInput.pressEnter();
  await until(() => steered.length === 1);
  expect(steered[0]).toBe(
    "I rejected your change at extra.ts:2 (`two`).\nkeep one line",
  );
  ui.renderer.destroy();
  rmSync(root, { recursive: true, force: true });
}, 40_000);
