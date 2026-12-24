import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { createTwoFilesPatch } from "diff";
import { DiffScreen } from "../../src/screens/DiffScreen";

type Ui = Awaited<ReturnType<typeof testRender>>;
const render = (diff: string, width = 80, height = 24) =>
  testRender(
    <DiffScreen
      call={{ id: "e", title: "edit", kind: "edit", status: "done", diff }}
    />,
    { width, height },
  );
const patch = (path: string, before: string, after: string) =>
  createTwoFilesPatch(`a/${path}`, `b/${path}`, before, after);
/** Lets React commit an input and the scroll that follows it. */
const settle = async (ui: Ui) => {
  for (let i = 0; i < 3; i++) {
    await Bun.sleep(5);
    await ui.renderOnce();
  }
  return ui.captureCharFrame();
};
const row = (frame: string, text: string) =>
  frame.split("\n").findIndex((line) => line.includes(text));

// A line wider than the screen must not wrap: each file's box is as tall as its diff rows, so a wrap cuts the file's end.
test("F3: a line wider than the screen does not push the file's last lines out of its box", async () => {
  const long = `const wide = "${"x".repeat(200)}";`;
  // "end line a" is only on the new side, below the wide line
  const ui = await render(
    patch("src/a.ts", "start\nold\n", `start\n${long}\nend line a\n`) +
      patch("src/b.ts", "one\n", "end line b\n"),
  );
  for (const view of ["unified", "split"]) {
    expect(await settle(ui), view).toContain("end line a");
    ui.mockInput.pressKey("]");
    expect(await settle(ui), view).toContain("end line b");
    ui.mockInput.pressKey("[");
    ui.mockInput.pressArrow("right");
  }
  ui.renderer.destroy();
});

const many = Array.from({ length: 7 }, (_, i) =>
  patch(`src/f${i}.ts`, "", `body of ${i}\n`.repeat(40) + `end of ${i}\n`),
).join("");

test("F3: [ ] and a click pick a file, from its top, and stop at the ends", async () => {
  const ui = await render(many);
  let frame = await settle(ui);
  expect(frame).toContain("▸ src/f0.ts  +41 −0");
  expect(frame).toContain("  src/f3.ts  +41 −0");
  expect(frame).not.toContain("src/f4.ts"); // four rows: the diff keeps the rest
  expect(row(frame, "src/f3.ts")).toBeLessThan(row(frame, "body of 0")); // the list is above
  expect(frame).toContain("[ ] file");

  ui.mockInput.pressKey("[");
  expect(await settle(ui)).toContain("▸ src/f0.ts");

  ui.mockInput.pressKey("END");
  expect(await settle(ui)).toContain("end of 0");
  for (let i = 0; i < 9; i++) {
    ui.mockInput.pressKey("]");
    frame = await settle(ui);
  }
  expect(frame).toContain("▸ src/f6.ts"); // the list scrolled to it
  expect(frame).not.toContain("src/f0.ts");
  expect(frame).toContain("body of 6");
  expect(frame).not.toContain("end of 6");

  await ui.mockMouse.click(6, row(frame, "  src/f4.ts"));
  frame = await settle(ui);
  expect(frame).toContain("▸ src/f4.ts");
  expect(frame).toContain("body of 4");
  // The keys still scroll the diff, also after a click on the file that is already open.
  await ui.mockMouse.click(6, row(frame, "▸ src/f4.ts"));
  ui.mockInput.pressKey("END");
  expect(await settle(ui)).toContain("end of 4");
  ui.renderer.destroy();
});

test("F3: the list is beside the diff from 100 columns, and a long path keeps its stat", async () => {
  const deep = `/home/me/${"folder/".repeat(20)}deep.ts`;
  const diff = patch(deep, "a\n", "b\n") + patch("b.ts", "c\n", "d\n");
  const wide = await render(diff, 100);
  let frame = await settle(wide);
  expect(frame).toMatch(/▸ \/home.*….*deep\.ts  \+1 −1/);
  // The wrapped path above the diff shares the rows of the list.
  expect(frame.split("\n")[row(frame, "b.ts  +1 −1")]).toContain("folder/");
  wide.renderer.destroy();
  const narrow = await render(diff, 80);
  frame = await settle(narrow);
  expect(frame).toMatch(/▸ \/home.*….*deep\.ts  \+1 −1/);
  narrow.renderer.destroy();
});

test("F3: one file has no list; a file without text and a broken diff say so", async () => {
  const one = await render(patch("only.ts", "a\n", "b\n"));
  let frame = await settle(one);
  expect(frame).toContain("only.ts");
  expect(frame).not.toContain("[ ] file");
  one.renderer.destroy();
  const image = await render(
    "diff --git a/i.png b/i.png\nBinary files a/i.png and b/i.png differ\n",
  );
  frame = await settle(image);
  expect(frame).toContain("i.png");
  expect(frame).toContain("No text changes to display.");
  image.renderer.destroy();
  const unnamed = await render("@@ -1 +1 @@\n-before\n+after\n");
  frame = await settle(unnamed);
  expect(frame).toContain("Unnamed file");
  expect(frame).toContain("+ after");
  unnamed.renderer.destroy();
  for (const broken of ["", "garbage"]) {
    const ui = await render(broken);
    expect(await settle(ui)).toContain("This tool call has no diff");
    ui.renderer.destroy();
  }
});
