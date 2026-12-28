// Accept and reject in the Ctrl+G pane (docs/specs/11-review-and-reply.md, PR 24), in a real repository.
import { testRender } from "@opentui/react/test-utils";
import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GitDiffPane } from "../../src/components/GitDiffPane";
import { defaultSettings } from "../../src/core/settings";
import { createReviews, type Done } from "../../src/workspace/review";
import { makeRepo, tempDir } from "../fixtures/repo";
import { sampleState } from "../fixtures/sample";

const roots: string[] = [];
afterEach(() =>
  roots.splice(0).forEach((r) => rmSync(r, { recursive: true, force: true })),
);
const numbered = (over: Record<number, string> = {}) =>
  Array.from({ length: 60 }, (_, i) => `${over[i] ?? `line ${i}`}\n`).join("");

/** A pane on a checkout where a turn changed two places of a.ts and made b.ts. */
async function open() {
  const root = tempDir();
  roots.push(root);
  const repo = makeRepo(join(root, "repo"));
  const file = (name: string) => join(repo, name);
  const reviews = createReviews(join(root, "review"));
  writeFileSync(file("a.ts"), numbered());
  await reviews.begin("w", repo, "t");
  writeFileSync(file("a.ts"), numbered({ 1: "first", 50: "second" }));
  writeFileSync(file("b.ts"), "new\n");
  await reviews.end("w", "t");
  const done: [Done, boolean][] = [];
  const ui = await testRender(
    <box height={20} flexDirection="row">
      <GitDiffPane
        cwd={repo}
        agentCwd={repo}
        thread={{
          ...sampleState(defaultSettings).threads[0]!,
          workspaceId: "w",
        }}
        load={async () => ({ files: [] })}
        reviews={reviews}
        onReviewed={(d, undone) => done.push([d, undone])}
        refresh=""
        width={50}
        focused
        onFocus={() => {}}
      />
    </box>,
    { width: 50, height: 20 },
  );
  const shows = async (text: string) => {
    for (const end = Date.now() + 5000; Date.now() < end;) {
      await Bun.sleep(20);
      await ui.renderOnce();
      if (ui.captureCharFrame().includes(text)) return ui.captureCharFrame();
    }
    throw new Error(`no "${text}" in\n${ui.captureCharFrame()}`);
  };
  const click = async (text: string) => {
    const rows = ui.captureCharFrame().split("\n");
    const y = rows.findIndex((r) => r.includes(text));
    await ui.mockMouse.click(rows[y]!.indexOf(text) + 1, y);
  };
  const read = (name: string) => readFileSync(file(name), "utf8");
  return { ...ui, file, read, reviews, repo, done, shows, click };
}

test("a block is accepted or rejected with a key or a click, the next one takes its place, and u takes it back", async () => {
  const ui = await open();
  let frame = await ui.shows("1 of 2");
  expect(frame).toContain("To review (v)");
  expect(frame).toContain("Git diff · 2 files");
  ui.mockInput.pressKey("x");
  frame = await ui.shows("1 of 1");
  expect(frame).toContain("Rejected a.ts");
  await ui.shows("+ second"); // scrolled to it
  expect(ui.read("a.ts")).toBe(numbered({ 50: "second" }));
  expect(ui.done).toEqual([
    [
      {
        path: "a.ts",
        decision: "reject",
        line: "I rejected your change at a.ts:2 (`line 1` and 1 more line).",
      },
      false,
    ],
  ]);
  await ui.click("Undo (u)");
  await ui.shows("1 of 2");
  expect(ui.read("a.ts")).toBe(numbered({ 1: "first", 50: "second" }));
  expect(ui.done.at(-1)![1]).toBe(true);
  await ui.click("Accept (a)");
  await ui.shows("Accepted a.ts");
  ui.mockInput.pressKey("a");
  await ui.shows("Git diff · 1 file ");
  expect(ui.read("a.ts")).toBe(numbered({ 1: "first", 50: "second" }));
  ui.mockInput.pressKey("a"); // b.ts
  expect(await ui.shows("Nothing to review.")).toContain("Press v");
  ui.renderer.destroy();
}, 20_000);

