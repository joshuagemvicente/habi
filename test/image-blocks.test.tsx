// "[Image #1]" in the prompt: one block for the cursor, Backspace and undo; it carries its image everywhere.
import { expect, test } from "bun:test";
import type { TextareaRenderable } from "@opentui/core";
import { testRender } from "@opentui/react/test-utils";
import { createRef, useState } from "react";
import type { AgentImage, Attachment } from "../src/agents/types";
import { Composer, type Draft } from "../src/components/Composer";
import {
  imageBlocks,
  withBlocks,
  withoutBlocks,
} from "../src/state/image-blocks";

const img = (name: string): AgentImage => ({
  name,
  source: new TextEncoder().encode(name),
});
const names = (images?: Attachment[]) => images?.map((i) => i.name);

test("imageBlocks: only where an image says so; withBlocks adds the missing ones at the end", () => {
  const text = "[Image #1] and [Image #1]";
  expect(imageBlocks(text, [img("a")])).toEqual([]); // typed by hand
  expect(imageBlocks(text, [{ ...img("a"), at: 15 }])).toMatchObject([
    { start: 15, end: 25, n: 1 },
  ]);
  expect(imageBlocks("moved [Image #1]", [{ ...img("a"), at: 3 }])).toEqual([]);
  const old = withBlocks({ text: "look", images: [img("a"), img("b")] });
  expect(old.text).toBe("look [Image #1] [Image #2]");
  expect(imageBlocks(old.text, old.images)).toHaveLength(2);
  expect(withBlocks(old)).toEqual(old);
  expect(withoutBlocks(old.text, old.images)).toBe("look");
  expect(withoutBlocks(text, [])).toBe(text);
});

async function setup(initial: Draft = { text: "" }, history: Draft[] = []) {
  const box = createRef<TextareaRenderable>();
  const sent: { text: string; images: Attachment[] }[] = [];
  let draft: Draft = initial;
  let clipboard = img("one.png");
  let show = (_: boolean) => {};
  function Host() {
    const [shown, setShown] = useState(true);
    show = setShown;
    if (!shown) return null;
    return (
      <Composer
        initialDraft={draft}
        inputRef={box}
        busy={null}
        focused
        onFocus={() => {}}
        onSubmit={(text, _, images) => (sent.push({ text, images }), true)}
        onDraftChange={(d) => (draft = d)}
        history={history}
        loadPulls={async () => []}
        readClipboardImage={async () => clipboard}
      />
    );
  }
  const r = await testRender(<Host />, { width: 80, height: 14 });
  const frame = async () => {
    for (let i = 0; i < 3; i++) (await r.renderOnce(), await Bun.sleep(5));
    return r.captureCharFrame();
  };
  await frame();
  return {
    ...r,
    box,
    sent,
    frame,
    text: () => box.current!.plainText,
    remount: async () => {
      show(false);
      await frame();
      show(true);
      await frame();
    },
    paste: async (name: string) => {
      clipboard = img(name);
      r.mockInput.pressKey("v", { ctrl: true });
      await frame();
    },
    enter: async () => {
      r.mockInput.pressEnter();
      await frame();
      return sent.at(-1)!;
    },
  };
}

test("two images around text go in the order of their blocks, and a typed block is plain text", async () => {
  const t = await setup();
  await t.paste("two.png");
  await t.mockInput.typeText(" beside [Image #9]");
  t.box.current!.cursorOffset = 0;
  await t.paste("one.png");
  await t.mockInput.typeText(" is ");
  expect(t.text()).toBe("[Image #2] is [Image #1] beside [Image #9]");
  const { text, images } = await t.enter();
  expect(text).toBe("[Image #2] is [Image #1] beside [Image #9]");
  expect(names(images)).toEqual(["one.png", "two.png"]);
  await t.paste("next.png");
  expect(t.text()).toBe("[Image #1]"); // a new prompt counts from 1
  t.renderer.destroy();
});

test("one Backspace takes a block and its image, undo brings both back, and its number is not used again", async () => {
  const t = await setup();
  await t.paste("one.png");
  await t.mockInput.typeText(" ");
  await t.paste("two.png");
  t.mockInput.pressBackspace();
  await t.frame();
  expect(t.text()).toBe("[Image #1] ");
  t.box.current!.undo();
  await t.frame();
  expect(t.text()).toBe("[Image #1] [Image #2]");
  t.mockInput.pressBackspace();
  await t.paste("three.png");
  expect(t.text()).toBe("[Image #1] [Image #3]");
  t.box.current!.cursorOffset = 0;
  t.mockInput.pressKey("DELETE"); // forwards: the first one goes, the last stays
  await t.frame();
  expect(t.text()).toBe(" [Image #3]");
  expect(names((await t.enter()).images)).toEqual(["three.png"]);
  t.renderer.destroy();
});

