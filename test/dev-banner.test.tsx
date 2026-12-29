// The banner of `bun dev`: one row above everything, and what follows the terminal's rows makes room for it.
import { testRender } from "@opentui/react/test-utils";
import { expect, test } from "bun:test";
import { App } from "../src/app";
import { shows } from "./fixtures/new-thread";
import { sampleState } from "./fixtures/sample";

const open = async (devBuild: boolean, height = 30) => {
  const ui = await testRender(
    <App
      initialState={sampleState()}
      devBuild={devBuild}
      skillNames={() => new Set<string>()}
    />,
    { width: 100, height, useMouse: true },
  );
  await ui.renderOnce();
  return ui;
};
const BANNER = "DEVELOPMENT BUILD";

test("an installed habi has no banner", async () => {
  const ui = await open(false);
  expect(ui.captureCharFrame()).not.toContain(BANNER);
  ui.renderer.destroy();
});

test("the banner stays on the first row: over the thread, a dialog and another screen", async () => {
  const plain = await open(false);
  const ui = await open(true);
  const lines = () => ui.captureCharFrame().trimEnd().split("\n");
  // The app is whole below it: its last row is still the last one.
  expect(lines()[0]!.trim()).toBe(BANNER);
  expect(lines()).toHaveLength(30);
  expect(lines().at(-1)).toBe(
    plain.captureCharFrame().trimEnd().split("\n").at(-1)!,
  );
  ui.mockInput.pressKey("k", { ctrl: true });
  await shows(ui, "palette");
  expect(lines()[0]!.trim()).toBe(BANNER);
  ui.mockInput.pressEscape();
  await Bun.sleep(50);
  ui.mockInput.pressKey("n", { ctrl: true });
  await shows(ui, "New thread · Step 1/4");
  expect(lines()[0]!.trim()).toBe(BANNER);
  expect(lines().at(-1)).toContain("┛");
  expect(lines().at(-2)).toContain("Esc back"); // the list took no row of the hint
  plain.renderer.destroy();
  ui.renderer.destroy();
});

test("the banner's row counts in the smallest size", async () => {
  for (const [height, fits] of [
    [24, false],
    [25, true],
  ] as const) {
    const ui = await open(true, height);
    const small = ui.captureCharFrame().includes("habi needs 80x25");
    expect(small).toBe(!fits);
    ui.renderer.destroy();
  }
});