test("n and p go through the blocks of all files, a click selects one", async () => {
  const ui = await open();
  await ui.shows("1 of 2");
  ui.mockInput.pressKey("n");
  await ui.shows("2 of 2");
  await ui.shows("+ second");
  ui.mockInput.pressKey("n");
  await ui.shows("▸ b.ts");
  ui.mockInput.pressKey("p");
  await ui.shows("2 of 2");
  await ui.shows("+ second");
  ui.mockInput.pressKey("p");
  await ui.shows("+ first");
  await ui.click("b.ts");
  await ui.shows("▸ b.ts");
  ui.renderer.destroy();
}, 20_000);

test("the mark is beside the lines of the selected block", async () => {
  const ui = await open();
  await ui.shows("1 of 2");
  const marked = () =>
    ui.captureSpans().lines.flatMap(({ spans }) => {
      const text = spans.map((s) => s.text).join("");
      const at = spans.findIndex((s) => s.bg.toInts()[3] > 0);
      const before = spans.slice(0, at).reduce((n, s) => n + s.width, 0);
      return at >= 0 && before === 2
        ? [text.replace(/[┃█▄▀ ]+/g, " ").trim()]
        : [];
    });
  expect(marked()).toEqual(["2 - line 1", "2 + first"]);
  await ui.click("b.ts");
  await ui.shows("▸ b.ts");
  await ui.click("a.ts");
  await ui.shows("1 of 2");
  ui.mockInput.pressKey("n");
  await ui.shows("+ second");
  expect(marked()).toEqual(["51 - line 50", "51 + second"]);
  ui.renderer.destroy();
}, 20_000);

test("a click on the first line of another block selects it", async () => {
  const ui = await open();
  await ui.shows("1 of 2");
  writeFileSync(ui.file("a.ts"), numbered({ 1: "first", 5: "second" }));
  ui.mockInput.pressKey("r");
  await ui.shows("- line 5");
  await ui.click("- line 5");
  await ui.shows("2 of 2");
  ui.renderer.destroy();
}, 20_000);

test("a new file or a whole file is rejected only after y", async () => {
  const ui = await open();
  await ui.shows("1 of 2");
  ui.mockInput.pressKey("]");
  await ui.shows("▸ b.ts");
  ui.mockInput.pressKey("x");
  await ui.shows("Undo this whole file?");
  ui.mockInput.pressKey("k"); // anything else: no
  await ui.shows("1 of 1");
  expect(existsSync(ui.file("b.ts"))).toBe(true);
  ui.mockInput.pressKey("x");
  await ui.shows("Undo this whole file?");
  ui.mockInput.pressKey("y");
  await ui.shows("Rejected b.ts");
  expect(existsSync(ui.file("b.ts"))).toBe(false);
  ui.mockInput.pressKey("x", { shift: true });
  await ui.shows("Undo this whole file?");
  await ui.click("Yes (y)");
  await ui.shows("Nothing to review.");
  expect(ui.read("a.ts")).toBe(numbered());
  ui.renderer.destroy();
}, 20_000);

test("the selected block stays when the agent changes something above it; one that changed is not decided", async () => {
  const ui = await open();
  await ui.shows("1 of 2");
  ui.mockInput.pressKey("n");
  await ui.shows("2 of 2");
  await ui.reviews.begin("w", ui.repo, "t");
  writeFileSync(
    ui.file("a.ts"),
    numbered({ 1: "first", 20: "between", 50: "second" }),
  );
  ui.mockInput.pressKey("x");
  await ui.shows("The file has changed since it was read.");
  await ui.shows("3 of 3");
  await ui.shows("+ second");
  ui.renderer.destroy();
}, 20_000);
