// Quote: a highlighted part of a reply, or the whole last one, goes into the prompt as "> " lines.
import { expect, test } from "bun:test";
import { TextareaRenderable } from "@opentui/core";
import { testRender } from "@opentui/react/test-utils";
import { App } from "../src/app";
import type { Message } from "../src/state/types";
import { sampleState } from "./fixtures/sample";

const noSkills = () => new Set<string>();
const agent = (text: string): Message => ({
  role: "agent",
  text,
  streaming: false,
  at: 0,
});

async function setup(messages: Message[]) {
  const s = sampleState();
  const threads = [{ ...s.threads[0]!, messages }, ...s.threads.slice(1)];
  const r = await testRender(
    <App initialState={{ ...s, threads }} skillNames={noSkills} />,
    { width: 120, height: 40, kittyKeyboard: true },
  );
  r.renderer.copyToClipboardOSC52 = () => true; // never the real clipboard
  const frame = async () => {
    for (let i = 0; i < 3; i++) (await r.renderOnce(), await Bun.sleep(5));
    return r.captureCharFrame();
  };
  const place = async (text: string) => {
    const lines = (await frame()).split("\n");
    const y = lines.findIndex((l) => l.includes(text));
    if (y < 0) throw new Error(`"${text}" is not on the screen`);
    return { x: lines[y]!.indexOf(text), y };
  };
  await frame();
  return {
    ...r,
    frame,
    highlight: async (from: string, to = from) => {
      const a = await place(from);
      const b = await place(to);
      await r.mockMouse.drag(a.x, a.y, b.x + to.length - 1, b.y);
    },
    click: async (text: string) => {
      const { x, y } = await place(text);
      await r.mockMouse.click(x + 1, y);
      await frame();
    },
    quoteKey: async () => {
      r.mockInput.pressKey("y", { ctrl: true });
      await frame();
    },
    prompt: () => {
      const box = r.renderer.currentFocusedEditor;
      if (!(box instanceof TextareaRenderable)) throw new Error("no prompt");
      return box.plainText;
    },
  };
}

test("the button quotes the highlighted part, and the answer goes below it", async () => {
  const t = await setup([agent("The limit is read once, at startup.")]);
  expect(await t.frame()).not.toContain("Quote");
  await t.highlight("read once");
  await t.click("Quote");
  expect(t.prompt()).toBe("> read once\n\n");
  await t.mockInput.typeText("Why?");
  expect(t.prompt()).toBe("> read once\n\nWhy?");
  expect(await t.frame()).not.toContain("Quote ");
  t.renderer.destroy();
});

test("Ctrl+Y quotes into a prompt that has text, twice, and one undo takes one quote", async () => {
  const t = await setup([agent("First point.\n\nSecond point.")]);
  await t.mockInput.typeText("About this:");
  await t.highlight("First point");
  await t.quoteKey();
  const one = "About this:\n\n> First point\n\n";
  expect(t.prompt()).toBe(one);
  await t.mockInput.typeText("No.");
  await t.highlight("Second point");
  await t.quoteKey();
  expect(t.prompt()).toBe(`${one}No.\n\n> Second point\n\n`);
  (t.renderer.currentFocusedEditor as TextareaRenderable).undo();
  expect(t.prompt()).toBe(`${one}No.`);
  t.renderer.destroy();
});

test("with no highlight Ctrl+Y quotes the whole last reply, with its code and empty lines", async () => {
  const t = await setup([
    agent("Old."),
    { role: "user", text: "And now?", at: 0 } as Message,
    agent("Run this:\n\n```sh\nbun test\n```\n"),
  ]);
  await t.quoteKey();
  expect(t.prompt()).toBe("> Run this:\n>\n> ```sh\n> bun test\n> ```\n\n");
  t.renderer.destroy();
});

test("a highlight over two paragraphs and code keeps its lines", async () => {
  const t = await setup([
    agent("First part.\n\n```ts\nconst limit = 20;\n```\n\nLast part."),
  ]);
  await t.highlight("First part", "Last part");
  await t.quoteKey();
  const lines = t.prompt().trimEnd().split("\n");
  expect(lines.every((l) => l.startsWith(">"))).toBe(true);
  expect(lines[0]).toBe("> First part.");
  expect(lines).toContain("> const limit = 20;");
  expect(lines.at(-1)).toBe("> Last part");
  t.renderer.destroy();
});

test("no button for the user's own message or the prompt; a key takes the button away", async () => {
  const t = await setup([
    { role: "user", text: "My own words", at: 0 } as Message,
    agent("The answer."),
  ]);
  await t.mockInput.typeText("typed here");
  await t.highlight("typed");
  expect(await t.frame()).not.toContain("Quote");
  await t.highlight("My own");
  expect(await t.frame()).not.toContain("Quote");
  await t.highlight("answer");
  expect(await t.frame()).toContain("Quote");
  await t.mockInput.typeText("!");
  expect(await t.frame()).not.toContain("Quote");
  t.renderer.destroy();
});

test("Ctrl+Y on a highlight outside the replies quotes nothing and says why", async () => {
  const t = await setup([
    { role: "user", text: "My own words", at: 0 } as Message,
    agent("The answer."),
  ]);
  await t.mockInput.typeText("typed");
  await t.highlight("My own");
  await t.quoteKey();
  const frame = await t.frame();
  expect(frame).toContain("Only text from a reply can be quoted");
  expect(frame).not.toContain("> The answer");
  t.renderer.destroy();
});

test("Ctrl+Y without a reply says so", async () => {
  const t = await setup([]);
  await t.quoteKey();
  expect(await t.frame()).toContain("No reply to quote yet");
  expect(t.prompt()).toBe("");
  t.renderer.destroy();
});
