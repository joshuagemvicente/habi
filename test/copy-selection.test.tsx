// Copy: a mouse highlight copies when released (OSC 52); ⌘C and Ctrl+Shift+C copy it again.
import { expect, test } from "bun:test";
import { setRendererCapabilities } from "@opentui/core/testing";
import { testRender } from "@opentui/react/test-utils";
import { App } from "../src/app";
import { sampleState } from "./fixtures/sample";

const noSkills = () => new Set<string>();
const REPLY = "Copy this sentence please.";

async function setup(
  osc52: boolean,
  systemCopy?: (text: string) => Promise<boolean>,
) {
  const s = sampleState();
  // Only this reply in the thread, so it is on screen whatever the transcript's scroll.
  const t1 = {
    ...s.threads[0]!,
    messages: [
      { role: "agent" as const, text: REPLY, streaming: false, at: 0 },
    ],
  };
  const r = await testRender(
    <App
      initialState={{ ...s, threads: [t1, ...s.threads.slice(1)] }}
      skillNames={noSkills}
      systemCopy={systemCopy}
    />,
    {
      width: 120,
      height: 40,
      kittyKeyboard: true, // as habi asks of the terminal: without it ⌘C arrives as "c" and Ctrl+Shift+C as Ctrl+C
    },
  );
  // The clipboard support of a known terminal, whatever terminal runs the tests.
  r.renderer.emit(
    "capabilities",
    setRendererCapabilities(r.renderer, { osc52 }),
  );
  const copied: string[] = [];
  r.renderer.copyToClipboardOSC52 = (text: string) => (copied.push(text), true);
  await r.renderOnce();
  const frame = async () => (await r.renderOnce(), r.captureCharFrame());
  const lines = (await frame()).split("\n");
  const y = lines.findIndex((l) => l.includes(REPLY));
  const from = lines[y]!.indexOf(REPLY);
  return {
    ...r,
    frame,
    copied,
    highlight: () => r.mockMouse.drag(from, y, from + REPLY.length - 1, y),
  };
}

test("releasing the mouse after a highlight copies it; ⌘C and Ctrl+Shift+C copy it again", async () => {
  const { mockInput, frame, copied, highlight, renderer } = await setup(true);
  await highlight();
  expect(copied).toEqual([REPLY]);
  expect(await frame()).toContain(`Copied ${REPLY.length} characters`);

  mockInput.pressKey("c", { super: true });
  mockInput.pressKey("c", { ctrl: true, shift: true });
  await frame();
  expect(copied).toEqual([REPLY, REPLY, REPLY]);
  expect(renderer.isDestroyed).toBe(false); // Ctrl+Shift+C is not Ctrl+C: habi stays
  renderer.destroy();
});

test("a terminal without OSC 52 gets the fallback message, not a copy", async () => {
  const { frame, copied, highlight, renderer } = await setup(false);
  await highlight();
  expect(copied).toEqual([]);
  expect(await frame()).toContain("lacks OSC 52");
  renderer.destroy();
});

test("the system's clipboard gets the copy too, and is enough without OSC 52", async () => {
  const system: string[] = [];
  const copyTo = (ok: boolean) => async (text: string) => (
    system.push(text),
    ok
  );
  const both = await setup(true, copyTo(true));
  await both.highlight();
  expect(both.copied).toEqual([REPLY]);
  expect(system).toEqual([REPLY]);
  both.renderer.destroy();

  const only = await setup(false, copyTo(true));
  await only.highlight();
  expect(only.copied).toEqual([]);
  expect(await only.frame()).toContain(`Copied ${REPLY.length} characters`);
  only.renderer.destroy();

  const none = await setup(false, copyTo(false));
  await none.highlight();
  expect(await none.frame()).toContain("lacks OSC 52");
  none.renderer.destroy();
});

test("a highlight in the prompt copies too", async () => {
  const system: string[] = [];
  const r = await setup(true, async (text) => (system.push(text), true));
  await r.mockInput.typeText("my own words");
  const lines = (await r.frame()).split("\n");
  const y = lines.findIndex((l) => l.includes("my own words"));
  const x = lines[y]!.indexOf("my own words");
  await r.mockMouse.drag(x, y, x + 5, y);
  expect(system).toHaveLength(1);
  expect("my own words").toContain(system[0]!);
  expect(system[0]!.length).toBeGreaterThanOrEqual(5);
  r.renderer.destroy();
});
