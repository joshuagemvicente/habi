// The small picture at the bottom right while the prompt's cursor is on or beside an image's block.
import { expect, test } from "bun:test";
import { setRendererCapabilities } from "@opentui/core/testing";
import { testRender } from "@opentui/react/test-utils";
import { fitCells } from "../src/components/ImagePreview";
import { App } from "../src/app";
import { sampleState } from "./fixtures/sample";

const noSkills = () => new Set<string>();

test("fitCells keeps the shape inside the room", () => {
  expect(fitCells({ width: 1600, height: 900 }, 38, 10)).toEqual({
    cols: 36,
    rows: 10,
  });
  expect(fitCells({ width: 400, height: 1600 }, 38, 10)).toEqual({
    cols: 5,
    rows: 10,
  });
  expect(fitCells({ width: 3000, height: 100 }, 38, 10)).toEqual({
    cols: 38,
    rows: 1,
  });
});

/** What the preview's box says, without the conversation beside it. */
const caption = (f: string) => {
  const lines = f.split("\n");
  const bottom = lines.findIndex((l) => l === box(f));
  if (bottom < 0) return "";
  const from = lines[bottom]!.lastIndexOf("╰");
  return lines
    .slice(bottom - 2, bottom)
    .map((l) => l.slice(from))
    .join("\n");
};

async function setup(graphics: boolean, width = 120) {
  const s = sampleState();
  const r = await testRender(
    <App
      initialState={{
        ...s,
        threads: s.threads.map((t) => ({
          ...t,
          status: "idle" as const,
          approval: null,
        })),
      }}
      skillNames={noSkills}
    />,
    { width, height: 36 },
  );
  r.renderer.emit(
    "capabilities",
    setRendererCapabilities(r.renderer, { kitty_graphics: graphics }),
  );
  const frame = async () => {
    for (let i = 0; i < 4; i++) (await r.renderOnce(), await Bun.sleep(10));
    return r.captureCharFrame();
  };
  await frame();
  return {
    ...r,
    frame,
    drop: async (name: string) => {
      await r.mockInput.pasteBracketedText(`${process.cwd()}/${name}`);
      await Bun.sleep(30);
      return frame();
    },
  };
}
const SAMPLE = "test/fixtures/sample.png";
/** The preview's box, whose bottom row is the one just above the prompt. */
const box = (f: string) => {
  const lines = f.split("\n");
  const top = lines.findLastIndex((l) => l.includes("Prompt"));
  return /╰─+╯ *$/.test(lines[top - 1]!) ? lines[top - 1]! : null;
};

test("it shows on and beside the block, hides away from it, and moves nothing", async () => {
  const t = await setup(true);
  const before = await t.frame();
  expect(box(before)).toBeNull();
  let f = await t.drop(SAMPLE);
  expect(box(f)).not.toBeNull();
  if (process.env.SHOW) console.log(f);
  // Only the corner is covered: the prompt and the left of the conversation stay where they were.
  const left = (x: string) =>
    x
      .split("\n")
      .slice(0, 28)
      .map((l) => l.slice(0, 70));
  expect(left(f)).toEqual(left(before));

  await t.mockInput.typeText(" what is this");
  expect(box(await t.frame())).toBeNull();
  for (let i = 0; i < " what is this".length; i++)
    t.mockInput.pressArrow("left");
  expect(box(await t.frame())).not.toBeNull(); // right behind the block
  t.mockInput.pressArrow("left");
  expect(box(await t.frame())).not.toBeNull(); // in front of it
  t.mockInput.pressKey("k", { ctrl: true }); // a dialog
  expect(box(await t.frame())).toBeNull();
  t.mockInput.pressEscape();
  await Bun.sleep(60);
  expect(box(await t.frame())).not.toBeNull();
  t.mockInput.pressTab(); // another pane
  expect(box(await t.frame())).toBeNull();
  t.renderer.destroy();
});

test("a click opens the full size; Backspace takes the preview along", async () => {
  const t = await setup(true);
  let f = await t.drop(SAMPLE);
  const lines = f.split("\n");
  const y = lines.findIndex((l) => l === box(f));
  await t.mockMouse.click(lines[y]!.lastIndexOf("╯") - 3, y - 2);
  f = await t.frame();
  expect(f).toContain("sample.png");
  expect(f).toContain("Esc close");
  t.mockInput.pressEscape();
  await Bun.sleep(60);
  expect(box(await t.frame())).not.toBeNull(); // the draft kept its image
  t.mockInput.pressBackspace();
  expect(box(await t.frame())).toBeNull();
  t.renderer.destroy();
});

test("without inline pictures it shows the name and the size, of the block the cursor is on", async () => {
  const t = await setup(false, 80);
  expect(caption(await t.drop(SAMPLE))).toMatch(/sample\.png[^]*\d+ K?B/);
  await t.mockInput.typeText(" and ");
  expect(caption(await t.frame())).toBe("");
  expect(caption(await t.drop(".github/assets/screenshot.png"))).toContain(
    "screenshot.png",
  );
  for (let i = 0; i < 6; i++) t.mockInput.pressArrow("left"); // over it, and to the first one
  expect(caption(await t.frame())).toContain("sample.png");
  t.renderer.destroy();
});
