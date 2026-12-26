// SPEC-composer-keys step 36: ↑↓ history, Ctrl+R search, Esc Esc and Ctrl+C clear the prompt.
import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { App } from "../src/app";
import { promptHistory } from "../src/components/Composer";
import type { Message } from "../src/state/types";
import { createFakeAgent } from "./fixtures/fake-agent";
import { sampleState } from "./fixtures/sample";

const noSkills = () => new Set<string>();
// A lone Esc waits for the terminal's escape-sequence timeout before it arrives.
const esc = async (m: { pressEscape: () => void }) => (
  m.pressEscape(),
  await Bun.sleep(60)
);
// The sample's first thread has two prompts, oldest first: "try the build once", "show me every block …".
const OLD = "try the build once";
const NEW = "show me every block the transcript can draw";

async function setup() {
  const s = sampleState();
  const idle = {
    ...s,
    threads: s.threads.map((t) => ({
      ...t,
      status: "idle" as const,
      approval: null,
    })),
  };
  let disposed = 0;
  const agent = createFakeAgent({ tickMs: 1 });
  agent.dispose = async () => void disposed++;
  const r = await testRender(
    <App agents={[agent]} initialState={idle} skillNames={noSkills} />,
    { width: 120, height: 32, exitOnCtrlC: false },
  );
  await r.renderOnce();
  const frame = async () => (await r.renderOnce(), r.captureCharFrame());
  // The composer's rows: the transcript shows the same prompts, so only these rows count.
  const prompt = async () => {
    const lines = (await frame()).split("\n");
    const top = lines.findLastIndex((l) => l.includes("Prompt"));
    return lines.slice(top + 1, top + 4).join("\n");
  };
  return { ...r, frame, prompt, disposed: () => disposed };
}

test("promptHistory: user prompts oldest first, no empty ones or adjacent repeats; a child's task is left out", () => {
  const user = (text: string): Message => ({ role: "user", text, at: 0 });
  const messages = [
    user("task"),
    user("a"),
    { role: "agent", text: "x", streaming: false, at: 0 } as Message,
    user("a"),
    user("  "),
    user("b"),
    user("a"),
  ];
  const texts = (child: boolean) =>
    promptHistory(messages, child).map((e) => e.text);
  expect(texts(false)).toEqual(["task", "a", "b", "a"]);
  expect(texts(true)).toEqual(["a", "b", "a"]);
});

test("↑ recalls older prompts, ↓ newer ones, and ↓ past the newest gives the draft back", async () => {
  const { mockInput, prompt, renderer } = await setup();
  await mockInput.typeText("my draft");
  mockInput.pressArrow("up");
  expect(await prompt()).toContain(NEW);
  mockInput.pressArrow("up");
  expect(await prompt()).toContain(OLD);
  mockInput.pressArrow("up"); // the oldest: stays
  expect(await prompt()).toContain(OLD);
  mockInput.pressArrow("down");
  expect(await prompt()).toContain(NEW);
  mockInput.pressArrow("down");
  const p = await prompt();
  expect(p).toContain("my draft");
  expect(p).not.toContain(NEW);
  renderer.destroy();
});

test("↑ in a prompt of several lines moves the cursor up first", async () => {
  const { mockInput, prompt, renderer } = await setup();
  await mockInput.typeText("line one");
  mockInput.pressKey("j", { ctrl: true });
  await mockInput.typeText("line two");
  mockInput.pressArrow("up"); // to line one
  expect(await prompt()).toContain("line two");
  mockInput.pressArrow("up"); // from the first row: history
  expect(await prompt()).toContain(NEW);
  renderer.destroy();
});

test("Ctrl+R searches earlier prompts; Enter puts one in the prompt without sending; Esc gives the draft back", async () => {
  const { mockInput, frame, prompt, renderer } = await setup();
  await mockInput.typeText("abc");
  mockInput.pressKey("r", { ctrl: true });
  await mockInput.typeText("BUILD");
  let f = await frame();
  expect(f).toContain("Earlier prompts");
  expect(f).toContain("1 of 2");
  mockInput.pressEnter();
  f = await frame();
  expect(f).not.toContain("Earlier prompts");
  await Bun.sleep(50);
  expect(await prompt()).toContain(OLD); // still there: a sent prompt leaves the composer

  mockInput.pressKey("u", { ctrl: true }); // empty the prompt
  await mockInput.typeText("mine");
  mockInput.pressKey("r", { ctrl: true });
  await mockInput.typeText("zzz");
  mockInput.pressEnter(); // no match: nothing is sent
  expect(await frame()).toContain('No earlier prompt matches "zzz"');
  await esc(mockInput);
  f = await frame();
  expect(f).not.toContain("No earlier prompt");
  expect(await prompt()).toContain("mine");
  renderer.destroy();
});

test("Esc Esc clears the prompt, and ↑ brings it back", async () => {
  const { mockInput, frame, prompt, renderer } = await setup();
  await mockInput.typeText("long prompt");
  await esc(mockInput);
  expect(await frame()).toContain("Esc again to clear the prompt");
  expect(await prompt()).toContain("long prompt");
  await esc(mockInput);
  expect(await prompt()).not.toContain("long prompt");
  mockInput.pressArrow("up");
  expect(await prompt()).toContain("long prompt");
  renderer.destroy();
});

