// The "This thread" view of the Ctrl+G pane (docs/specs/2-better-diff-review.md, part C).
import { testRender } from "@opentui/react/test-utils";
import { expect, test } from "bun:test";
import { act, useState } from "react";
import {
  GitDiffPane,
  type GitDiffLoader,
} from "../../src/components/GitDiffPane";
import { defaultSettings } from "../../src/core/settings";
import type { Thread } from "../../src/state/types";
import type { GitFileDiff } from "../../src/workspace/gitdiff";
import { sampleState } from "../fixtures/sample";

const T = Date.now() - 1_000_000;
const thread = (id: string, at: number): Thread => ({
  ...sampleState(defaultSettings).threads[0]!,
  ...{ id, status: "idle", turnStartedAt: null, task: undefined },
  messages: [
    { role: "user", text: "go", at: T + at },
    { role: "turn-end", reason: "end", ms: 10_000 },
  ],
});
const file = (path: string, at: number): GitFileDiff => ({
  ...{ path, rows: 2, stat: "+1 −0", savedAt: T + at },
  diff: `--- a/${path}\n+++ b/${path}\n@@ -0,0 +1 @@\n+text of ${path}\n`,
});

async function open(load: GitDiffLoader) {
  let show!: (next: { thread: Thread; cwd: string }) => void;
  function Host() {
    const [now, setNow] = useState({ thread: thread("a", 0), cwd: "/one" });
    show = setNow;
    return (
      <GitDiffPane
        {...now}
        agentCwd={now.cwd}
        load={load}
        refresh={now.thread.id}
        width={40}
        focused
        onFocus={() => {}}
      />
    );
  }
  const ui = await testRender(<Host />, { width: 40, height: 24 });
  const frame = async () => {
    await Bun.sleep(30);
    await ui.renderOnce();
    return ui.captureCharFrame();
  };
  await frame();
  return {
    ...ui,
    frame,
    show: (n: Parameters<typeof show>[0]) => act(() => show(n)),
  };
}

test("v shows only this thread's files, says what that means, and follows the thread that is open", async () => {
  const files = [file("a.ts", 5000), file("b.ts", 105_000)];
  const ui = await open(async () => ({ files }));
  expect(await ui.frame()).toContain("Git diff · 2 files");
  ui.mockInput.pressKey("v");
  let shown = await ui.frame();
  expect(shown).toContain("Git diff · 1 file ");
  expect(shown).toContain("This thread (v) · not committed");
  expect(shown).toContain("May include changes from others.");
  expect(shown).toContain("text of a.ts");
  expect(shown).not.toContain("b.ts");
  ui.show({ thread: thread("b", 100_000), cwd: "/one" });
  shown = await ui.frame();
  expect(shown).toContain("text of b.ts");
  expect(shown).not.toContain("a.ts");
  ui.show({ thread: thread("c", 500_000), cwd: "/one" });
  shown = await ui.frame();
  expect(shown.replace(/[\s┃│]+/g, " ")).toContain(
    "No uncommitted changes from this thread",
  );
  expect(shown).not.toContain("May include");
  ui.renderer.destroy();
});

test("untracked files that were left out are said, not listed", async () => {
  const more: GitFileDiff = {
    ...{ path: "… and 9 more", diff: "", rows: 0, stat: "", more: true },
  };
  const ui = await open(async () => ({ files: [file("a.ts", 5000), more] }));
  ui.mockInput.pressKey("v");
  const shown = await ui.frame();
  expect(shown).toContain("Some untracked files were left out.");
  expect(shown).not.toContain("and 9 more");
  ui.renderer.destroy();
});

test("another checkout's files are never shown while git is read, nor when an old answer comes late", async () => {
  const answers = new Map<string, () => void>();
  const ui = await open(
    (root) =>
      new Promise((done) =>
        answers.set(root, () =>
          done({ files: [file(`${root.slice(1)}.ts`, 5000)] }),
        ),
      ),
  );
  answers.get("/one")!();
  expect(await ui.frame()).toContain("one.ts");
  ui.mockInput.pressKey("r");
  await ui.frame();
  ui.show({ thread: thread("b", 0), cwd: "/two" });
  let shown = await ui.frame();
  expect(shown).toContain("Reading git…");
  answers.get("/one")!();
  expect(await ui.frame()).not.toContain("one.ts");
  answers.get("/two")!();
  shown = await ui.frame();
  expect(shown).toContain("two.ts");
  ui.renderer.destroy();
});
