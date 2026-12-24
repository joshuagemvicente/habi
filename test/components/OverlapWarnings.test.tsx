import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { OverlapWarnings } from "../../src/components/OverlapWarnings";
import { defaultSettings } from "../../src/core/settings";
import type { OverlapSummary } from "../../src/state/types";
import { sampleState } from "../fixtures/sample";

const threads = sampleState(defaultSettings).threads.map((t, i) =>
  i ? t : { ...t, id: "x", title: "Fix the export of very long reports" },
);
const show = async (overlaps: OverlapSummary | undefined, width = 80) => {
  const ui = await testRender(
    <OverlapWarnings {...{ overlaps, threads, width }} />,
    { width, height: 6 },
  );
  await ui.renderOnce();
  const lines = ui
    .captureCharFrame()
    .split("\n")
    .map((l) => l.trimEnd())
    .filter(Boolean);
  ui.renderer.destroy();
  return lines;
};

test("names the file, and the thread or the branch; the rest is counted", async () => {
  const lines = await show({
    rows: [
      { path: "src/export.ts", threadId: "x" },
      { path: "odd\nname", threadId: "gone" },
      { path: "src/reports.ts", branch: "habi/reports" },
    ],
    moreFiles: 1,
  });
  expect(lines).toEqual([
    '  ⚠ Shared checkout: src/export.ts changed by "Fix the exp…long reports"',
    "  ⚠ Shared checkout: odd?name changed by another thread",
    "  ⚠ Other worktree (habi/reports): src/reports.ts also changed",
    "    +1 more file",
  ]);
  expect(await show(undefined)).toEqual([]);
});

test("a long path is cut in its middle, so the line says what happened", async () => {
  const path = `src/${"deep/".repeat(30)}file.ts`;
  const lines = await show({
    rows: [
      { path, threadId: "x" },
      { path, branch: "main" },
    ],
    moreFiles: 0,
  });
  expect(lines[0]).toMatch(/src\/.*….*changed by "Fix/);
  expect(lines[1]).toMatch(/…\S*file\.ts also changed$/);
  for (const line of lines) expect(line.length).toBeLessThanOrEqual(78);
});
