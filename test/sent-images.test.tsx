// Images in a sent prompt: "[Image #1]" in its text; the mouse or the block cursor shows a preview, a click the full size.
import { expect, test } from "bun:test";
import { setRendererCapabilities } from "@opentui/core/testing";
import { testRender } from "@opentui/react/test-utils";
import type { AgentImage } from "../src/agents/types";
import { App } from "../src/app";
import { cellOffset } from "../src/state/image-blocks";
import type { Message } from "../src/state/types";
import { sampleState } from "./fixtures/sample";

const source = await Bun.file("test/fixtures/sample.png").bytes();
const img = (name: string, at?: number): AgentImage => ({ name, source, at });

async function setup(messages: Message[], width = 120) {
  const s = sampleState();
  const t = {
    ...s.threads[0]!,
    status: "idle" as const,
    approval: null,
    messages,
  };
  const r = await testRender(
    <App
      initialState={{ ...s, threads: [t, ...s.threads.slice(1)] }}
      skillNames={() => new Set<string>()}
    />,
    { width, height: 36 },
  );
  // No pictures: the preview then says the image's name.
  r.renderer.emit(
    "capabilities",
    setRendererCapabilities(r.renderer, { kitty_graphics: false }),
  );
  const frame = async () => {
    for (let i = 0; i < 4; i++) (await r.renderOnce(), await Bun.sleep(10));
    return r.captureCharFrame();
  };
  const find = async (text: string) => {
    const lines = (await frame()).split("\n");
    const y = lines.findIndex((l) => l.includes(text));
    expect(y).toBeGreaterThanOrEqual(0);
    return [lines[y]!.indexOf(text), y] as const;
  };
  await frame();
  return { ...r, frame, find };
}

test("cellOffset counts wide letters twice and a new line once", () => {
  expect(cellOffset("漢字\na[", 4)).toBe(6);
});

test("the mouse on each block shows its own image, also on a wrapped line; a click opens it and Esc returns", async () => {
  const words = "look closely at the wide one ".repeat(3);
  const text = `漢字 [Image #1] ${words}[Image #2] typed [Image #3]`;
  const second = text.indexOf("[Image #2]");
  const t = await setup([
    {
      role: "user",
      at: 0,
      text,
      images: [img("first.png", 3), img("second.png", second)],
    },
    { role: "agent", text: "ok", streaming: false, at: 1 },
  ]);
  expect(await t.frame()).not.toContain("first.png");
  const [x1, y1] = await t.find("[Image #1]");
  await t.mockMouse.moveTo(x1 + 4, y1); // the wide letters before it shift nothing
  expect(await t.frame()).toContain("first.png");
  const [x2, y2] = await t.find("[Image #2]");
  expect(y2).toBeGreaterThan(y1);
  await t.mockMouse.moveTo(x2, y2);
  let f = await t.frame();
  expect(f).toContain("second.png");
  expect(f).not.toContain("first.png");
  const [x3, y3] = await t.find("[Image #3]"); // typed by hand
  await t.mockMouse.moveTo(x3 + 2, y3);
  expect(await t.frame()).not.toContain(".png");
  await t.mockMouse.moveTo(x2, y2);
  await t.frame();
  await t.mockMouse.moveTo(60, 20);
  expect(await t.frame()).not.toContain(".png");

  await t.mockMouse.click(x3 + 2, y3);
  expect(await t.frame()).not.toContain("Esc close");
  // Without the sidebar: its spinner turns.
  const main = (f: string) => f.split("\n").map((l) => l.slice(40));
  const before = main(await t.frame());
  await t.mockMouse.click(x2 + 1, y2);
  f = await t.frame();
  expect(f).toContain("second.png");
  expect(f).toContain("Esc close");
  t.mockInput.pressEscape();
  await Bun.sleep(60);
  await t.mockMouse.moveTo(60, 20);
  expect(main(await t.frame())).toEqual(before);
  t.renderer.destroy();
});

test("the block cursor shows the first image of a message from before the blocks; o opens it", async () => {
  const t = await setup([
    { role: "user", at: 0, text: "look", images: [img("old.png")] },
    { role: "agent", text: "ok", streaming: false, at: 1 },
  ]);
  expect(await t.frame()).toContain("look [Image #1]");
  t.mockInput.pressTab({ shift: true });
  for (let i = 0; i < 3 && !(await t.frame()).includes("old.png"); i++) {
    t.mockInput.pressKey("]");
    if ((await t.frame()).includes("old.png")) break;
    t.mockInput.pressTab({ shift: true });
  }
  expect(await t.frame()).toContain("old.png");
  t.mockInput.pressKey("o");
  expect(await t.frame()).toContain("Esc close");
  t.renderer.destroy();
});

test("the preview goes to the other side when it would slide under the mouse", async () => {
  const text = `${"x".repeat(60)} [Image #1]`;
  const t = await setup([
    { role: "user", at: 0, text, images: [img("side.png", 61)] },
  ]);
  const [x, y] = await t.find("[Image #1]");
  await t.mockMouse.moveTo(x + 5, y);
  const [at] = await t.find("side.png");
  expect(at).toBeLessThan(x);
  t.renderer.destroy();
});