test("a single Esc does not clear after 800 ms", async () => {
  const { mockInput, prompt, renderer } = await setup();
  await mockInput.typeText("keep me");
  await esc(mockInput);
  await Bun.sleep(800);
  await esc(mockInput);
  expect(await prompt()).toContain("keep me");
  renderer.destroy();
});

test("Ctrl+C clears a filled prompt and habi stays; with the prompt empty it quits", async () => {
  const { mockInput, prompt, renderer, disposed } = await setup();
  await mockInput.typeText("oops");
  mockInput.pressKey("c", { ctrl: true });
  await Bun.sleep(20);
  expect(disposed()).toBe(0);
  expect(await prompt()).not.toContain("oops");
  mockInput.pressArrow("up");
  expect(await prompt()).toContain("oops");
  mockInput.pressKey("c", { ctrl: true }); // clears the recalled prompt
  await Bun.sleep(20);
  expect(disposed()).toBe(0);
  mockInput.pressKey("c", { ctrl: true }); // empty: quits
  await Bun.sleep(20);
  expect(disposed()).toBe(1);
  expect(renderer.isDestroyed).toBe(true);
});

test("attachments: a recalled prompt does not take the draft's along; Ctrl+R gives a cleared prompt's back", async () => {
  const { mockInput, frame, prompt, renderer } = await setup();
  const chip = "pasted text 1";
  await mockInput.typeText("with file");
  await mockInput.pasteBracketedText("y".repeat(40 * 1024)); // 32 KiB or more: an attachment
  expect(await frame()).toContain(chip);

  mockInput.pressArrow("up"); // an older prompt: text only
  expect(await prompt()).toContain(NEW);
  expect(await frame()).not.toContain(chip);
  mockInput.pressArrow("down"); // the draft comes back with its attachment
  expect(await prompt()).toContain("with file");
  expect(await frame()).toContain(chip);

  mockInput.pressKey("c", { ctrl: true }); // clear: saved with the attachment
  await Bun.sleep(20);
  expect(await frame()).not.toContain(chip);
  mockInput.pressKey("r", { ctrl: true });
  await mockInput.typeText("with");
  await frame();
  mockInput.pressEnter();
  expect(await prompt()).toContain("with file");
  expect(await frame()).toContain(chip);

  mockInput.pressKey("r", { ctrl: true }); // Esc in a search keeps the draft's attachment
  await esc(mockInput);
  expect(await frame()).toContain(chip);
  renderer.destroy();
});

test("Ctrl+C during a Ctrl+R search clears the draft the search replaced, not the query, and does not quit", async () => {
  const { mockInput, frame, prompt, renderer, disposed } = await setup();
  await mockInput.typeText("my real draft");
  mockInput.pressKey("r", { ctrl: true }); // the search box is empty; the draft waits
  await frame();
  mockInput.pressKey("c", { ctrl: true });
  await Bun.sleep(20);
  expect(disposed()).toBe(0); // the draft counts, so habi stays
  expect(await frame()).not.toContain("Earlier prompts");
  mockInput.pressArrow("up");
  expect(await prompt()).toContain("my real draft");
  renderer.destroy();
});

test("Ctrl+C during a Ctrl+R search started on an empty prompt ends the search; the next Ctrl+C quits", async () => {
  const { mockInput, frame, renderer, disposed } = await setup();
  mockInput.pressKey("r", { ctrl: true });
  await mockInput.typeText("build");
  expect(await frame()).toContain("Earlier prompts");
  mockInput.pressKey("c", { ctrl: true });
  await Bun.sleep(20);
  expect(disposed()).toBe(0);
  expect(await frame()).not.toContain("Earlier prompts");
  mockInput.pressKey("c", { ctrl: true }); // nothing left in the prompt
  await Bun.sleep(20);
  expect(disposed()).toBe(1);
  expect(renderer.isDestroyed).toBe(true);
});

test("Ctrl+R lists a repeated prompt at its newest use, so Enter picks the newest", async () => {
  const { mockInput, frame, prompt, renderer } = await setup();
  await mockInput.typeText(OLD); // history now reads OLD, NEW, OLD (cleared)
  mockInput.pressKey("c", { ctrl: true });
  await Bun.sleep(20);
  mockInput.pressKey("r", { ctrl: true });
  const lines = (await frame()).split("\n");
  const hint = lines.findIndex((l) => l.includes("Earlier prompts"));
  const rows = lines
    .slice(0, hint)
    .filter((l) => l.includes(OLD) || l.includes(NEW))
    .slice(-2);
  expect(rows[0]).toContain(OLD); // newest first
  expect(rows[1]).toContain(NEW);
  expect(lines[hint]).toContain("2 of 2");
  mockInput.pressEnter();
  expect(await prompt()).toContain(OLD);
  renderer.destroy();
});
