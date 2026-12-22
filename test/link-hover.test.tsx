// A link in an agent reply is underlined under the mouse, and the pointer becomes a hand.
import { expect, test } from "bun:test";
import { TextAttributes } from "@opentui/core";
import { setRendererCapabilities } from "@opentui/core/testing";
import { testRender } from "@opentui/react/test-utils";
import { App } from "../src/app";
import { sampleState } from "./fixtures/sample";

const noSkills = () => new Set<string>();

test("hovering a link underlines it and shows the hand pointer; a non-web link and plain text do not", async () => {
  const s = sampleState();
  const text =
    "Read [the docs](https://opentui.dev/docs) or [mail](mailto:a@b.c) now.";
  // Only this reply in the thread, so it is on screen whatever the transcript's scroll.
  const t1 = {
    ...s.threads[0]!,
    messages: [{ role: "agent" as const, text, streaming: false, at: 0 }],
  };
  const { mockMouse, renderOnce, captureCharFrame, captureSpans, renderer } =
    await testRender(
      <App
        initialState={{ ...s, threads: [t1, ...s.threads.slice(1)] }}
        openUrl={() => {}}
        skillNames={noSkills}
      />,
      { width: 120, height: 40 },
    );
  const pointers: string[] = [];
  const set = renderer.setMousePointer.bind(renderer);
  renderer.setMousePointer = (style) => (pointers.push(style), set(style));
  // A terminal with hyperlinks, whatever terminal runs the tests: without them the reply shows each link's URL.
  renderer.emit(
    "capabilities",
    setRendererCapabilities(renderer, { hyperlinks: true }),
  );
  await renderOnce();
  const lines = captureCharFrame().split("\n");
  const y = lines.findIndex((l) => l.includes("Read the docs or mail now."));
  expect(y).toBeGreaterThan(-1);
  const at = (word: string) => lines[y]!.indexOf(word) + 1;
  // The attributes of the cells that show this word on the reply's row.
  const underlined = async (word: string) => {
    await renderOnce();
    let x = 0;
    for (const span of captureSpans().lines[y]!.spans) {
      const from = lines[y]!.indexOf(word);
      if (x <= from && from < x + span.width)
        return Boolean(span.attributes & TextAttributes.UNDERLINE);
      x += span.width;
    }
    return false;
  };

  expect(await underlined("the docs")).toBe(false);
  await mockMouse.moveTo(at("the docs"), y);
  expect(await underlined("the docs")).toBe(true);
  expect(pointers.at(-1)).toBe("pointer");

  await mockMouse.moveTo(at("mail now"), y); // mailto: does not open, so no hover either
  expect(await underlined("the docs")).toBe(false);
  expect(await underlined("mail")).toBe(false);
  expect(pointers.at(-1)).toBe("default");

  await mockMouse.moveTo(at("the docs"), y);
  await mockMouse.moveTo(at("the docs"), y + 3); // off the reply
  expect(await underlined("the docs")).toBe(false);
  expect(pointers.at(-1)).toBe("default");
  renderer.destroy();
});