test("a thread switch and Ctrl+R's Esc keep the images; so does a recalled prompt", async () => {
  const t = await setup({ text: "" }, [
    { text: "old", images: [img("old.png")] }, // from before the blocks
  ]);
  await t.mockInput.typeText("see ");
  await t.paste("one.png");
  await t.paste("two.png");
  t.mockInput.pressBackspace();
  await t.remount();
  expect(t.text()).toBe("see [Image #1]");
  await t.paste("three.png");
  expect(t.text()).toBe("see [Image #1][Image #3]");
  await t.remount();
  t.mockInput.pressKey("r", { ctrl: true });
  await t.frame();
  expect(t.text()).toBe("");
  t.mockInput.pressEscape();
  await Bun.sleep(60);
  await t.frame();
  expect(t.text()).toBe("see [Image #1][Image #3]");
  t.mockInput.pressArrow("up");
  await t.frame();
  expect(t.text()).toBe("old [Image #1]");
  t.mockInput.pressArrow("down");
  await t.frame();
  expect(names((await t.enter()).images)).toEqual(["one.png", "three.png"]);

  t.mockInput.pressArrow("up");
  await t.frame();
  expect(names((await t.enter()).images)).toEqual(["old.png"]);
  t.renderer.destroy();
});

test("a block at the end opens no # list; a long pasted text goes only with its ×", async () => {
  const t = await setup();
  await t.paste("one.png");
  expect(await t.frame()).not.toContain("pull request");
  t.mockInput.pressBackspace();
  await t.mockInput.pasteBracketedText("y".repeat(40 * 1024));
  let f = await t.frame();
  expect(f).toContain("pasted text 1");
  t.mockInput.pressBackspace();
  f = await t.frame();
  expect(f).toContain("pasted text 1");
  const lines = f.split("\n");
  const y = lines.findIndex((l) => l.includes("pasted text 1"));
  await t.mockMouse.click(lines[y]!.indexOf("pasted"), y); // the name is no button
  expect(await t.frame()).toContain("pasted text 1");
  await t.mockMouse.click(lines[y]!.indexOf("×"), y);
  expect(await t.frame()).not.toContain("pasted text 1");
  t.renderer.destroy();
});

/** The prompt box's lines, without its border. */
const boxLines = (frame: string) =>
  frame.split("\n").flatMap((l) => /[┃│](.*)[┃│]/.exec(l)?.[1]?.trim() ?? []);

test("a block that does not fit on the line goes to the next one in one piece, at every length", async () => {
  const words =
    "please have a look at this one and tell me what is wrong with the settings page, it looks odd";
  for (let n = 55; n <= words.length; n++) {
    const typed = `${n % 2 ? "日本 é 😀\nsecond\n" : ""}${words.slice(0, n)}`;
    const t = await setup({ text: typed });
    await t.paste("one.png");
    const frame = await t.frame();
    expect(frame).toContain("[Image #1]");
    expect(boxLines(frame).join(" ")).toContain("please have"); // the first line stays in sight
    const { text, images } = await t.enter();
    expect(text.replace("\n[", "[")).toBe(`${typed}[Image #1]`);
    expect(imageBlocks(text, images)).toHaveLength(1);
    t.renderer.destroy();
  }
});

test("a block with room stays on its line; the break before one goes and comes with it on undo and redo", async () => {
  const t = await setup();
  await t.mockInput.typeText("look at ");
  await t.paste("one.png");
  expect(t.text()).toBe("look at [Image #1]");
  await t.mockInput.typeText(` ${"word ".repeat(9)}`);
  const before = t.text();
  await t.paste("two.png");
  await t.paste("three.png"); // it still fits beside the second
  expect(t.text()).toBe(`${before}\n[Image #2][Image #3]`);
  t.box.current!.undo();
  t.box.current!.undo();
  await t.frame();
  expect(t.text()).toBe(before);
  t.box.current!.redo();
  await t.frame();
  expect(t.text()).toBe(`${before}\n[Image #2]`);
  expect(names((await t.enter()).images)).toEqual(["one.png", "two.png"]);
  t.renderer.destroy();
});

test("a block in the middle of a text stays in one piece, and the text after it follows", async () => {
  const start = "word ".repeat(13);
  const t = await setup({ text: `${start}and the end` });
  t.box.current!.cursorOffset = start.length;
  await t.paste("one.png");
  expect(await t.frame()).toContain("[Image #1]and the end");
  await t.mockInput.typeText(" ");
  expect(t.text()).toBe(`${start}\n[Image #1] and the end`);
  t.renderer.destroy();
});

test("the box is as high as the wrapped words need, also after a resize, up to 6 lines", async () => {
  const long = `${"a".repeat(45)} ${"b".repeat(45)} ${"c".repeat(45)}`; // 2 lines by characters, 3 by words
  const t = await setup({ text: long });
  expect(boxLines(await t.frame())).toHaveLength(3);
  t.resize(50, 14);
  const narrow = boxLines(await t.frame());
  expect(narrow.join("")).toContain("aaa");
  expect(narrow).toHaveLength(6); // each word takes two lines
  t.resize(80, 14);
  expect(boxLines(await t.frame())).toHaveLength(3);
  await t.mockInput.typeText(` ${"d".repeat(45)}`);
  expect(boxLines(await t.frame())).toHaveLength(4);
  await t.mockInput.typeText(` ${"word ".repeat(80)}`);
  expect(boxLines(await t.frame())).toHaveLength(6);
  t.renderer.destroy();
});
