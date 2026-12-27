// Another screen over the conversation (an image, help) and back: the same place, folds and block cursor.
import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { createRef, useState } from "react";
import { App } from "../src/app";
import { Transcript, type TranscriptView } from "../src/components/Transcript";
import type { Message } from "../src/state/types";
import { sampleState } from "./fixtures/sample";

const PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  ),
);

async function open(messages: Message[]) {
  const s = sampleState();
  const t1 = { ...s.threads[0]!, messages };
  const r = await testRender(
    <App
      initialState={{
        ...s,
        threads: [t1, ...s.threads.slice(1)],
        focus: "transcript",
      }}
      skillNames={() => new Set<string>()}
    />,
    { width: 120, height: 32, useMouse: true },
  );
  const frame = async () => {
    for (let i = 0; i < 4; i++) (await r.renderOnce(), await Bun.sleep(15));
    return r.captureCharFrame();
  };
  // The conversation's column, without the scrollbar's own column.
  const reading = async () =>
    (await frame())
      .split("\n")
      .slice(2, 27)
      .map((l) => l.slice(28, 115).trimEnd())
      .join("\n");
  return { ...r, frame, reading };
}

const messages = (): Message[] =>
  Array.from({ length: 30 }, (_, i): Message[] => [
    { role: "user", text: `question ${i}`, at: i },
    {
      role: "agent",
      text: `answer ${i}\n\n\`\`\`ts\nconst n = ${i};\nconst m = ${i};\n\`\`\``,
      streaming: false,
      at: i,
    },
    ...(i === 12
      ? [
          {
            role: "image" as const,
            image: { name: "shot.png", source: PNG, width: 1, height: 1 },
          } as Message,
        ]
      : []),
  ]).flat();

test("help and a full-size image come back to the same place", async () => {
  const r = await open(messages());
  expect(await r.reading()).toContain("answer 29"); // starts at the end
  const wheel = async (n: number, dir: "up" | "down") => {
    for (let i = 0; i < n; i++) await r.mockMouse.scroll(60, 12, dir);
  };
  for (let i = 0; i < 60 && !(await r.reading()).includes("shot.png"); i++)
    await wheel(4, "up");
  const before = await r.reading();
  expect(before).toContain("shot.png");
  expect(before).not.toContain("answer 29");

  r.mockInput.pressKey("F1");
  expect(await r.frame()).not.toContain("shot.png");
  r.mockInput.pressEscape();
  await Bun.sleep(60);
  expect(await r.reading()).toBe(before);

  const lines = (await r.frame()).split("\n");
  const y = lines.findIndex((l) => l.includes("shot.png"));
  await r.mockMouse.click(lines[y]!.indexOf("shot.png"), y);
  expect(await r.frame()).toContain("Esc close");
  r.mockInput.pressEscape();
  await Bun.sleep(60);
  expect(await r.reading()).toBe(before);
  r.renderer.destroy();
});

test("a reader at the end stays at the end", async () => {
  const r = await open(messages());
  const before = await r.reading();
  r.mockInput.pressKey("F1");
  await r.frame();
  r.mockInput.pressEscape();
  await Bun.sleep(60);
  expect(await r.reading()).toBe(before);
  expect(before).toContain("answer 29");
  r.renderer.destroy();
});

test("inside a long answer, with a fold opened, and after new text arrived", async () => {
  const view = createRef<TranscriptView | null>();
  const long = Array.from({ length: 80 }, (_, i) => `line ${i}.`).join("\n\n");
  let setShown = (_: boolean) => {};
  let setExtra = (_: Message[]) => {};
  const base: Message[] = [
    { role: "thought", text: "a hidden thought\nsecond line of it" } as Message,
    { role: "user", text: "go", at: 1 },
    { role: "agent", text: long, streaming: false, at: 1 },
  ];
  function Host() {
    const [shown, show] = useState(true);
    const [extra, add] = useState<Message[]>([]);
    setShown = show;
    setExtra = add;
    const thread = {
      ...sampleState().threads[0]!,
      messages: [...base, ...extra],
    };
    return shown ? (
      <Transcript
        thread={thread}
        projectName="p"
        projectPath="/p"
        width={76}
        focused
        onFocus={() => {}}
        view={view}
      />
    ) : (
      <text>another screen</text>
    );
  }
  const r = await testRender(<Host />, {
    width: 80,
    height: 24,
    useMouse: true,
  });
  const frame = async () => {
    for (let i = 0; i < 4; i++) (await r.renderOnce(), await Bun.sleep(15));
    return r
      .captureCharFrame()
      .split("\n")
      .map((l) => l.slice(0, 76).trimEnd())
      .join("\n");
  };
  await frame();
  for (let i = 0; i < 12; i++) await r.mockMouse.scroll(40, 12, "up");
  const before = await frame();
  expect(before).not.toContain("line 79.");
  expect(before).not.toContain("go");
  setShown(false);
  expect(await frame()).toContain("another screen");
  setExtra([
    { role: "user", text: "more", at: 2 },
    { role: "agent", text: long, streaming: false, at: 2 },
  ]);
  setShown(true);
  expect(await frame()).toBe(before);

  for (let i = 0; i < 200; i++) await r.mockMouse.scroll(40, 12, "up");
  r.mockInput.pressKey("]");
  await frame();
  r.mockInput.pressEnter();
  const opened = await frame();
  expect(opened).toContain("second line of it");
  setShown(false);
  await frame();
  setShown(true);
  expect(await frame()).toBe(opened);
  r.renderer.destroy();
});

