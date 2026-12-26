// /catchup: opened from the prompt and the palette, read again with r, left with Esc and Ctrl+G.
import { testRender } from "@opentui/react/test-utils";
import { expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { act, useState } from "react";
import { App } from "../../src/app";
import { defaultSettings } from "../../src/core/settings";
import { CatchUpScreen } from "../../src/screens/CatchUpScreen";
import type { Thread, Workspace } from "../../src/state/types";
import type { CatchUpGit, CatchUpLoader } from "../../src/workspace/conflicts";
import { createFakeAgent } from "../fixtures/fake-agent";
import { tempDir } from "../fixtures/repo";
import { sampleState } from "../fixtures/sample";

const T = Date.now() - 3 * 3_600_000;
const found: CatchUpGit = {
  branch: "side",
  base: "origin/main",
  remote: "origin",
  apart: { ahead: 3, behind: 5 },
  conflicts: { paths: ["src/page.tsx"] },
  files: [
    { path: "a-other.ts", committed: false, uncommitted: true, savedAt: 5 },
    ...[{ path: "src/page.tsx", committed: true, uncommitted: true }].map(
      (f) => ({ ...f, savedAt: T + 1000 }),
    ),
  ],
};

async function open(
  load: CatchUpLoader,
  over: Partial<Thread> = {},
  height = 34,
) {
  const sample = sampleState(defaultSettings);
  const id = sample.activeThreadId;
  const ui = await testRender(
    <App
      agents={[createFakeAgent()]}
      initialState={{
        ...sample,
        threads: sample.threads.map((t) =>
          t.id !== id
            ? t
            : {
                ...t,
                ...{ status: "idle", approval: null, turnStartedAt: null },
                ...{ title: "CSV export", pull: { number: 42, url: "" } },
                messages: [
                  { role: "user", text: "Add CSV export", at: T },
                  { role: "agent", text: "Done.", at: T + 1, streaming: false },
                  { role: "turn-end", reason: "end", ms: 10_000 },
                ],
                ...over,
              },
        ),
      }}
      skillNames={() => new Set()}
      catchUpGit={load}
      gitDiff={async () => ({ files: [] })}
    />,
    { width: 100, height },
  );
  const frame = async () => {
    await Bun.sleep(40);
    await ui.renderOnce();
    return ui.captureCharFrame();
  };
  await frame();
  return { ...ui, frame };
}
const type = async (ui: Awaited<ReturnType<typeof open>>) => {
  await ui.mockInput.typeText("/catchup");
  await ui.frame();
  ui.mockInput.pressEnter(); // takes it from the list
  await ui.frame();
  ui.mockInput.pressEnter();
};

test("/catchup shows the thread at once, then git's part; r reads again, Ctrl+G opens the changes", async () => {
  const answers: ((git: CatchUpGit) => void)[] = [];
  const ui = await open(() => new Promise((done) => answers.push(done)));
  await type(ui);
  let shown = await ui.frame();
  for (const text of [
    "Catch up · CSV export",
    "Finished last turn",
    "Add CSV export",
    "3h ago",
    "Reading git…",
    "#42",
  ])
    expect(shown).toContain(text);
  expect(shown).not.toContain("Last ask"); // the goal is the only prompt
  answers[0]!(found);
  shown = await ui.frame();
  for (const text of [
    "side · 3 ahead, 5 behind origin/main",
    "origin/main · freshness unknown",
    "Conflicts with origin/main · committed changes only",
    "src/page.tsx · this thread · partly committed",
    "a-other.ts · not committed",
  ])
    expect(shown).toContain(text);
  expect(shown.indexOf("page.tsx · this")).toBeLessThan(
    shown.indexOf("a-other.ts"),
  ); // its own files first
  ui.mockInput.pressKey("r");
  ui.mockInput.pressKey("r");
  shown = await ui.frame();
  expect(answers).toHaveLength(2); // the second r waits for the first
  expect(shown).toContain("3 ahead"); // what was read stays until the answer
  answers[1]!({ ...found, conflicts: "none", files: [], auto: true });
  shown = await ui.frame();
  expect(shown).toContain("origin/main · chosen by Habi · freshness unknown");
  expect(shown).toContain("No conflicts found with origin/main ");
  expect(shown).not.toContain("committed changes only");
  expect(shown).toContain("No changes");
  ui.mockInput.pressKey("g", { ctrl: true });
  shown = await ui.frame();
  expect(shown).toContain("▸ Git diff");
  expect(shown).not.toContain("Catch up ·");
  ui.renderer.destroy();
});

test("without git the thread's part stays; Esc answers no approval", async () => {
  const ui = await open(
    async () => {
      throw new Error("No Git checkout for this thread.");
    },
    {
      status: "waiting",
      approval: {
        ...{ id: "r1", toolCallId: "t1", title: "Run rm x" },
        options: [
          { id: "y", label: "Allow", kind: "allow" },
          { id: "n", label: "No way", kind: "reject" },
        ],
      },
    },
  );
  ui.mockInput.pressKey("k", { ctrl: true });
  await ui.frame();
  await ui.mockInput.typeText("catch up");
  await ui.frame();
  ui.mockInput.pressEnter();
  let shown = await ui.frame();
  expect(shown).toContain("Waiting for approval · Run rm x");
  expect(shown).toContain("No Git checkout for this thread.");
  expect(shown).toContain("Add CSV export");
  ui.mockInput.pressEscape();
  shown = await ui.frame();
  expect(shown).not.toContain("Catch up ·");
  expect(shown).toContain("No way"); // still asks
  ui.renderer.destroy();
});

test("a checkout that goes away during a read ends the read; r finds it when it is back", async () => {
  const root = tempDir();
  const sample = sampleState(defaultSettings);
  const workspace: Workspace = {
    ...{ id: "w", root, kind: "folder", owner: "external" },
    ...{ state: "ready", observedAt: 0, baseRef: "HEAD", baseCommit: "abc" },
  };
  const thread = {
    ...sample.threads[0]!,
    ...{ workspaceId: "w", subdir: undefined, compareRef: "abc" },
  };
  const asked: unknown[] = [];
  const answers: ((git: CatchUpGit) => void)[] = [];
  const load: CatchUpLoader = (...args) => (
    asked.push(args),
    new Promise((done) => void answers.push(done))
  );
  let look!: () => void;
  function Host() {
    const [workspaces, set] = useState([workspace]);
    look = () => set([{ ...workspace }]);
    return (
      <CatchUpScreen
        state={{ ...sample, workspaces }}
        {...{ thread, load, gitDiffKey: "Ctrl+G", width: 100, inactive: false }}
      />
    );
  }
  const ui = await testRender(<Host />, { width: 100, height: 30 });
  const frame = async () => {
    await Bun.sleep(40);
    await ui.renderOnce();
    return ui.captureCharFrame();
  };
  try {
    expect(await frame()).toContain("r reading…");
    expect(asked).toEqual([[root, undefined, "abc"]]); // the commit it was made from is no choice
    rmSync(root, { recursive: true });
    act(() => look());
    let shown = await frame();
    expect(shown).toContain("is not available");
    expect(shown).toContain("r refresh");
    mkdirSync(root);
    ui.mockInput.pressKey("r");
    await frame();
    expect(answers).toHaveLength(2);
    answers[1]!(found);
    shown = await frame();
    expect(shown).toContain("3 ahead");
    expect(shown).not.toContain("is not available");
  } finally {
    ui.renderer.destroy();
    rmSync(root, { recursive: true, force: true });
  }
});
