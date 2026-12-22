// Copy: a mouse highlight copies when released (OSC 52); ⌘C and Ctrl+Shift+C copy it again.
import { expect, test } from "bun:test";
import { setRendererCapabilities } from "@opentui/core/testing";
import { testRender } from "@opentui/react/test-utils";
import { App } from "../src/app";
import { sampleState } from "./fixtures/sample";

const noSkills = () => new Set<string>();
const REPLY = "Copy this sentence please.";

async function setup(osc52: boolean) {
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