test("a thread whose messages are still on the way says so, and does not look like a new one", async () => {
  const thread = {
    ...sampleState().threads[0]!,
    messages: [],
    summary: { turns: [] },
  };
  const r = await testRender(
    <Transcript
      thread={thread}
      projectName="p"
      projectPath="/p"
      width={76}
      focused
      onFocus={() => {}}
    />,
    { width: 80, height: 20 },
  );
  await r.renderOnce();
  expect(r.captureCharFrame()).toContain("Loading the conversation…");
  expect(r.captureCharFrame()).not.toContain("agent ");
  r.renderer.destroy();
});

test("a long thread opens at its end with its last blocks; the top shows the ones before, and the place stays", async () => {
  const long = Array.from({ length: 300 }, (_, i): Message[] => [
    { role: "user", text: `question ${i}`, at: i },
    { role: "agent", text: `answer ${i}`, streaming: false, at: i },
  ]).flat();
  const r = await open(long);
  expect(await r.frame()).toContain("answer 299");
  const top = async () => {
    r.mockInput.pressKey("HOME");
    return r.frame();
  };
  // 100 blocks show: the first is question 250. At the top the 100 before it come, and it stays where it is.
  const first = await top();
  expect(first).toContain("question 250");
  expect(first).not.toContain("question 249");
  await r.mockMouse.scroll(60, 12, "up");
  expect(await r.frame()).toContain("answer 249");
  let shown = await top();
  expect(shown).toContain("question 200"); // the first of the 100 that came, held at the top
  for (let i = 0; i < 8 && !/question 0\s/.test(shown); i++)
    shown = await top();
  expect(shown).toMatch(/question 0\s/);
  r.renderer.destroy();
});

test("the row above the first block says how many messages wait, and a click shows them", async () => {
  const thread = {
    ...sampleState().threads[0]!,
    status: "idle" as const,
    approval: null,
    messages: Array.from({ length: 150 }, (_, i): Message => ({
      role: "notice",
      text: `note ${i}.`,
    })),
  };
  // Compact: a notice is one row, so the 100 that show do not fill 150 rows and the reader cannot scroll.
  const r = await testRender(
    <Transcript
      thread={thread}
      projectName="p"
      projectPath="/p"
      width={76}
      density="compact"
      focused
      onFocus={() => {}}
    />,
    { width: 80, height: 150, useMouse: true },
  );
  const frame = async () => {
    for (let i = 0; i < 4; i++) (await r.renderOnce(), await Bun.sleep(15));
    return r.captureCharFrame();
  };
  const before = await frame();
  expect(before).toContain("50 earlier messages");
  expect(before).toContain("note 50.");
  expect(before).not.toContain("note 49.");
  const row = before.split("\n").findIndex((l) => l.includes("earlier"));
  await r.mockMouse.click(10, row);
  const after = await frame();
  expect(after).toContain("note 49.");
  expect(after).not.toContain("earlier messages");

  r.renderer.destroy();
});

test("while the messages before a thread's end are on the way, the first row says so", async () => {
  const thread = {
    ...sampleState().threads[0]!,
    status: "idle" as const,
    approval: null,
    earlier: 40,
    messages: [{ role: "notice", text: "the end" } as Message],
  };
  const r = await testRender(
    <Transcript
      thread={thread}
      projectName="p"
      projectPath="/p"
      width={76}
      focused
      onFocus={() => {}}
    />,
    { width: 80, height: 20 },
  );
  await r.renderOnce();
  expect(r.captureCharFrame()).toContain("Loading earlier messages…");
  r.renderer.destroy();
});
