import { describe, expect, test } from "bun:test";
import { MouseButtons, setRendererCapabilities } from "@opentui/core/testing";
import { testRender } from "@opentui/react/test-utils";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createAcpAgent } from "../src/agents/transports/acp/client";
import { habiServer } from "../src/agents/transports/acp/mcp";
import { startingHost } from "../src/agents/mcp/habi-server";
import { createFakeAgent } from "./fixtures/fake-agent";
import { agentCatalog } from "../src/agents/catalog";
import type { ProviderAuth } from "../src/agents/auth";
import type { Agent, AgentEvent } from "../src/agents/types";
import { App as RealApp } from "../src/app";
import { loadMessages, loadState, openDb, saveState } from "../src/core/db";
import {
  acceptSteps,
  agentStep,
  shows,
  startReviewed,
  until as eventually,
} from "./fixtures/new-thread";
import { sampleState } from "./fixtures/sample";
import { defaultSettings } from "../src/core/settings";

// Most tests start from the sample threads; habi itself starts empty (see the empty-start test).
const noSkills = () => new Set<string>(); // the tests do not read this machine's skill folders
const App = (props: Parameters<typeof RealApp>[0]) => (
  <RealApp
    initialState={sampleState(props.settings)}
    skillNames={noSkills}
    {...props}
    agents={props.agents ?? [createFakeAgent()]}
  />
);

test("typing a prompt shows it and streams a reply", async () => {
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, { width: 100, height: 24 });
  await renderOnce();
  expect(captureCharFrame()).toContain("Threads");

  await mockInput.typeText("hello agent");
  mockInput.pressEnter();
  await Bun.sleep(1200);
  await renderOnce();

  const frame = captureCharFrame();
  expect(frame).toContain("┃ hello agent");
  expect(frame).toContain("Here is the plan:");
  renderer.destroy();
});

test("hides the thread sidebar under 90 columns", async () => {
  const { renderOnce, captureCharFrame, renderer } = await testRender(<App />, {
    width: 80,
    height: 24,
  });
  await renderOnce();
  const frame = captureCharFrame();
  expect(frame).not.toContain("Threads");
  expect(frame).toContain("Prompt");
  renderer.destroy();
});

test("asks for a bigger terminal under 80x24", async () => {
  const { renderOnce, captureCharFrame, renderer } = await testRender(<App />, {
    width: 70,
    height: 20,
  });
  await renderOnce();
  expect(captureCharFrame()).toContain("habi needs 80x24 (now 70x20)");
  renderer.destroy();
});

test("Tab cycles focus prompt → threads → transcript, Shift+Tab goes back", async () => {
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, { width: 100, height: 24 });
  await renderOnce();
  expect(captureCharFrame()).toContain("▸ Prompt");
  mockInput.pressTab();
  await renderOnce();
  expect(captureCharFrame()).toContain("▸ Threads");
  mockInput.pressTab();
  await renderOnce();
  expect(captureCharFrame()).toContain("▸ design demo");
  mockInput.pressTab({ shift: true });
  await renderOnce();
  expect(captureCharFrame()).toContain("▸ Threads");
  renderer.destroy();
});

test("Ctrl+N, Enter on a project starts a thread there, named after its first prompt", async () => {
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, { width: 100, height: 24 });
  await renderOnce();
  mockInput.pressTab(); // focus leaves the prompt; the new thread brings it back
  mockInput.pressKey("n", { ctrl: true });
  await renderOnce();
  expect(captureCharFrame()).toContain("Choose the folder");

  mockInput.pressTab(); // from the path field to the projects list
  await renderOnce();
  mockInput.pressEnter();
  await acceptSteps({ mockInput, renderOnce, captureCharFrame });
  expect(captureCharFrame()).toContain("▸ Prompt");
  expect(captureCharFrame()).toContain(
    `New thread · fake · ${basename(process.cwd())}`,
  );

  await mockInput.typeText("rename the login button");
  mockInput.pressEnter();
  await shows(
    { mockInput, renderOnce, captureCharFrame },
    "rename the login button · fake",
  );
  renderer.destroy();
});

test("a typed folder path becomes a project; a missing one shows an error", async () => {
  const dir = mkdtempSync(join(tmpdir(), "habi-app-"));
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, { width: 100, height: 24 });
  await renderOnce();
  mockInput.pressKey("n", { ctrl: true });
  await renderOnce(); // keys are handled against the last rendered route
  expect(captureCharFrame()).toContain("~/"); // the path field starts in the home folder, focused

  mockInput.pressBackspace();
  mockInput.pressBackspace();
  await mockInput.typeText(join(dir, "missing"));
  mockInput.pressEnter();
  await renderOnce();
  expect(captureCharFrame()).toContain("Error: not a folder");

  for (const _ of "/missing") mockInput.pressBackspace();
  mockInput.pressEnter();
  await acceptSteps({ mockInput, renderOnce, captureCharFrame });
  expect(captureCharFrame()).toContain(`New thread · fake · ${basename(dir)}`);
  renderer.destroy();
});

test("↓ and → browse into a folder; Enter opens the highlighted one", async () => {
  const dir = mkdtempSync(join(tmpdir(), "habi-browse-"));
  mkdirSync(join(dir, "alpha", "inner"), { recursive: true });
  mkdirSync(join(dir, "beta"));
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, { width: 100, height: 30 });
  await renderOnce();
  mockInput.pressKey("n", { ctrl: true });
  await renderOnce();
  mockInput.pressBackspace();
  mockInput.pressBackspace();
  await mockInput.typeText(`${dir}/`);
  await renderOnce();
  expect(captureCharFrame()).toContain("alpha/");
  expect(captureCharFrame()).toContain("beta/");

  mockInput.pressArrow("down"); // highlight alpha
  await renderOnce();
  mockInput.pressArrow("right"); // go into it
  await renderOnce();
  expect(captureCharFrame()).toContain(`${dir}/alpha/`);
  expect(captureCharFrame()).toContain("inner/");

  mockInput.pressArrow("down"); // highlight inner
  await renderOnce();
  mockInput.pressEnter();
  await acceptSteps({ mockInput, renderOnce, captureCharFrame });
  expect(captureCharFrame()).toContain("New thread · fake · inner");
  renderer.destroy();
});

test("Esc leaves the new-thread screen without a thread", async () => {
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, { width: 100, height: 24 });
  await renderOnce();
  mockInput.pressKey("n", { ctrl: true });
  await renderOnce();
  mockInput.pressEscape();
  await Bun.sleep(50); // a lone Esc byte is held briefly in case an escape sequence follows
  await renderOnce();
  expect(captureCharFrame()).toContain("fix login bug");
  expect(captureCharFrame()).not.toContain("New thread · fake");
  renderer.destroy();
});

test("clicking + New thread opens the new-thread screen", async () => {
  const { mockMouse, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, {
      width: 100,
      height: 24,
      useMouse: true,
      autoFocus: false,
    });
  await renderOnce();
  const lines = captureCharFrame().split("\n");
  const row = lines.findIndex((l) => l.includes("+ New thread"));
  await mockMouse.click(lines[row]!.indexOf("+ New thread") + 2, row);
  await renderOnce();
  expect(captureCharFrame()).toContain("Choose the folder");
  renderer.destroy();
});

test("under 90 columns Ctrl+B shows the threads in place of the transcript", async () => {
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, { width: 80, height: 24 });
  await renderOnce();
  mockInput.pressKey("b", { ctrl: true });
  await renderOnce();
  const frame = captureCharFrame();
  expect(frame).toContain("▸ Threads");
  expect(frame).not.toContain("Prompt");
  renderer.destroy();
});

test("clicking a pane focuses it", async () => {
  const { mockMouse, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, {
      width: 100,
      height: 24,
      useMouse: true,
      autoFocus: false,
    });
  await renderOnce();
  await mockMouse.click(5, 5); // inside the 30-column sidebar
  await renderOnce();
  expect(captureCharFrame()).toContain("▸ Threads");
  renderer.destroy();
});

test("the demo thread draws every block: prompt bar, thinking, run, output, diff, error, footer", async () => {
  const { renderOnce, captureCharFrame, renderer } = await testRender(<App />, {
    width: 120,
    height: 100,
  });
  await renderOnce();
  const frame = captureCharFrame();
  for (const part of [
    "┃ show me every block",
    "▸ Thought for 3s",
    "▸ Explored",
    "✓ Edited src/theme.ts and 1 more file",
    "… 12 earlier lines",
    "+3 −2",
    "… Ctrl+D full diff",
    "▣ image",
    "✕ Error: the agent stopped",
    "✕ fake · error after 0:03",
    "✓ fake · 0:42",
  ])
    expect(frame).toContain(part);
  renderer.destroy();
});

test("in the transcript ] moves the block cursor and Enter unfolds thinking and a run", async () => {
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, { width: 120, height: 100 });
  await renderOnce();
  mockInput.pressTab();
  mockInput.pressTab(); // prompt → threads → transcript
  await renderOnce();
  expect(captureCharFrame()).not.toContain("A tour, then one real edit.");

  mockInput.pressKey("]"); // the thought
  await renderOnce();
  mockInput.pressEnter();
  await renderOnce();
  expect(captureCharFrame()).toContain("▶ ▾ Thought for 3s");
  expect(captureCharFrame()).toContain("A tour, then one real edit.");

  mockInput.pressKey("]"); // the run of 5 calls
  await renderOnce();
  mockInput.pressEnter();
  await renderOnce();
  expect(captureCharFrame()).toContain("src/hooks/useTheme.ts");
  expect(captureCharFrame()).toContain('"useTheme" in src/');
  renderer.destroy();
});

test("a short transcript (sticky to the bottom) scrolls the block under the cursor into view, up and back down", async () => {
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, { width: 120, height: 26 });
  await renderOnce();
  expect(captureCharFrame()).not.toContain("Thought for 3s"); // the top of the thread is out of view
  mockInput.pressTab();
  mockInput.pressTab(); // prompt → threads → transcript
  await renderOnce();
  mockInput.pressKey("]"); // the first stop: the thought, at the top
  await renderOnce();
  await renderOnce();
  expect(captureCharFrame()).toMatch(/▶ \S+ Thought for 3s/);
  for (let i = 0; i < 20; i++) (mockInput.pressKey("]"), await renderOnce()); // on to the last stop, at the bottom
  await renderOnce();
  expect(captureCharFrame()).toMatch(
    /▶ +✓ Edited src\/theme\.ts and 1 more file/,
  );
  renderer.destroy();
});

test("the transcript scrolls on the wheel and on ↑ / PgUp / Home when focused (SPEC-phase1 WARNs)", async () => {
  const { mockInput, mockMouse, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, { width: 120, height: 26 });
  await renderOnce();
  expect(captureCharFrame()).not.toContain("Thought for 3s");
  for (let i = 0; i < 40; i++) await mockMouse.scroll(60, 10, "up");
  await renderOnce();
  expect(captureCharFrame()).toContain("Thought for 3s"); // the wheel scrolled it, with no handler of habi's
  for (let i = 0; i < 40; i++) await mockMouse.scroll(60, 10, "down");
  await renderOnce();
  expect(captureCharFrame()).not.toContain("Thought for 3s");
  mockInput.pressTab();
  mockInput.pressTab(); // the transcript has focus
  await renderOnce();
  const top = async (press: () => void) => {
    mockInput.pressKey("END");
    await renderOnce();
    const atBottom = !captureCharFrame().includes("Thought for 3s");
    press();
    await renderOnce();
    return atBottom && captureCharFrame().includes("Thought for 3s");
  };
  const home = await top(() => mockInput.pressKey("HOME"));
  const up = await top(() =>
    Array.from({ length: 60 }, () => mockInput.pressArrow("up")),
  );
  const pageUp = await top(() =>
    Array.from({ length: 6 }, () => mockInput.pressKey("\x1b[5~")),
  ); // PageUp: the mock has no name for it
  expect({ home, up, pageUp }).toEqual({ home: true, up: true, pageUp: true });
  renderer.destroy();
});

test("sidebar and status bar show thread status; a waiting thread shows the approval bar", async () => {
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, { width: 120, height: 32 });
  await renderOnce();
  let frame = captureCharFrame();
  expect(frame).toContain("◆ add dark mode");
  expect(frame).toMatch(/[⠋⠙⠹] fix login bug/);
  expect(frame).toMatch(/Working · \d+s/);
  expect(frame).toContain("✕ bump deps");
  expect(frame).toContain("◐ 1 running · ◆ 1 waiting");

  mockInput.pressTab(); // threads
  await renderOnce();
  mockInput.pressArrow("down"); // add dark mode
  await renderOnce();
  mockInput.pressTab({ shift: true }); // back to the prompt, now the approval bar
  await renderOnce();
  frame = captureCharFrame();
  expect(frame).toContain("◆ Approval needed");
  expect(frame).toMatch(
    /◆ Edit src\/settings\/page\.tsx .*waiting for approval/,
  );
  renderer.destroy(); // answering a live approval: the "live mock" tests
});

test("mouse: a click on a thread row opens it; a drag over a block selects text without folding it", async () => {
  const { mockMouse, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, {
      width: 120,
      height: 100,
      useMouse: true,
      autoFocus: false,
    });
  await renderOnce();
  const rowOf = (text: string) =>
    captureCharFrame()
      .split("\n")
      .findIndex((line) => line.includes(text));

  const thought = rowOf("Thought for 3s");
  const x = captureCharFrame().split("\n")[thought]!.indexOf("Thought");
  await mockMouse.drag(x, thought, x + 6, thought);
  await renderOnce();
  expect(captureCharFrame()).not.toContain("A tour, then one real edit.");
  await mockMouse.click(x, thought);
  await renderOnce();
  expect(captureCharFrame()).toContain("A tour, then one real edit.");

  const row = rowOf("add dark mode");
  await mockMouse.click(
    captureCharFrame().split("\n")[row]!.indexOf("add dark mode"),
    row,
  );
  await renderOnce();
  expect(captureCharFrame()).toContain("Approval needed");
  renderer.destroy();
});

test("approval options take a click; a new thread shows its folder, agent and what to do", async () => {
  const { mockInput, mockMouse, renderOnce, captureCharFrame, renderer } =
    await testRender(<App agents={[createFakeAgent({ tickMs: 1 })]} />, {
      width: 120,
      height: 40,
      useMouse: true,
      autoFocus: false,
    });
  await renderOnce();
  await mockInput.typeText("edit the settings page");
  mockInput.pressEnter();
  await Bun.sleep(150);
  await renderOnce();
  expect(captureCharFrame()).toContain("Approval needed");
  // "No" is also part of other words, so find the approval row whose only text is "No".
  const lines = captureCharFrame().split("\n");
  const row = lines.findIndex((line) => /[│┃] {1,3}No +[│┃]/.test(line));
  await mockMouse.click(lines[row]!.lastIndexOf("No"), row);
  await Bun.sleep(150);
  await renderOnce();
  expect(captureCharFrame()).toContain("rejected");
  expect(captureCharFrame()).not.toContain("Approval needed");

  mockInput.pressKey("n", { ctrl: true });
  await renderOnce();
  mockInput.pressEnter(); // the path field holds ~/; open it
  await acceptSteps({ mockInput, renderOnce, captureCharFrame });
  expect(captureCharFrame()).toContain("command palette");
  expect(captureCharFrame()).toMatch(/agent +fake/);
  renderer.destroy();
});

test("composer: Ctrl+J adds a line and the box grows; Enter sends both lines; a draft survives a thread switch", async () => {
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, { width: 120, height: 32 });
  await renderOnce();
  const promptRows = () =>
    captureCharFrame()
      .split("\n")
      .findIndex((l) => l.includes("Prompt"));
  const before = promptRows();
  await mockInput.typeText("first");
  mockInput.pressKey("j", { ctrl: true });
  await mockInput.typeText("second");
  await renderOnce();
  expect(promptRows()).toBe(before - 1); // one more line, so the box starts one row higher
  mockInput.pressEnter();
  await Bun.sleep(100);
  await renderOnce();
  expect(captureCharFrame()).toContain("┃ first");
  expect(captureCharFrame()).toContain("second");

  await Bun.sleep(1200); // let the fake reply end
  await mockInput.typeText("unsent");
  mockInput.pressTab(); // prompt → threads
  await renderOnce();
  mockInput.pressArrow("down");
  await renderOnce();
  mockInput.pressArrow("up");
  await renderOnce();
  mockInput.pressTab(); // threads → transcript
  mockInput.pressTab({ shift: true });
  mockInput.pressTab({ shift: true }); // back to the prompt
  await renderOnce();
  expect(captureCharFrame()).toContain("unsent");
  renderer.destroy();
});

test("the status bar shows the thread's permission mode; Ctrl+P and a click cycle it, per thread", async () => {
  const { mockInput, mockMouse, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, {
      width: 120,
      height: 32,
      useMouse: true,
      autoFocus: false,
    });
  await renderOnce();
  const last = () => captureCharFrame().trimEnd().split("\n").at(-1)!;
  expect(last()).toContain("◈ Supervised · ◐ 1 running");

  mockInput.pressKey("p", { ctrl: true }); // the composer has focus: the key must still reach the app
  await renderOnce();
  expect(last()).toContain("◈ Auto-accept edits");
  expect(captureCharFrame()).toContain("Ask the agent…"); // the prompt is still empty: no "p" typed

  const lines = captureCharFrame().trimEnd().split("\n");
  await mockMouse.click(lines.at(-1)!.indexOf("◈"), lines.length - 1);
  await renderOnce();
  expect(last()).toContain("◈ Auto ·");

  mockInput.pressTab(); // prompt → threads
  await renderOnce();
  mockInput.pressArrow("down"); // another thread keeps its own mode
  await renderOnce();
  expect(last()).toContain("◈ Supervised");
  renderer.destroy();
});

test("SPEC-v2 step 3: Ctrl+L lists the agent's models; the pick shows in the status bar and goes with the next prompt", async () => {
  const mock = createFakeAgent({ tickMs: 1 });
  const sent: { model?: string; effort?: string }[] = [];
  const agents = [
    {
      ...mock,
      efforts: [
        { id: "low", name: "Low" },
        { id: "high", name: "High" },
      ],
      prompt: (
        r: Parameters<typeof mock.prompt>[0],
        e: Parameters<typeof mock.prompt>[1],
      ) => (sent.push({ model: r.model, effort: r.effort }), mock.prompt(r, e)),
    },
  ];
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App agents={agents} />, { width: 120, height: 32 });
  await renderOnce();
  const last = () => captureCharFrame().trimEnd().split("\n").at(-1)!;
  expect(last()).toContain("default model · ◈ Supervised");

  mockInput.pressKey("l", { ctrl: true });
  await renderOnce();
  expect(captureCharFrame()).toContain("↑↓ choose · Enter select · Esc back");
  expect(captureCharFrame()).toContain("Fake Deep");
  mockInput.pressArrow("down");
  await renderOnce();
  mockInput.pressArrow("down");
  await renderOnce();
  mockInput.pressEnter();
  await renderOnce();
  expect(captureCharFrame()).toContain("Effort for");
  expect(captureCharFrame()).toContain("High");
  mockInput.pressArrow("down");
  await renderOnce();
  mockInput.pressEnter();
  await renderOnce();
  expect(last()).toContain("Fake Deep · High · ◈ Supervised");

  await mockInput.typeText("hello");
  mockInput.pressEnter();
  await Bun.sleep(100);
  expect(sent).toEqual([{ model: "fake-deep", effort: "high" }]);
  renderer.destroy();
});

test("an image in a tool's result shows under its row", async () => {
  const s = sampleState();
  const png = Uint8Array.from(
    await Bun.file("test/fixtures/sample.png").bytes(),
  );
  const call = {
    id: "r9",
    title: "/tmp/taste-preview.png",
    kind: "read" as const,
    status: "done" as const,
    images: [{ name: "image.png", source: png }],
  };
  const t1 = {
    ...s.threads[0]!,
    messages: [...s.threads[0]!.messages, { role: "tool" as const, call }],
  };
  const { renderOnce, captureCharFrame, renderer } = await testRender(
    <RealApp initialState={{ ...s, threads: [t1, ...s.threads.slice(1)] }} />,
    { width: 120, height: 40 },
  );
  await renderOnce();
  const lines = captureCharFrame().split("\n");
  const row = lines.findIndex((l) => l.includes("/tmp/taste-preview.png"));
  expect(row).toBeGreaterThan(-1);
  expect(lines[row + 1]).toContain("▣ image   image.png");
  renderer.destroy();
});

test("a pasted image file path becomes an attachment, not text; it goes with the prompt and shows in it", async () => {
  const mock = createFakeAgent({ tickMs: 1 });
  const sent: { text: string; images?: unknown[] }[] = [];
  const agents = [
    {
      ...mock,
      prompt: (
        r: Parameters<typeof mock.prompt>[0],
        e: Parameters<typeof mock.prompt>[1],
      ) => (sent.push({ text: r.text, images: r.images }), mock.prompt(r, e)),
    },
  ];
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App agents={agents} />, { width: 120, height: 40 });
  await renderOnce();
  await mockInput.pasteBracketedText(
    `${process.cwd()}/test/fixtures/sample.png`,
  );
  (await Bun.sleep(50), await renderOnce());
  let frame = captureCharFrame();
  expect(frame).toContain("[Image #1]");
  expect(frame).not.toContain("fixtures/sample.png"); // not inserted as text
  const lines = frame.split("\n");
  const at = lines.findIndex((l) => l.includes("[Image #1]"));
  expect(lines[at - 1]).toContain("Prompt"); // inside the prompt box: its title row is just above
  expect(lines[at]!.slice(28).trimStart()[0]).toMatch(/[┃│]/); // and its border is on the left
  await mockInput.typeText(" what is this");
  mockInput.pressEnter();
  await eventually(() => sent.length > 0);
  await renderOnce();
  expect(sent[0]!.text).toBe("[Image #1] what is this");
  expect(sent[0]!.images).toHaveLength(1);
  frame = captureCharFrame();
  expect(frame).toMatch(/\[Image #1\] what is this +\d+:\d+/); // in your prompt in the transcript
  renderer.destroy();
});

test("one Backspace removes an image's block; pasted text stays text", async () => {
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, { width: 120, height: 40 });
  await renderOnce();
  await mockInput.pasteBracketedText(
    `${process.cwd()}/test/fixtures/sample.png`,
  );
  (await Bun.sleep(50), await renderOnce());
  expect(captureCharFrame()).toContain("[Image #1]");
  mockInput.pressBackspace();
  await renderOnce();
  expect(captureCharFrame()).not.toContain("[Image");
  await mockInput.pasteBracketedText("just words");
  await renderOnce();
  expect(captureCharFrame()).toContain("just words");
  renderer.destroy();
});

test("a click on an image, or o on its block, opens it full size; Esc closes", async () => {
  const s = sampleState();
  const png = Uint8Array.from(
    await Bun.file("test/fixtures/sample.png").bytes(),
  );
  const t1 = {
    ...s.threads[0]!,
    messages: [
      ...s.threads[0]!.messages,
      {
        role: "image" as const,
        image: { name: "shot.png", source: png, width: 64, height: 48 },
      },
    ],
  };
  const { mockInput, mockMouse, renderOnce, captureCharFrame, renderer } =
    await testRender(
      <RealApp initialState={{ ...s, threads: [t1, ...s.threads.slice(1)] }} />,
      { width: 120, height: 40 },
    );
  await renderOnce();
  (mockInput.pressTab(), mockInput.pressTab()); // prompt → threads → transcript
  await renderOnce();
  mockInput.pressKey("["); // the last stop: the image
  await renderOnce();
  mockInput.pressKey("o");
  await renderOnce();
  expect(captureCharFrame()).toContain("Esc close"); // the full-size screen (the caption also says 64×48)
  expect(captureCharFrame()).toContain("shot.png · 64×48");
  mockInput.pressEscape();
  (await Bun.sleep(50), await renderOnce());
  expect(captureCharFrame()).not.toContain("Esc close");
  const y = captureCharFrame()
    .split("\n")
    .findIndex((l) => l.includes("▣ image   shot.png"));
  await mockMouse.click(50, y);
  await renderOnce();
  expect(captureCharFrame()).toContain("Esc close");
  renderer.destroy();
});

test("in a run of calls (folded), a call's image still shows", async () => {
  const s = sampleState();
  const png = Uint8Array.from(
    await Bun.file("test/fixtures/sample.png").bytes(),
  );
  const tool = (
    id: string,
    images?: { name: string; source: Uint8Array }[],
  ) => ({
    role: "tool" as const,
    call: {
      id,
      title: `/tmp/${id}`,
      kind: "read" as const,
      status: "done" as const,
      images,
    },
  });
  const t1 = {
    ...s.threads[0]!,
    messages: [
      ...s.threads[0]!.messages,
      tool("a.png", [{ name: "image.png", source: png }]),
      tool("b.ts"),
      tool("c.ts"),
    ],
  };
  const { renderOnce, captureCharFrame, renderer } = await testRender(
    <RealApp initialState={{ ...s, threads: [t1, ...s.threads.slice(1)] }} />,
    { width: 120, height: 40 },
  );
  await renderOnce();
  const frame = captureCharFrame();
  expect(frame).toContain("Explored 3 files");
  expect(frame).toContain("▣ image   image.png");
  renderer.destroy();
});

test("a bare /model opens the model picker and is not sent; /model with an argument is sent", async () => {
  const mock = createFakeAgent({ tickMs: 1 });
  const sent: string[] = [];
  const agents = [
    {
      ...mock,
      prompt: (
        r: Parameters<typeof mock.prompt>[0],
        e: Parameters<typeof mock.prompt>[1],
      ) => (sent.push(r.text), mock.prompt(r, e)),
    },
  ];
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App agents={agents} />, { width: 120, height: 32 });
  await renderOnce();
  await mockInput.typeText("/model ");
  mockInput.pressEnter();
  await renderOnce();
  expect(captureCharFrame()).toContain("Fake Deep"); // the picker
  mockInput.pressEscape();
  await Bun.sleep(50);
  await renderOnce();
  await mockInput.typeText("/model opus");
  mockInput.pressEnter();
  await Bun.sleep(100);
  expect(sent).toEqual(["/model opus"]);
  renderer.destroy();
});

test("a bare /clear starts a fresh thread on the same folder and agent and is not sent; the old thread stays", async () => {
  const mock = createFakeAgent({ tickMs: 1 });
  const sent: string[] = [];
  const agents = [
    {
      ...mock,
      prompt: (
        r: Parameters<typeof mock.prompt>[0],
        e: Parameters<typeof mock.prompt>[1],
      ) => (sent.push(r.text), mock.prompt(r, e)),
    },
  ];
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App agents={agents} />, { width: 120, height: 40 });
  await renderOnce();
  const before = captureCharFrame();
  expect(before).toContain(`design demo · fake · ${basename(process.cwd())}`);
  await mockInput.typeText("/cle");
  await renderOnce();
  expect(captureCharFrame()).toContain(
    "Start a fresh thread on this folder and agent (habi)",
  ); // listed, though the agent does not list it
  mockInput.pressEnter(); // picks "/clear "
  await renderOnce();
  mockInput.pressEnter(); // runs it
  (await Bun.sleep(50), await renderOnce());
  const after = captureCharFrame();
  expect(sent).toEqual([]);
  expect(after).toContain(`New thread · fake · ${basename(process.cwd())}`); // the fresh thread is open
  expect(after).toContain("design demo"); // the old one is still in the list
  renderer.destroy();
});

test("SPEC-v2 step 3: Ctrl+L before the agent lists models preserves the default selection; Esc goes back", async () => {
  const agents = [{ ...createFakeAgent({ tickMs: 1 }), models: [] }];
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App agents={agents} />, { width: 120, height: 32 });
  await renderOnce();
  mockInput.pressKey("l", { ctrl: true });
  await renderOnce();
  expect(captureCharFrame()).toContain("default model  (now)");
  mockInput.pressEscape();
  await Bun.sleep(50);
  await renderOnce();
  expect(captureCharFrame()).toContain("default model");
  renderer.destroy();
});

test("live mock: an edit prompt asks for approval; Yes finishes the turn", async () => {
  const agents = [createFakeAgent({ tickMs: 1 })];
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App agents={agents} />, { width: 120, height: 40 });
  await renderOnce();
  const sent: string[] = [];
  renderer.triggerNotification = (message: string) => (
    sent.push(message),
    true
  );
  await mockInput.typeText("edit the settings page");
  mockInput.pressEnter();
  await shows({ mockInput, renderOnce, captureCharFrame }, "Approval needed");

  mockInput.pressEnter(); // "Yes" (allow once)
  const frame = await shows(
    { mockInput, renderOnce, captureCharFrame },
    "The toggle is in.",
  );
  expect(frame).not.toContain("Approval needed");
  expect(frame).toContain("✓ fake");
  expect(sent).toEqual([]); // the open thread never notifies
  renderer.destroy();
});

test("live mock: a fail prompt shows the error line", async () => {
  const agents = [createFakeAgent({ tickMs: 1 })];
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App agents={agents} />, { width: 120, height: 32 });
  await renderOnce();
  await mockInput.typeText("fail please");
  mockInput.pressEnter();
  await shows(
    { mockInput, renderOnce, captureCharFrame },
    "Error: The fake agent failed on purpose.",
  );
  renderer.destroy();
});

test("Esc in the prompt cancels a running turn; Esc in another pane goes back to the prompt", async () => {
  const agents = [createFakeAgent({ tickMs: 50 })];
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App agents={agents} />, { width: 120, height: 32 });
  await renderOnce();
  await mockInput.typeText("hello");
  mockInput.pressEnter();
  await Bun.sleep(120);
  await renderOnce();
  expect(captureCharFrame()).toContain("Esc cancel");
  mockInput.pressEscape();
  await Bun.sleep(50);
  await renderOnce();
  expect(captureCharFrame()).toContain("cancelled after");

  mockInput.pressTab(); // prompt → threads
  await renderOnce();
  mockInput.pressEscape();
  await Bun.sleep(50); // a lone Esc is held briefly in case a key sequence follows
  await renderOnce();
  expect(captureCharFrame()).toContain("▸ Prompt");
  renderer.destroy();
});

test("Ctrl+O turns plan mode on: an edit prompt gives a plan and no approval", async () => {
  const agents = [createFakeAgent({ tickMs: 1 })];
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App agents={agents} />, { width: 120, height: 40 });
  await renderOnce();
  expect(captureCharFrame()).not.toContain("· plan");
  mockInput.pressKey("o", { ctrl: true });
  await renderOnce();
  expect(captureCharFrame()).toContain("· plan");
  await mockInput.typeText("edit the settings");
  mockInput.pressEnter();
  const frame = await shows(
    { mockInput, renderOnce, captureCharFrame },
    "Add a theme setting",
  );
  expect(frame).not.toContain("Approval needed");
  renderer.destroy();
});

test("F2 opens settings; Space changes a switch and saves the file; F2 closes", async () => {
  const path = join(
    mkdtempSync(join(tmpdir(), "habi-settings-")),
    "settings.json",
  );
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App settingsPath={path} />, { width: 120, height: 32 });
  await renderOnce();
  mockInput.pressKey("F2");
  await renderOnce();
  let frame = captureCharFrame();
  expect(frame).toContain("Settings / General");
  expect(frame).toContain("Approval alerts");
  expect(frame).toContain("●━━ on");
  expect(await Bun.file(path).exists()).toBe(false); // opening never writes

  mockInput.pressTab(); // sections → options
  await renderOnce(); // each key sees the state the key before it made
  mockInput.pressKey(" ");
  await Bun.sleep(50);
  await renderOnce();
  expect(captureCharFrame()).toContain("━━○ off");
  expect(await Bun.file(path).json()).toMatchObject({
    notifyApprovals: false,
    notifyTurnEnd: true,
  });

  mockInput.pressKey("F2");
  await renderOnce();
  frame = captureCharFrame();
  expect(frame).not.toContain("Settings / General");
  expect(frame).toContain("Threads");
  renderer.destroy();
});

test("settings: the default permission mode applies to a new thread; Esc closes settings", async () => {
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, { width: 120, height: 32 });
  await renderOnce();
  mockInput.pressKey("F2");
  await renderOnce();
  mockInput.pressArrow("down"); // General → Providers
  await renderOnce();
  mockInput.pressArrow("down"); // Providers → Threads
  await renderOnce();
  expect(captureCharFrame()).toContain("Settings / Threads");
  mockInput.pressEnter(); // into the options; the first is Permission mode
  await renderOnce();
  mockInput.pressArrow("right");
  await renderOnce();
  expect(captureCharFrame()).toContain("‹ Auto-accept edits ›");

  mockInput.pressEscape();
  await Bun.sleep(50); // a lone Esc is held briefly in case a key sequence follows
  await renderOnce();
  expect(captureCharFrame()).toContain("◈ Supervised"); // the open sample thread keeps its own mode
  mockInput.pressKey("n", { ctrl: true });
  await renderOnce();
  mockInput.pressTab(); // path field → projects list
  await renderOnce();
  mockInput.pressEnter();
  await acceptSteps({ mockInput, renderOnce, captureCharFrame });
  expect(captureCharFrame()).toContain("◈ Auto-accept edits");
  renderer.destroy();
});

test("settings: / searches all sections; R twice restores the defaults", async () => {
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, { width: 120, height: 32 });
  await renderOnce();
  mockInput.pressKey("F2");
  await renderOnce();
  mockInput.pressKey("/");
  await renderOnce();
  await mockInput.typeText("plan");
  await renderOnce();
  let frame = captureCharFrame();
  expect(frame).toContain('Settings / Search "plan"');
  expect(frame).toContain("Plan mode");
  expect(frame).not.toContain("Approval alerts");

  mockInput.pressEnter(); // search → options; the only match is Plan mode
  await renderOnce();
  mockInput.pressKey(" ");
  await renderOnce();
  expect(captureCharFrame()).toContain("●━━ on");

  mockInput.pressKey("R");
  await renderOnce();
  expect(captureCharFrame()).toContain("Press R again to restore defaults");
  mockInput.pressKey("R");
  await renderOnce();
  frame = captureCharFrame();
  expect(frame).toContain("━━○ off");
  expect(frame).toContain("R restore defaults");
  renderer.destroy();
});

test("a background thread that needs approval sends a notification; the open thread does not", async () => {
  const agents = [createFakeAgent({ tickMs: 30 })];
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App agents={agents} />, { width: 120, height: 32 });
  const sent: string[] = [];
  renderer.triggerNotification = (message: string) => (
    sent.push(message),
    true
  );
  // A terminal with desktop notifications, whatever terminal runs the tests (CI has none: it would ring the bell).
  renderer.emit(
    "capabilities",
    setRendererCapabilities(renderer, { notifications: true }),
  );
  await renderOnce();
  await mockInput.typeText("edit");
  mockInput.pressEnter();
  await Bun.sleep(40);
  mockInput.pressTab(); // prompt → threads
  await renderOnce();
  mockInput.pressArrow("down"); // another thread becomes active
  await renderOnce();
  expect(captureCharFrame()).toContain("add dark mode · fake");
  await Bun.sleep(600);
  expect(sent).toEqual(["design demo needs approval"]);
  renderer.destroy();
});

test("settings: fast changes are saved in order, so the file has the last value", async () => {
  const path = join(
    mkdtempSync(join(tmpdir(), "habi-settings-")),
    "settings.json",
  );
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App settingsPath={path} />, { width: 120, height: 32 });
  await renderOnce();
  mockInput.pressKey("F2");
  await renderOnce();
  mockInput.pressTab();
  for (let i = 0; i < 5; i++) {
    await renderOnce();
    mockInput.pressKey(" "); // Approval alerts: off, on, off, on, off
  }
  await renderOnce();
  await Bun.sleep(100);
  expect(captureCharFrame()).toContain("━━○ off");
  expect(await Bun.file(path).json()).toMatchObject({ notifyApprovals: false });
  renderer.destroy();
});

test("settings: Providers previews the agents; its rows do not change or save anything", async () => {
  const path = join(
    mkdtempSync(join(tmpdir(), "habi-settings-")),
    "settings.json",
  );
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App settingsPath={path} />, { width: 120, height: 40 });
  await renderOnce();
  mockInput.pressKey("F2");
  await renderOnce();
  mockInput.pressArrow("down"); // General → Providers
  await renderOnce();
  const frame = captureCharFrame();
  expect(frame).toContain("Settings / Providers");
  for (const text of [
    "Claude Code",
    "Codex",
    "Antigravity",
    "Pi",
    "Gemini CLI",
    "OpenCode",
    "Enter: sign in",
    "In a thread, use /model to switch agents.",
    "Default agent",
    "‹ Claude Code ›",
  ])
    expect(frame).toContain(text);

  mockInput.pressEnter(); // into the rows
  await renderOnce();
  mockInput.pressKey(" ");
  await renderOnce();
  mockInput.pressArrow("right");
  await Bun.sleep(50);
  await renderOnce();
  const after = captureCharFrame();
  expect(after).toContain("Enter: sign in");
  expect(after).toContain("‹ Claude Code ›");
  expect(await Bun.file(path).exists()).toBe(false); // nothing was saved
  renderer.destroy();
});

test("groups: the sidebar shows groups; Enter folds one; a adds, m moves, r renames, x deletes", async () => {
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, { width: 120, height: 40 });
  const step = async (press: () => void) => (press(), await renderOnce());
  await renderOnce();
  await step(() => mockInput.pressTab()); // prompt → threads
  let frame = captureCharFrame();
  for (const text of ["▾ ui  2", "▾ auth  1", "bump deps", "◆ add dark mode"])
    expect(frame).toContain(text);

  await step(() => mockInput.pressArrow("up")); // design demo → the ui header
  await step(() => mockInput.pressEnter()); // fold it
  frame = captureCharFrame();
  expect(frame).toContain("▸ ui  2  ◆1"); // a folded group still shows its waiting thread
  expect(frame).not.toContain("◆ add dark mode");
  await step(() => mockInput.pressEnter()); // open it again

  await step(() => mockInput.pressKey("a"));
  expect(captureCharFrame()).toContain("New group");
  await mockInput.typeText("docs");
  await step(() => mockInput.pressEnter());
  expect(captureCharFrame()).toContain("▾ docs  0");

  await step(() => mockInput.pressKey("HOME")); // the ui header
  await step(() => mockInput.pressArrow("down")); // design demo
  await step(() => mockInput.pressKey("m"));
  expect(captureCharFrame()).toContain('Move "design demo" to');
  await step(() => mockInput.pressArrow("down")); // ui (now) → auth
  await step(() => mockInput.pressArrow("down")); // → docs
  await step(() => mockInput.pressEnter());
  frame = captureCharFrame();
  expect(frame).toContain("▾ ui  1");
  expect(frame).toContain("▾ docs  1");

  await step(() => mockInput.pressArrow("left")); // from design demo to its group header, docs
  await step(() => mockInput.pressKey("r"));
  expect(captureCharFrame()).toContain("Rename group");
  for (let i = 0; i < 4; i++) await step(() => mockInput.pressBackspace());
  await mockInput.typeText("notes");
  await step(() => mockInput.pressEnter());
  expect(captureCharFrame()).toContain("▾ notes  1");

  await step(() => mockInput.pressKey("x"));
  frame = captureCharFrame();
  expect(frame).not.toContain("▾ notes"); // the status bar's undo notice still names it
  expect(frame).not.toContain("Ungrouped"); // design demo is kept, now ungrouped
  expect(frame).toContain("design demo");
  renderer.destroy();
});

test("threads: r renames the thread under the cursor; x asks first, Esc keeps it, y deletes it", async () => {
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, { width: 120, height: 40 });
  const step = async (press: () => void) => (press(), await renderOnce());
  await renderOnce();
  await step(() => mockInput.pressTab()); // prompt → threads, on design demo

  await step(() => mockInput.pressKey("r"));
  expect(captureCharFrame()).toContain("Rename thread");
  for (let i = 0; i < "design demo".length; i++)
    await step(() => mockInput.pressBackspace());
  await step(() => mockInput.pressEnter()); // blank: ignored, the screen stays
  expect(captureCharFrame()).toContain("Rename thread");
  await mockInput.typeText("intro");
  await step(() => mockInput.pressEnter());
  expect(captureCharFrame()).toContain("○ intro");
  expect(captureCharFrame()).not.toContain("design demo");

  await step(() => mockInput.pressKey("x"));
  expect(captureCharFrame()).toContain('Delete "intro"');
  expect(captureCharFrame()).toContain("Delete this thread and its messages?");
  mockInput.pressEscape();
  await Bun.sleep(50); // a lone Esc is held briefly in case a key sequence follows
  await renderOnce();
  expect(captureCharFrame()).toContain("▾ ui  2");

  await step(() => mockInput.pressKey("x"));
  await step(() => mockInput.pressKey("y"));
  const frame = captureCharFrame();
  expect(frame).toContain("▾ ui  1");
  expect(frame).not.toContain("intro");
  expect(frame).toContain("add dark mode · fake"); // the next thread is now open
  renderer.destroy();
});

test("SPEC-v2 step 4: deleting a parent stops its running child's turn, and the child is gone", async () => {
  const agent = createFakeAgent({ tickMs: 1 });
  const stopped: string[] = [];
  const cancel = agent.cancel.bind(agent);
  agent.cancel = (threadId) => (
    stopped.push(`cancel ${threadId}`),
    cancel(threadId)
  );
  agent.forget = (threadId) => void stopped.push(`forget ${threadId}`);
  const s = sampleState();
  const child = {
    ...s.threads[3]!,
    id: "c1",
    title: "child task",
    parentId: "t1",
    status: "running" as const,
    task: {
      title: "Check",
      mode: "review" as const,
      status: "running" as const,
    },
  };
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(
      <RealApp
        agents={[agent]}
        initialState={{ ...s, threads: [...s.threads, child] }}
      />,
      { width: 120, height: 40 },
    );
  await renderOnce();
  expect(captureCharFrame()).not.toContain("child task"); // a subagent's thread has no row (PLAN-inline-subagents phase 2)
  mockInput.pressTab(); // prompt → threads, on design demo (t1)
  await renderOnce();
  mockInput.pressKey("x");
  await renderOnce();
  expect(captureCharFrame()).toContain("1 child thread"); // SPEC-v2 step 8
  expect(captureCharFrame()).toContain("Running children are stopped.");
  mockInput.pressKey("y");
  await renderOnce();
  expect(stopped).toEqual(["forget t1", "cancel c1", "forget c1"]);
  renderer.destroy();
});

test("SPEC-v2 step 5: a thread's prompt asks for habi's tools; a child thread's does not (depth 1)", async () => {
  for (const [parentId, tools] of [
    [undefined, true],
    ["t4", false],
  ] as const) {
    const mock = createFakeAgent({ tickMs: 1 });
    const sent: (boolean | undefined)[] = [];
    const agents = [
      {
        ...mock,
        prompt: (
          r: Parameters<typeof mock.prompt>[0],
          e: Parameters<typeof mock.prompt>[1],
        ) => (sent.push(r.tools), mock.prompt(r, e)),
      },
    ];
    const s = sampleState();
    const initial = {
      ...s,
      threads: s.threads.map((t) => (t.id === "t1" ? { ...t, parentId } : t)),
    };
    const { mockInput, renderOnce, renderer } = await testRender(
      <RealApp agents={agents} initialState={initial} />,
      { width: 120, height: 32 },
    );
    await renderOnce();
    await mockInput.typeText("hello");
    mockInput.pressEnter();
    await eventually(() => sent.length > 0);
    expect(sent).toEqual([tools]);
    renderer.destroy();
  }
});

test("threads: deleting a thread that waits for approval cancels its turn first", async () => {
  const agent = createFakeAgent({ tickMs: 1 });
  const cancelled: string[] = [];
  const cancel = agent.cancel.bind(agent);
  agent.cancel = (threadId) => (cancelled.push(threadId), cancel(threadId));
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App agents={[agent]} />, { width: 120, height: 40 });
  try {
    await renderOnce();
    await mockInput.typeText("edit the settings page");
    mockInput.pressEnter();
    await shows({ mockInput, renderOnce, captureCharFrame }, "Approval needed");

    mockInput.pressTab(); // prompt → threads
    await renderOnce();
    mockInput.pressKey("x");
    await renderOnce();
    mockInput.pressKey("y");
    await Bun.sleep(50); // later events for the deleted thread change nothing
    await renderOnce();
    expect(cancelled).toHaveLength(1);
    expect(captureCharFrame()).not.toContain("edit the settings page");
    expect(captureCharFrame()).toContain("▾ ui  1");
  } finally {
    renderer.destroy();
  }
});

test("threads: deleting the only thread shows the no-threads view", async () => {
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<RealApp agents={[createFakeAgent()]} />, {
      width: 100,
      height: 24,
    });
  await renderOnce();
  mockInput.pressKey("n", { ctrl: true });
  await renderOnce();
  mockInput.pressTab(); // path → projects
  await renderOnce();
  mockInput.pressEnter();
  await acceptSteps({ mockInput, renderOnce, captureCharFrame });
  mockInput.pressTab(); // prompt → threads
  await renderOnce();
  mockInput.pressKey("x");
  await renderOnce();
  mockInput.pressKey("y");
  await renderOnce();
  expect(captureCharFrame()).not.toContain("New thread · fake");
  expect(captureCharFrame()).toContain("Ctrl+N");
  renderer.destroy();
});

test("threads: / filters the sidebar by title; Enter goes to the first match; Esc clears", async () => {
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, { width: 120, height: 32 });
  const step = async (press: () => void) => (press(), await renderOnce());
  const sidebar = () =>
    captureCharFrame()
      .split("\n")
      .map((l) => l.slice(0, 30))
      .join("\n"); // the transcript title repeats a thread's name
  await renderOnce();
  await step(() => mockInput.pressTab()); // prompt → threads
  await step(() => mockInput.pressKey("/"));
  await mockInput.typeText("DARK");
  await renderOnce();
  let frame = sidebar();
  expect(frame).toContain("/ DARK");
  expect(frame).toContain("▾ ui  1");
  expect(frame).toContain("◆ add dark mode");
  for (const gone of [
    "design demo",
    "fix login bug",
    "bump deps",
    "auth",
    "Ungrouped",
  ])
    expect(frame).not.toContain(gone);

  await step(() => mockInput.pressEnter()); // to the first match, which opens
  await step(() => mockInput.pressTab({ shift: true })); // back to the prompt: the match's approval bar
  expect(captureCharFrame()).toContain("◆ Approval needed");

  await step(() => mockInput.pressTab()); // threads again; the filter stays
  await step(() => mockInput.pressKey("/"));
  for (let i = 0; i < 4; i++) await step(() => mockInput.pressBackspace());
  await mockInput.typeText("zzz");
  await renderOnce();
  expect(captureCharFrame()).toContain("No threads match");

  mockInput.pressEscape();
  await Bun.sleep(50); // a lone Esc is held briefly in case a key sequence follows
  await renderOnce();
  frame = sidebar();
  expect(frame).toContain("+ New thread");
  expect(frame).toContain("▸ Threads"); // the first Esc only clears the filter
  for (const back of ["design demo", "fix login bug", "bump deps"])
    expect(frame).toContain(back);
  renderer.destroy();
});

test("threads: under 90 columns / filters too", async () => {
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, { width: 80, height: 24 });
  await renderOnce();
  mockInput.pressKey("b", { ctrl: true });
  await renderOnce();
  mockInput.pressKey("/");
  await renderOnce();
  await mockInput.typeText("bump");
  await renderOnce();
  const frame = captureCharFrame(); // under 90 columns the sidebar is the whole screen
  expect(frame).toContain("bump deps");
  expect(frame).not.toContain("design demo");
  renderer.destroy();
});

test("groups: a click on a header folds it; an empty group name is not saved", async () => {
  const { mockInput, mockMouse, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, {
      width: 120,
      height: 40,
      useMouse: true,
      autoFocus: false,
    });
  await renderOnce();
  const at = (text: string) => {
    const lines = captureCharFrame().split("\n");
    const row = lines.findIndex((line) => line.includes(text));
    return [lines[row]!.indexOf(text), row] as const;
  };
  await mockMouse.click(...at("auth  1"));
  await renderOnce();
  expect(captureCharFrame()).toContain("▸ auth  1  ◐1"); // fix login bug runs inside it
  expect(captureCharFrame()).not.toContain("fix login bug");

  mockInput.pressTab(); // the click focused the sidebar; Tab → transcript, Shift+Tab goes back
  await renderOnce();
  mockInput.pressTab({ shift: true });
  await renderOnce();
  mockInput.pressKey("a");
  await renderOnce();
  mockInput.pressEnter(); // empty name
  await renderOnce();
  expect(captureCharFrame()).toContain("New group"); // still on the screen
  mockInput.pressEscape();
  await Bun.sleep(50);
  await renderOnce();
  expect(captureCharFrame()).not.toContain("Ungrouped");
  expect(captureCharFrame()).toContain("bump deps");
  expect(captureCharFrame()).not.toContain("Group name, then Enter");
  renderer.destroy();
});

test("one theme_mode listener for the whole app (no MaxListenersExceeded warning over the screen)", async () => {
  const { renderOnce, renderer } = await testRender(<App />, {
    width: 120,
    height: 40,
  });
  await renderOnce();
  expect(renderer.listenerCount("theme_mode")).toBe(1);
  renderer.destroy();
});

test("Ctrl+C during a running turn stops every agent before the screen closes", async () => {
  const agent = createFakeAgent({ tickMs: 50 });
  let stop = () => {};
  const disposed = new Promise<void>((resolve) => (stop = resolve));
  let disposeCalls = 0;
  const dispose = agent.dispose.bind(agent);
  agent.dispose = async () => (disposeCalls++, await dispose(), await disposed); // like a child process that takes time to exit
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App agents={[agent]} />, {
      width: 120,
      height: 32,
      exitOnCtrlC: false, // as in src/index.tsx: the app quits, not the renderer
    });
  await renderOnce();
  await mockInput.typeText("hello");
  mockInput.pressEnter();
  await shows({ mockInput, renderOnce, captureCharFrame }, "┃ hello");
  mockInput.pressKey("c", { ctrl: true });
  await Bun.sleep(20);
  await renderOnce();
  // SPEC-phase2 step 20: a turn runs, so the first Ctrl+C only warns.
  expect(disposeCalls).toBe(0);
  expect(captureCharFrame()).toContain(
    "Press Ctrl+C again to quit · 3 agents running",
  ); // the sample has 2 more busy threads
  mockInput.pressKey("c", { ctrl: true });
  await Bun.sleep(20);
  expect(disposeCalls).toBe(1);
  expect(renderer.isDestroyed).toBe(false); // still waiting for the agent
  stop();
  await eventually(() => renderer.isDestroyed);
  expect(renderer.isDestroyed).toBe(true);
});

test("new thread: an agent turned off (SPEC-providers step 6) is not offered", async () => {
  const agents = [
    createFakeAgent({ id: "claude", label: "Claude Code", tickMs: 1 }),
    createFakeAgent({ id: "codex", label: "Codex", tickMs: 1 }),
    createFakeAgent({ tickMs: 1 }),
  ];
  const settings = {
    ...defaultSettings,
    providers: [{ id: "codex", enabled: false }],
  };
  const ui = await testRender(<App agents={agents} settings={settings} />, {
    width: 120,
    height: 40,
  });
  const frame = await agentStep(ui);
  expect(frame).toMatch(/Claude Code +Default/);
  expect(frame).toContain("Fake");
  expect(frame).toMatch(/Codex +Off in Settings/);
  ui.renderer.destroy();
});

test("new thread: the default agent is highlighted; ↓ then Enter picks another", async () => {
  const agents = [
    createFakeAgent({ id: "claude", label: "Claude Code", tickMs: 1 }),
    createFakeAgent({ tickMs: 1 }),
  ];
  const ui = await testRender(<App agents={agents} />, {
    width: 120,
    height: 40,
  });
  for (const name of ["Claude Code", "fake"]) {
    expect(await agentStep(ui)).toMatch(/Claude Code +Default/);
    if (name === "fake") ui.mockInput.pressArrow("down");
    await ui.renderOnce();
    ui.mockInput.pressEnter();
    await startReviewed(ui);
    expect(ui.captureCharFrame()).toContain(
      `New thread · ${name} · ${basename(process.cwd())}`,
    );
  }
  ui.renderer.destroy();
});

test("new thread: with one agent the Agent step still names it", async () => {
  const ui = await testRender(<App />, { width: 120, height: 40 });
  expect(await agentStep(ui)).toMatch(/Fake +Only enabled agent/);
  ui.renderer.destroy();
});

test("a first start is empty: no sample threads, and Ctrl+N starts one", async () => {
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<RealApp />, { width: 100, height: 24 });
  await renderOnce();
  expect(captureCharFrame()).toContain("Run coding agents in your terminal");
  expect(captureCharFrame()).toMatch(/Ctrl\+N +start a thread/);
  expect(captureCharFrame()).not.toContain("fix login bug");
  mockInput.pressKey("n", { ctrl: true });
  await renderOnce();
  expect(captureCharFrame()).toContain(basename(process.cwd())); // the folder habi started in is a project
  renderer.destroy();
});

test("restart: a thread made and answered with a database comes back from it", async () => {
  const db = openDb(":memory:");
  const start = loadState(db, defaultSettings, process.cwd());
  const agents = [createFakeAgent({ tickMs: 1 })];
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<RealApp agents={agents} db={db} initialState={start} />, {
      width: 100,
      height: 24,
    });
  await renderOnce();
  mockInput.pressKey("n", { ctrl: true });
  await renderOnce();
  mockInput.pressTab(); // the projects list: the start folder
  await renderOnce();
  mockInput.pressEnter();
  await acceptSteps({ mockInput, renderOnce, captureCharFrame });
  await mockInput.typeText("hello");
  mockInput.pressEnter();
  await Bun.sleep(300);
  await renderOnce();
  renderer.destroy();

  const again = loadState(db, defaultSettings, process.cwd());
  expect(again.threads).toHaveLength(1);
  expect(again.threads[0]).toMatchObject({
    title: "hello",
    status: "idle",
    agentId: "fake",
  });
  const messages = loadMessages(db, again.threads[0]!.id);
  expect(messages[0]).toMatchObject({
    role: "user",
    text: "hello",
  });
  expect(messages.at(-1)).toMatchObject({
    role: "turn-end",
    reason: "end",
  });
  expect(again.activeThreadId).toBe(again.threads[0]!.id);
});

test("a new thread shows a welcome: project, path, agent, mode and keys; the first prompt replaces it", async () => {
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<RealApp agents={[createFakeAgent({ tickMs: 1 })]} />, {
      width: 80,
      height: 24,
    });
  await renderOnce();
  mockInput.pressKey("n", { ctrl: true });
  await renderOnce();
  mockInput.pressTab(); // from the path field to the projects list
  await renderOnce();
  mockInput.pressEnter();
  await acceptSteps({ mockInput, renderOnce, captureCharFrame });
  const frame = captureCharFrame();
  expect(frame).toContain(process.cwd().replace(homedir(), "~").slice(-20)); // the path, maybe shortened in the middle
  expect(frame).toMatch(/agent +fake/);
  expect(frame).toMatch(/mode +Supervised/);
  expect(frame).toMatch(/Ctrl\+K +command palette/);

  await mockInput.typeText("hello");
  mockInput.pressEnter();
  await shows({ mockInput, renderOnce, captureCharFrame }, "┃ hello");
  expect(captureCharFrame()).not.toContain("Ctrl+O");
  renderer.destroy();
});

test("the first-start welcome shows the folder habi started in, not the oldest project", async () => {
  const empty = sampleState();
  const projects = [
    { id: "old", name: "old", path: "/tmp/an-old-project" },
    { id: "here", name: basename(process.cwd()), path: process.cwd() },
  ];
  const state = {
    ...empty,
    projects,
    threads: [],
    activeThreadId: null,
    groups: [],
    sidebarCursor: { kind: "group", groupId: null } as const,
  };
  const { renderOnce, captureCharFrame, renderer } = await testRender(
    <RealApp initialState={state} />,
    { width: 100, height: 24 },
  );
  await renderOnce();
  expect(captureCharFrame()).toContain(basename(process.cwd()));
  expect(captureCharFrame()).not.toContain("an-old-project");
  renderer.destroy();
});

test("the mouse wheel scrolls the transcript without taking focus; it follows the bottom again at the end", async () => {
  const { mockInput, mockMouse, renderOnce, captureCharFrame, renderer } =
    await testRender(<App agents={[createFakeAgent({ tickMs: 20 })]} />, {
      width: 120,
      height: 24,
      useMouse: true,
      autoFocus: false,
    });
  await renderOnce();
  expect(captureCharFrame()).toContain("▸ Prompt");
  const transcript = captureCharFrame()
    .split("\n")
    .slice(1, 19)
    .map((l) => l.slice(30))
    .join("\n");
  for (let i = 0; i < 10; i++) await mockMouse.scroll(70, 8, "up");
  await renderOnce();
  expect(
    captureCharFrame()
      .split("\n")
      .slice(1, 19)
      .map((l) => l.slice(30))
      .join("\n"),
  ).not.toBe(transcript);
  expect(captureCharFrame()).toContain("▸ Prompt"); // the wheel does not move focus

  // Scrolled up, a streaming reply does not pull the view down.
  await mockInput.typeText("hello agent");
  mockInput.pressEnter();
  await Bun.sleep(300);
  await renderOnce();
  expect(captureCharFrame()).not.toContain("┃ hello agent");
  // Back at the bottom, the view follows the reply to its end.
  for (let i = 0; i < 60; i++) await mockMouse.scroll(70, 8, "down");
  await Bun.sleep(1500);
  await renderOnce();
  expect(captureCharFrame()).toContain("✓ fake · 0:0");
  renderer.destroy();
});

test("the mouse wheel scrolls a long thread list in the sidebar", async () => {
  const state = sampleState();
  const extra = Array.from({ length: 20 }, (_, i) => ({
    ...state.threads[3]!,
    id: `x${i}`,
    title: `extra ${i}`,
  }));
  const { mockMouse, renderOnce, captureCharFrame, renderer } =
    await testRender(
      <RealApp
        initialState={{ ...state, threads: [...state.threads, ...extra] }}
      />,
      {
        width: 120,
        height: 24,
        useMouse: true,
        autoFocus: false,
      },
    );
  await renderOnce();
  expect(captureCharFrame()).toContain("▾ ui  2");
  expect(captureCharFrame()).not.toContain("extra 19");
  for (let i = 0; i < 80; i++) await mockMouse.scroll(5, 8, "down");
  await renderOnce();
  expect(captureCharFrame()).not.toContain("▾ ui  2");
  expect(captureCharFrame()).toContain("extra 19");
  expect(captureCharFrame()).toContain("▸ Prompt");
  renderer.destroy();
});

test("the mouse wheel moves the highlight in a long folder list", async () => {
  const dir = mkdtempSync(join(tmpdir(), "habi-wheel-"));
  for (let i = 10; i < 25; i++) mkdirSync(join(dir, `f${i}`));
  const { mockInput, mockMouse, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, {
      width: 100,
      height: 24,
      useMouse: true,
      autoFocus: false,
    });
  await renderOnce();
  mockInput.pressKey("n", { ctrl: true });
  await renderOnce();
  mockInput.pressBackspace();
  mockInput.pressBackspace();
  await mockInput.typeText(`${dir}/`);
  await renderOnce();
  expect(captureCharFrame()).not.toContain("f24/");
  const row = captureCharFrame()
    .split("\n")
    .findIndex((l) => l.includes("f10/"));
  for (let i = 0; i < 15; i++) await mockMouse.scroll(10, row, "down");
  await renderOnce();
  expect(captureCharFrame()).toContain(" f24/");
  renderer.destroy();
});

test("F1 opens help with the real keys; F1 and Esc close it", async () => {
  // Tall enough that every row shows without scrolling (help scrolls with ↑↓ when it does not fit).
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, { width: 120, height: 56 });
  await renderOnce();
  expect(captureCharFrame()).toContain("/help");
  for (const close of [
    () => mockInput.pressKey("F1"),
    () => mockInput.pressEscape(),
  ]) {
    mockInput.pressKey("F1");
    await renderOnce();
    const frame = captureCharFrame();
    // The keys of SPEC-phase2 steps 17, 20, 21 and 24 too.
    for (const text of [
      "Help · keys",
      "Global",
      "Approval",
      "Ctrl+N",
      "Shift+Enter, Ctrl+J",
      "filter the threads",
      "Esc close",
      "undo a delete",
      "⌘click",
      "a project file,",
      "twice while",
    ])
      expect(frame).toContain(text);
    close();
    await Bun.sleep(50); // a lone Esc byte is held briefly in case an escape sequence follows
    await renderOnce();
    expect(captureCharFrame()).not.toContain("Help · keys");
    expect(captureCharFrame()).toContain("Prompt");
  }
  renderer.destroy();
});

// F3 (SPEC-phase1 5.1, F-37): the full diff of one tool call, each file on its own (REVIEW-acp C3).
test("F3 opens the latest edit with each of its files; ←→ switches to split; F3 and Esc close it", async () => {
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, { width: 120, height: 40 });
  await renderOnce();
  for (const close of [
    () => mockInput.pressKey("F3"),
    () => mockInput.pressEscape(),
  ]) {
    mockInput.pressKey("F3");
    await renderOnce();
    let frame = captureCharFrame();
    for (const text of [
      "Diff · rounded corners · +2 −1",
      "[Unified]",
      "src/theme.ts",
      "export const rounded = true;",
      "src/glyphs.ts",
      "Ctrl+D or Esc close",
    ])
      expect(frame).toContain(text);
    mockInput.pressKey("]");
    await renderOnce();
    expect(captureCharFrame()).toContain('export const corner = "╭";');
    mockInput.pressKey("[");
    mockInput.pressArrow("right");
    await renderOnce();
    frame = captureCharFrame();
    expect(frame).toContain("[Split]");
    expect(frame).toMatch(
      /export const rounded = false;\s*│?\s*\d*\s*\+?\s*export const rounded = true;/,
    ); // side by side
    close();
    await Bun.sleep(50); // a lone Esc byte is held briefly in case an escape sequence follows
    await renderOnce();
    expect(captureCharFrame()).not.toContain("Diff · ");
    expect(captureCharFrame()).toContain("Prompt");
  }
  renderer.destroy();
});

test("F3 with the block cursor on an edit opens that edit, not the latest", async () => {
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, { width: 120, height: 100 });
  await renderOnce();
  mockInput.pressTab();
  mockInput.pressTab(); // prompt → threads → transcript
  await renderOnce();
  // [ from no cursor goes to the last foldable block; back up until the Pane.tsx edit has the cursor.
  for (
    let i = 0;
    i < 10 &&
    !captureCharFrame()
      .split("\n")
      .some((l) => l.includes("▶") && l.includes("Pane.tsx"));
    i++
  ) {
    mockInput.pressKey("[");
    await renderOnce();
  }
  mockInput.pressKey("F3");
  await renderOnce();
  expect(captureCharFrame()).toContain(
    "Diff · src/components/Pane.tsx · +3 −2",
  );
  renderer.destroy();
});

test("an unfolded edit of two files shows each file under its name", async () => {
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, { width: 120, height: 100 });
  await renderOnce();
  mockInput.pressTab();
  mockInput.pressTab(); // prompt → threads → transcript
  await renderOnce();
  mockInput.pressKey("["); // the last foldable block: the two-file edit
  await renderOnce();
  mockInput.pressEnter();
  await renderOnce();
  const frame = captureCharFrame();
  for (const text of [
    "src/theme.ts",
    "src/glyphs.ts",
    'export const corner = "╭";',
  ])
    expect(frame).toContain(text);
  renderer.destroy();
});

test("F3 in a thread that waits for approval opens the edit the bar asks about", async () => {
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, { width: 120, height: 40 });
  await renderOnce();
  mockInput.pressTab(); // threads
  await renderOnce();
  mockInput.pressArrow("down"); // add dark mode, waiting
  await renderOnce();
  mockInput.pressTab({ shift: true }); // back to the prompt, now the approval bar
  await renderOnce();
  expect(captureCharFrame()).toContain("Ctrl+D diff");
  mockInput.pressKey("F3");
  await renderOnce();
  expect(captureCharFrame()).toContain("Diff · src/settings/page.tsx · +1 −0");
  expect(captureCharFrame()).toContain("Dark mode");
  renderer.destroy();
});

// SPEC-phase2 step 11: the / commands popup above the prompt (the mock has /compact and /review [branch]).
describe("/ commands", () => {
  const start = async (agents?: Agent[]) => {
    const ui = await testRender(<App agents={agents} />, {
      width: 120,
      height: 40,
    });
    await ui.renderOnce();
    const show = async () => (await ui.renderOnce(), ui.captureCharFrame());
    const sends = (text: string) => shows(ui, text);
    return { ...ui, show, sends };
  };

  test("/ lists the agent's commands; typing filters; Enter picks; the next Enter sends", async () => {
    const { mockInput, show, sends, renderer } = await start();
    await mockInput.typeText("/");
    let frame = await show();
    for (const text of [
      "/compact",
      "Summarise the conversation",
      "/review [branch]",
      "19 of 19",
    ])
      expect(frame).toContain(text);
    await mockInput.typeText("rev");
    frame = await show();
    expect(frame).not.toContain("/compact");
    expect(frame).toContain("1 of 19");
    mockInput.pressEnter(); // picks: the prompt holds "/review "
    frame = await show();
    expect(frame).not.toContain("Tab or Enter pick");
    expect(frame).not.toContain("┃ /review");
    await mockInput.typeText("main");
    mockInput.pressEnter(); // sends
    await sends("┃ /review main");
    renderer.destroy();
  });

  test("a second / word opens the popup again, so one prompt names several commands", async () => {
    const { mockInput, show, sends, renderer } = await start();
    await mockInput.typeText("/rev");
    await show();
    mockInput.pressEnter(); // picks "/review "
    await show();
    await mockInput.typeText("and /comp");
    expect(await show()).toContain("1 of 19");
    mockInput.pressEnter(); // picks: "/review and /compact "
    await show();
    await mockInput.typeText("now");
    mockInput.pressEnter();
    await sends("┃ /review and /compact now");
    renderer.destroy();
  });

  test("a skill shows as /skill:name, a plugin's as /plugin:p:name; typing skill finds it; a pick puts /name in the prompt", async () => {
    const mock = createFakeAgent({ tickMs: 1 });
    const agent = {
      ...mock,
      commands: [
        ...mock.commands,
        { name: "tools:lint", description: "Lint it" },
      ],
    };
    const ui = await testRender(
      <App agents={[agent]} skillNames={() => new Set(["review"])} />,
      { width: 120, height: 40 },
    );
    const show = async () => (await ui.renderOnce(), ui.captureCharFrame());
    await ui.mockInput.typeText("/");
    let frame = await show();
    expect(frame).toContain("/skill:review [branch]");
    expect(frame).toContain("/compact"); // not a skill
    expect(frame).not.toContain("/skill:compact");
    expect(frame).toContain("/plugin:tools:lint");
    await ui.mockInput.typeText("skill");
    frame = await show();
    expect(frame).toContain("1 of 20");
    ui.mockInput.pressEnter(); // picks
    await show();
    await ui.mockInput.typeText("main");
    ui.mockInput.pressEnter();
    await shows(ui, "┃ /review main");
    ui.renderer.destroy();
  });

  test("# lists the open pull requests; typing filters by number or title; Enter puts the number in", async () => {
    let asked = "";
    const pulls = async (cwd: string) => (
      (asked = cwd),
      [
        { number: 41, title: "Fix login" },
        {
          number: 7,
          title: "Add dark mode",
          url: "https://x/7",
          headRefName: "dark",
          baseRefName: "main",
        },
      ]
    );
    const ui = await testRender(<App pulls={pulls} />, {
      width: 120,
      height: 40,
    });
    const show = async () => (
      await Bun.sleep(20),
      await ui.renderOnce(),
      ui.captureCharFrame()
    );
    await ui.mockInput.typeText("see #");
    let frame = await show();
    for (const text of ["#41", "Fix login", "#7", "2 of 2"])
      expect(frame).toContain(text);
    expect(asked).not.toBe(""); // the thread's project folder
    await ui.mockInput.typeText("dark");
    frame = await show();
    expect(frame).not.toContain("Fix login");
    ui.mockInput.pressEnter(); // picks
    await show();
    await ui.mockInput.typeText("please");
    ui.mockInput.pressEnter();
    await shows(
      ui,
      "┃ see #7 (Add dark mode · https://x/7 · dark → main) please",
    );
    ui.renderer.destroy();
  });

  test("# says why when the pull requests cannot load", async () => {
    const ui = await testRender(
      <App
        pulls={async () => {
          throw new Error("not a git repository");
        }}
      />,
      { width: 120, height: 40 },
    );
    await ui.mockInput.typeText("#");
    (await Bun.sleep(20), await ui.renderOnce());
    expect(ui.captureCharFrame()).toContain(
      "No pull requests: not a git repository",
    );
    ui.renderer.destroy();
  });

  test("↓ then Tab picks the second command, and Tab does not leave the prompt", async () => {
    const { mockInput, show, renderer } = await start();
    await mockInput.typeText("/");
    await show();
    mockInput.pressArrow("down");
    await show();
    mockInput.pressTab();
    const frame = await show();
    expect(frame).toContain("▸ Prompt");
    expect(frame).toContain("❯ /review ");
    renderer.destroy();
  });

  // After a thread switch the composer mounts again, so its key handler runs after app.tsx's: app.tsx must skip Tab.
  test("after a thread switch, Tab still picks and does not leave the prompt", async () => {
    const { mockInput, show, renderer } = await start();
    mockInput.pressTab(); // threads
    await show();
    // Down to "bump deps": idle, no approval bar (group header rows take the cursor too).
    for (let i = 0; i < 8 && !(await show()).includes("bump deps · fake"); i++)
      mockInput.pressArrow("down");
    expect(await show()).toContain("bump deps · fake");
    mockInput.pressTab({ shift: true }); // back to the prompt
    await show();
    await mockInput.typeText("/");
    await show();
    mockInput.pressTab();
    const frame = await show();
    expect(frame).toContain("▸ Prompt");
    expect(frame).toContain("❯ /compact ");
    renderer.destroy();
  });

  test("Esc closes the popup and keeps the text; typing opens it again", async () => {
    const { mockInput, show, renderer } = await start();
    await mockInput.typeText("/c");
    expect(await show()).toContain("/compact");
    mockInput.pressEscape();
    await Bun.sleep(50); // a lone Esc byte is held briefly in case an escape sequence follows
    let frame = await show();
    expect(frame).not.toContain("Tab or Enter pick");
    expect(frame).toContain("❯ /c ");
    await mockInput.typeText("o");
    frame = await show();
    expect(frame).toContain("Tab or Enter pick");
    renderer.destroy();
  });

  test("an agent with no commands yet says when they come", async () => {
    const { mockInput, show, renderer } = await start([
      { ...createFakeAgent(), commands: [] },
    ]);
    await mockInput.typeText("/");
    expect(await show()).toContain(
      "The agent lists its / commands after its first answer.",
    );
    renderer.destroy();
  });
});

test("settings: Default agent → Codex is saved, and Ctrl+N then starts with Codex", async () => {
  const path = join(
    mkdtempSync(join(tmpdir(), "habi-settings-")),
    "settings.json",
  );
  const agents = [
    createFakeAgent({ id: "claude", label: "Claude Code", tickMs: 1 }),
    createFakeAgent({ id: "codex", label: "Codex", tickMs: 1 }),
  ];
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App agents={agents} settingsPath={path} />, {
      width: 120,
      height: 40,
    });
  await renderOnce();
  mockInput.pressKey("F2");
  await renderOnce();
  mockInput.pressArrow("down"); // General → Providers
  await renderOnce();
  mockInput.pressEnter(); // into the rows
  await renderOnce();
  for (let i = 0; i < agentCatalog.length; i++) {
    mockInput.pressArrow("down"); // to Default agent, after the built-in agent rows
    await renderOnce();
  }
  mockInput.pressArrow("right"); // Claude Code → Codex
  await Bun.sleep(50);
  await renderOnce();
  expect(captureCharFrame()).toContain("‹ Codex ›");
  expect((await Bun.file(path).json()).defaultAgent).toBe("codex");

  mockInput.pressEscape();
  await Bun.sleep(50);
  await renderOnce();
  expect(await agentStep({ mockInput, renderOnce, captureCharFrame })).toMatch(
    /Codex +Default/,
  );
  renderer.destroy();
});

test("new thread: a saved Default agent of Codex is chosen first", async () => {
  const agents = [
    createFakeAgent({ id: "claude", label: "Claude Code", tickMs: 1 }),
    createFakeAgent({ id: "codex", label: "Codex", tickMs: 1 }),
  ];
  const settings = { ...defaultSettings, defaultAgent: "codex" as const };
  const ui = await testRender(<App agents={agents} settings={settings} />, {
    width: 120,
    height: 40,
  });
  expect(await agentStep(ui)).toMatch(/Codex +Default/);
  ui.mockInput.pressEnter();
  await startReviewed(ui);
  expect(ui.captureCharFrame()).toContain("New thread · Codex");
  ui.renderer.destroy();
});

test("threads: letters right after / go to the filter, also before a render; no screen opens", async () => {
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, { width: 120, height: 32 });
  await renderOnce();
  mockInput.pressTab(); // prompt → threads
  await renderOnce();
  mockInput.pressKey("/");
  mockInput.pressKey("r"); // no render between: the old handler must not rename
  mockInput.pressKey("x");
  await renderOnce();
  expect(captureCharFrame()).not.toContain("Rename thread");
  expect(captureCharFrame()).not.toContain('Delete "');
  renderer.destroy();
});

test("help: the footer always says that ↑↓ scroll, also in two columns", async () => {
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, { width: 112, height: 24 });
  await renderOnce();
  mockInput.pressKey("F1");
  await renderOnce();
  expect(captureCharFrame()).toContain("↑↓ scroll · ? or Esc close");
  renderer.destroy();
});

test("queue: Enter during a turn queues; the queue runs in order; Delete, Send now, Esc and Edit", async () => {
  const settings = { ...defaultSettings, followUp: "queue" as const };
  const { mockInput, mockMouse, renderOnce, captureCharFrame, renderer } =
    await testRender(
      <App agents={[createFakeAgent({ tickMs: 5 })]} settings={settings} />,
      {
        width: 120,
        height: 40,
        useMouse: true,
        autoFocus: false,
      },
    );
  const frame = async () => (await renderOnce(), captureCharFrame());
  const until = async (ok: (f: string) => boolean) => {
    for (let i = 0; i < 200 && !ok(await frame()); i++) await Bun.sleep(10);
    return frame();
  };
  const click = async (row: string, label: string) => {
    const lines = (await frame()).split("\n");
    const y = lines.findIndex((l) => l.includes(row));
    await mockMouse.click(
      lines[y]!.indexOf(label, lines[y]!.indexOf(row)) + 1,
      y,
    );
  };
  await renderOnce();
  for (const text of ["first", "second", "third"]) {
    await mockInput.typeText(text);
    mockInput.pressEnter();
    await shows(
      { mockInput, renderOnce, captureCharFrame },
      text === "first" ? "Enter queues" : `  ${text}`,
    );
  }
  let f = await frame();
  expect(f).toContain("queued 1  second");
  expect(f).toContain("queued 2  third");
  expect(f).toContain("Enter queues");

  await click("queued 2  third", "Delete");
  expect(await frame()).not.toContain("third");

  // The first turn ends, so "second" goes out by itself.
  f = await until((f) => f.includes("┃ second"));
  expect(f).not.toContain("queued 1");

  // Send now cancels "second" and sends "fourth".
  await mockInput.typeText("fourth");
  mockInput.pressEnter();
  await click("queued 1  fourth", "Send now");
  f = await until((f) => f.includes("┃ fourth"));
  expect(f).toContain("cancelled after");
  expect(f).not.toContain("queued 1");

  // Esc stops the turn and keeps the queue; Edit puts the prompt back in the composer.
  await mockInput.typeText("fifth");
  mockInput.pressEnter();
  await renderOnce();
  mockInput.pressEscape();
  await Bun.sleep(100);
  f = await frame();
  expect(f).toContain("queued 1  fifth");
  expect(f).not.toContain("┃ fifth");
  await click("queued 1  fifth", "Edit");
  f = await frame();
  expect(f).not.toContain("queued 1");
  expect(f).toContain("fifth");
  renderer.destroy();
});

test("steer: Enter steers by default; the badge waits to be read, then says Steer; Ctrl+Enter and Cmd+Enter queue", async () => {
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App agents={[createFakeAgent({ tickMs: 20 })]} />, {
      width: 120,
      height: 40,
      autoFocus: false,
      kittyKeyboard: true,
    });
  const frame = async () => (await renderOnce(), captureCharFrame());
  const until = async (ok: (f: string) => boolean) => {
    for (let i = 0; i < 300 && !ok(await frame()); i++) await Bun.sleep(10);
    return frame();
  };
  await renderOnce();
  await mockInput.typeText("first");
  mockInput.pressEnter();
  await shows({ mockInput, renderOnce, captureCharFrame }, "Enter steers");
  await mockInput.typeText("use tabs");
  mockInput.pressEnter();
  // The plain reply has no tool call, so the mock reads the steer after it.
  let f = await until((f) =>
    f.includes("Steer · waiting to be read  use tabs"),
  );
  expect(f).not.toContain("┃ use tabs"); // above the composer, not yet in the transcript
  expect(f).not.toContain("queued 1");
  f = await until(
    (f) => f.includes("Noted: use tabs.") && !f.includes("agent is working"),
  );
  expect(f).not.toContain("waiting to be read");
  expect(f).toContain("┃ Steer");
  expect(f).toContain("┃ use tabs");

  await mockInput.typeText("second");
  mockInput.pressEnter();
  await shows({ mockInput, renderOnce, captureCharFrame }, "Enter steers");
  await mockInput.typeText("later");
  mockInput.pressEnter({ ctrl: true });
  await mockInput.typeText("later too");
  mockInput.pressEnter({ super: true });
  f = await frame();
  expect(f).toContain("queued 1  later");
  expect(f).toContain("queued 2  later too");
  renderer.destroy();
});

test("steer: with Follow-up set to Queue, Cmd+Enter steers and the Steer button steers a queued prompt", async () => {
  const settings = { ...defaultSettings, followUp: "queue" as const };
  const { mockInput, mockMouse, renderOnce, captureCharFrame, renderer } =
    await testRender(
      <App agents={[createFakeAgent({ tickMs: 20 })]} settings={settings} />,
      {
        width: 120,
        height: 40,
        useMouse: true,
        autoFocus: false,
        kittyKeyboard: true,
      },
    );
  const frame = async () => (await renderOnce(), captureCharFrame());
  const until = async (ok: (f: string) => boolean) => {
    for (let i = 0; i < 300 && !ok(await frame()); i++) await Bun.sleep(10);
    return frame();
  };
  await renderOnce();
  await mockInput.typeText("first");
  mockInput.pressEnter();
  await shows({ mockInput, renderOnce, captureCharFrame }, "Enter queues");
  await mockInput.typeText("now");
  mockInput.pressEnter({ super: true });
  await mockInput.typeText("second");
  mockInput.pressEnter();
  const lines = (await frame()).split("\n");
  const y = lines.findIndex((l) => l.includes("queued 1  second"));
  await mockMouse.click(lines[y]!.indexOf("Steer") + 1, y);
  const f = await until(
    (f) =>
      f.includes("Noted: now.") &&
      f.includes("Noted: second.") &&
      !f.includes("agent is working"),
  );
  expect(f).not.toContain("queued 1");
  expect(f).not.toContain("waiting to be read");
  renderer.destroy();
});

test("right-click menu: a thread row opens Rename, Move to group, Delete; Esc closes it; a group header's right-click does not fold it", async () => {
  const { mockInput, mockMouse, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, {
      width: 120,
      height: 40,
      useMouse: true,
      autoFocus: false,
    });
  const frame = async () => (await renderOnce(), captureCharFrame());
  const at = (f: string, text: string) => {
    const lines = f.split("\n").map((line) => line.slice(0, 30)); // the sidebar only: the transcript title has the thread name too
    const row = lines.findIndex((line) => line.includes(text));
    return [lines[row]!.indexOf(text), row] as const;
  };
  let f = await frame();
  await mockMouse.click(...at(f, "fix login bug"), MouseButtons.RIGHT);
  f = await frame();
  expect(f).toContain("Move to group");
  expect(f).toContain("▸ Threads"); // the right-click focused the sidebar
  mockInput.pressEscape();
  await Bun.sleep(50);
  f = await frame();
  expect(f).not.toContain("Move to group");
  expect(f).toContain("▸ Threads"); // Esc closed only the menu

  await mockMouse.click(...at(f, "fix login bug"), MouseButtons.RIGHT);
  f = await frame();
  await mockMouse.click(...at(f, "Rename"));
  f = await frame();
  expect(f).toContain("Rename thread");
  expect(f).toContain("fix login bug");
  mockInput.pressEscape();
  await Bun.sleep(50);

  f = await frame();
  await mockMouse.click(...at(f, "auth  1"), MouseButtons.RIGHT);
  f = await frame();
  expect(f).toContain("Delete group");
  expect(f).toContain("▾ auth  1"); // not folded
  mockInput.pressKey("j"); // the keys move in the menu: Rename → Delete group
  await renderOnce();
  mockInput.pressEnter();
  f = await frame();
  expect(f).not.toContain("auth (");
  expect(f).not.toContain("Delete group");
  renderer.destroy();
});

test("groups: a click on + New group asks for a name and adds the group", async () => {
  const { mockInput, mockMouse, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, {
      width: 120,
      height: 40,
      useMouse: true,
      autoFocus: false,
    });
  await renderOnce();
  const lines = captureCharFrame().split("\n");
  const row = lines.findIndex((line) => line.includes("+ New group"));
  await mockMouse.click(lines[row]!.indexOf("+ New group") + 2, row);
  await renderOnce();
  expect(captureCharFrame()).toContain("Group name, then Enter");
  await mockInput.typeText("infra");
  mockInput.pressEnter();
  await renderOnce();
  expect(captureCharFrame()).toContain("▾ infra  0");
  renderer.destroy();
});

test("queue keys: ↑ from an empty prompt picks the last queued row; x deletes, e edits, Esc goes back and the turn runs on", async () => {
  const settings = { ...defaultSettings, followUp: "queue" as const };
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(
      <App agents={[createFakeAgent({ tickMs: 50 })]} settings={settings} />,
      { width: 120, height: 40, autoFocus: false },
    );
  const frame = async () => (await renderOnce(), captureCharFrame());
  const press = async (key: () => void) => (key(), frame());
  await renderOnce();
  await mockInput.typeText("first");
  await press(() => mockInput.pressEnter());
  await shows({ mockInput, renderOnce, captureCharFrame }, "Enter queues");
  for (const text of ["one", "two", "three"]) {
    await mockInput.typeText(text);
    await press(() => mockInput.pressEnter());
  }
  let f = await press(() => mockInput.pressArrow("up"));
  expect(f).toContain("Enter send now");
  f = await press(() => mockInput.pressArrow("up")); // on "two"
  f = await press(() => mockInput.pressKey("x"));
  expect(f).toContain("queued 1  one");
  expect(f).toContain("queued 2  three");
  expect(f).not.toContain("two");
  f = await press(() => mockInput.pressKey("e")); // the pick stayed on row 2: "three" goes back into the prompt
  expect(f).not.toContain("queued 2");
  expect(f).not.toContain("Enter send now");
  expect(f).toContain("❯ three");
  for (let i = 0; i < "three".length; i++)
    await press(() => mockInput.pressBackspace());
  f = await press(() => mockInput.pressArrow("up"));
  expect(f).toContain("Enter send now");
  mockInput.pressEscape();
  await Bun.sleep(50);
  f = await frame();
  expect(f).not.toContain("Enter send now");
  expect(f).toContain("queued 1  one");
  expect(f).toContain("Esc cancel"); // Esc left the pick, it did not cancel the turn
  renderer.destroy();
});

// NOTE: macOS's SQLite keeps an empty habi.db-wal after a clean close; the log is moved into habi.db all the same.
test("E1: quit closes the database, so habi.db-wal is gone or empty", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "habi-")), "habi.db");
  const db = openDb(path);
  const start = loadState(db, defaultSettings, process.cwd());
  const { mockInput, renderOnce } = await testRender(
    <RealApp
      agents={[createFakeAgent({ tickMs: 1 })]}
      db={db}
      initialState={start}
    />,
    { width: 100, height: 24 },
  );
  await renderOnce();
  expect(Bun.file(`${path}-wal`).size).toBeGreaterThan(0);
  const log = () =>
    existsSync(`${path}-wal`) ? Bun.file(`${path}-wal`).size : 0;
  mockInput.pressKey("c", { ctrl: true });
  for (let i = 0; i < 100 && log() > 0; i++) await Bun.sleep(10);
  expect(log()).toBe(0);
});

test("E2: after a restart the queue shows and sends nothing by itself; ↑ Enter sends it", async () => {
  const db = openDb(":memory:");
  const s0 = sampleState();
  saveState(db, null, s0);
  saveState(db, s0, { ...s0, queues: { t1: ["one", "two"] } });
  const start = loadState(db, defaultSettings, s0.projects[0]!.path);
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(
      <RealApp
        agents={[createFakeAgent({ tickMs: 1 })]}
        db={db}
        initialState={start}
      />,
      { width: 120, height: 40 },
    );
  const frame = async () => (await renderOnce(), captureCharFrame());
  await renderOnce();
  await Bun.sleep(100);
  let f = await frame();
  expect(f).toContain("queued 1  one");
  expect(f).toContain("queued 2  two");
  expect(f).not.toContain("agent is working");
  mockInput.pressArrow("up");
  await renderOnce();
  mockInput.pressArrow("up");
  await renderOnce();
  mockInput.pressEnter(); // Send now on "one"
  for (let i = 0; i < 100 && !(f = await frame()).includes("┃ one"); i++)
    await Bun.sleep(10);
  expect(f).toContain("┃ one");
  expect(f).toContain("queued 1  two"); // "one" left the queue
  expect(f).not.toContain("queued 2");
  renderer.destroy();
});

test("SPEC-phase2 10a: a second Send now before the cancelled turn ends keeps the first prompt (back at the queue's front)", async () => {
  const agent = createFakeAgent({ tickMs: 20 });
  const cancel = agent.cancel.bind(agent);
  agent.cancel = (threadId) => void setTimeout(() => cancel(threadId), 150); // the turn ends a while after the cancel
  const s0 = sampleState({ ...defaultSettings, followUp: "queue" });
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(
      <RealApp
        agents={[agent]}
        initialState={{ ...s0, queues: {} }}
        skillNames={noSkills}
      />,
      { width: 120, height: 40 },
    );
  const frame = async () => (
    await Bun.sleep(20),
    await renderOnce(),
    captureCharFrame()
  );
  await renderOnce();
  await mockInput.typeText("long job");
  mockInput.pressEnter();
  await shows({ mockInput, renderOnce, captureCharFrame }, "Enter queues");
  for (const text of ["alpha", "bravo"])
    (await mockInput.typeText(text), mockInput.pressEnter(), await frame());
  expect(await frame()).toContain("queued 2  bravo");
  (mockInput.pressArrow("up"), await frame()); // picks the last row: bravo
  mockInput.pressEnter(); // Send now: bravo
  await frame();
  (mockInput.pressArrow("up"), await frame()); // picks alpha, now the only row
  mockInput.pressEnter(); // a second Send now before the turn ended: alpha
  let f = "";
  for (let i = 0; i < 60 && !(f = await frame()).includes("┃ alpha"); i++)
    await Bun.sleep(20);
  expect(f).toContain("┃ alpha"); // the second Send now is sent
  expect(f).toContain("queued 1  bravo"); // the first is not lost: it waits at the queue's front
  renderer.destroy();
});

test("Send now shows that it is stopping the agent until its turn begins; a refusal says why", async () => {
  const agent = createFakeAgent({ tickMs: 20 });
  const cancel = agent.cancel.bind(agent);
  agent.cancel = (threadId) => void setTimeout(() => cancel(threadId), 400);
  const s0 = sampleState({ ...defaultSettings, followUp: "queue" });
  const { mockInput, mockMouse, renderOnce, captureCharFrame, renderer } =
    await testRender(
      <RealApp
        agents={[agent]}
        initialState={{ ...s0, queues: {} }}
        skillNames={noSkills}
      />,
      { width: 120, height: 40 },
    );
  const ui = { mockInput, renderOnce, captureCharFrame };
  await renderOnce();
  await mockInput.typeText("long job");
  mockInput.pressEnter();
  await shows(ui, "Enter queues");
  await mockInput.typeText("urgent");
  mockInput.pressEnter();
  await shows(ui, "queued 1  urgent");
  const lines = captureCharFrame().split("\n");
  const y = lines.findIndex((l) => l.includes("queued 1  urgent"));
  await mockMouse.click(lines[y]!.indexOf("Send now") + 1, y);
  await shows(ui, "Sending now · stopping fake… · urgent");
  expect(captureCharFrame()).not.toContain("  Send now ");
  await shows(ui, "┃ urgent");
  expect(captureCharFrame()).not.toContain("Sending now");
  renderer.destroy();
});

describe("SPEC-v2 steps 6 to 10: delegate_task, the task tools, approvals and Esc, the card, the folder", () => {
  /** The main pane without its line wraps, to match a tool's JSON. */
  const flat = (frame: string) =>
    frame
      .split("\n")
      .map((l) => l.slice(l.indexOf("│") + 1).replace(/^\s+|[\s│█]+$/g, ""))
      .join("");
  /** A parent thread (t1) on the fake ACP agent with habi's server, and the mock agent for children. */
  async function delegating({
    waitMs = 45_000,
    permission = "auto" as const as "auto" | "supervised",
    settings = defaultSettings,
    width = 180,
  } = {}) {
    const agents: Agent[] = [];
    const tasks = startingHost(() => agents, "not ready");
    const fake = `${import.meta.dir}/fixtures/fake-acp-agent.ts`;
    agents.push(
      createAcpAgent({
        id: "claude",
        label: "Fake",
        command: [process.execPath, fake],
        permissions: ["supervised", "auto"],
        planMode: true,
        servers: [habiServer(tasks, { waitMs })],
      }),
      createFakeAgent({ tickMs: 1 }),
      // An agent without plan mode, as Codex: its review child runs supervised, not in plan mode.
      createAcpAgent({
        id: "codex",
        label: "Fake C",
        command: [process.execPath, fake],
        permissions: ["supervised", "auto"],
        planMode: false,
      }),
    );
    const s = sampleState(settings);
    const initial = {
      ...s,
      threads: s.threads.map((t) =>
        t.id === "t1" ? { ...t, agentId: "claude" as const, permission } : t,
      ),
    };
    const ui = await testRender(
      <RealApp agents={agents} tasks={tasks} initialState={initial} />,
      { width, height: 50, kittyKeyboard: true },
    ); // kitty: Ctrl+Enter is its own key
    await ui.renderOnce();
    ui.renderer.triggerNotification = () => true; // a child ends in a thread that is not open: habi notifies
    // A live turn makes the renderer draw on its own; a capture during that draw throws OutputBusy, so render, then read.
    const captureCharFrame = async (): Promise<string> => {
      await ui.renderOnce();
      try {
        return ui.captureCharFrame();
      } catch {
        return (await Bun.sleep(10), captureCharFrame());
      }
    };
    const until = async (text: string | RegExp) => {
      const matches = (frame: string) =>
        typeof text === "string"
          ? frame.includes(text)
          : text.test(flat(frame));
      for (let i = 0; i < 100 && !matches(await captureCharFrame()); i++)
        await Bun.sleep(30);
      return captureCharFrame();
    };
    const done = async () => (
      ui.renderer.destroy(),
      await Promise.all(agents.map((a) => a.dispose()))
    );
    return { ...ui, until, done, agents, frame: captureCharFrame };
  }

  // PLAN-inline-subagents phase 1: the thread's session opens with no prompt, so its commands are there.
  test("/ lists an ACP agent's commands before the first prompt", async () => {
    const ui = await delegating();
    await ui.mockInput.typeText("/");
    const frame = await ui.until("/init");
    expect(frame).toContain("Set up the project");
    expect(frame).not.toContain("┃ /"); // nothing was sent
    await ui.done();
  });

  // PLAN-inline-subagents phase 3: Claude's own subagent nests under its Task row; no thread is made.
  test("a native subagent's calls and text sit under its Task row, folded, and unfold with Enter", async () => {
    const ui = await delegating();
    await ui.mockInput.typeText("subagent");
    ui.mockInput.pressEnter();
    let frame = await ui.until("All explored.");
    expect(frame).toMatch(/▸ ✓ Explore the repo\s+· 1 call/);
    expect(frame).toContain("found 3 files"); // the folded row keeps the tail of the subagent's text
    expect(frame).not.toContain("src/a.ts"); // its call is folded away, not a row of the parent
    expect(
      frame
        .split("\n")
        .map((line) => line.slice(0, 30))
        .join("\n"),
    ).not.toContain("Explore"); // no thread in the list
    ui.mockInput.pressTab();
    ui.mockInput.pressTab(); // prompt → threads → transcript
    await ui.renderOnce();
    ui.mockInput.pressKey("["); // the last foldable block: the Task row
    await ui.renderOnce();
    ui.mockInput.pressEnter();
    frame = await ui.until("src/a.ts");
    expect(frame).toContain("src/a.ts");
    await ui.done();
  });

  test("starts a child on another agent; the child's last reply wakes the parent", async () => {
    const ui = await delegating();
    // The mock's edit script says "I'll add the toggle.", calls tools, then "The toggle is in.": only the last reply is the result.
    await ui.mockInput.typeText(
      'delegate:{"agent":"fake","title":"Add the toggle","prompt":"edit the settings page","mode":"edit"}',
    );
    ui.mockInput.pressEnter();
    const frame = await ui.until(
      'read: Task "Add the toggle" on fake/default model finished: The toggle is in.',
    );
    expect(frame).toContain(
      'read: Task "Add the toggle" on fake/default model finished: The toggle is in.',
    );
    expect(flat(frame)).toMatch(/\{"taskId":"[0-9a-f-]+","status":"queued",/); // the parent edits the folder
    expect(frame).toContain("Add the toggle"); // the child's card
    await ui.done();
  });

  test("an unknown agent is a tool error that lists the valid ids", async () => {
    const ui = await delegating();
    await ui.mockInput.typeText(
      'delegate:{"agent":"nope","title":"x","prompt":"y","mode":"review"}',
    );
    ui.mockInput.pressEnter();
    expect(await ui.until("error: Unknown agent")).toContain(
      'error: Unknown agent "nope". Valid ids: claude, fake, codex.',
    );
    await ui.done();
  });

  test("an agent turned off (SPEC-providers step 6) is not in list_agents, and delegate_task refuses it", async () => {
    const ui = await delegating({
      settings: {
        ...defaultSettings,
        providers: [{ id: "codex", enabled: false }],
      },
    });
    await ui.mockInput.typeText("tools?");
    ui.mockInput.pressEnter();
    let frame = await ui.until('"id":"fake"');
    expect(frame).toContain('"id":"claude"');
    expect(frame).not.toContain('"id":"codex"');
    await ui.mockInput.typeText(
      'delegate:{"agent":"codex","title":"x","prompt":"y","mode":"review"}',
    );
    ui.mockInput.pressEnter();
    frame = await ui.until("error: Unknown agent");
    expect(frame).toContain(
      'error: Unknown agent "codex". Valid ids: claude, fake.',
    );
    await ui.done();
  });

  test("a model the agent does not list is a tool error that lists its models", async () => {
    const ui = await delegating();
    await ui.mockInput.typeText(
      'delegate:{"agent":"fake","model":"gpt-x","title":"x","prompt":"y","mode":"review"}',
    );
    ui.mockInput.pressEnter();
    expect(await ui.until("error: Unknown model")).toContain(
      'error: Unknown model "gpt-x" for fake. Valid ids: fake-fast, fake-deep.',
    );
    await ui.done();
  });

  // SPEC-v2 step 7. The fake agent's "wait" prompt runs until it is cancelled or steered: a child that does not end.
  test("wait: a review child that ends in time gives its result in the call, and wakes no thread", async () => {
    const ui = await delegating();
    await ui.mockInput.typeText(
      'delegate:{"agent":"fake","title":"Look","prompt":"look at the code","mode":"review","wait":true}',
    );
    ui.mockInput.pressEnter();
    const frame = await ui.until('"status":"done","result":');
    expect(frame).toMatch(
      /\{"taskId":"[0-9a-f-]+","status":"done","result":"## Dark mode/,
    ); // the mock's review reply
    (await Bun.sleep(200), await ui.renderOnce());
    expect(await ui.frame()).not.toContain('read: Task "Look"');
    await ui.done();
  });

  test("wait: a child still running at the limit returns running, and its end wakes the parent later", async () => {
    const ui = await delegating({ waitMs: 5 }); // the mock's "demo" script takes many ticks
    await ui.mockInput.typeText(
      'delegate:{"agent":"fake","title":"Slow","prompt":"demo","mode":"review","wait":true}',
    );
    ui.mockInput.pressEnter();
    expect(flat(await ui.until('"status":"running"'))).toMatch(
      /\{"taskId":"[0-9a-f-]+","status":"running",/,
    );
    expect(
      await ui.until('read: Task "Slow" on fake/default model finished'),
    ).toContain('read: Task "Slow" on fake/default model finished');
    await ui.done();
  });

  test.each([120, 180])(
    "wait: a child that ends after the limit, while the parent's turn still runs, is steered into that turn at %d columns",
    async (width) => {
      const ui = await delegating({ waitMs: 5, width });
      try {
        await ui.mockInput.typeText(
          'delegate:{"agent":"fake","title":"Slow","prompt":"demo","mode":"review","wait":true};hold',
        );
        ui.mockInput.pressEnter();
        // A completion can wrap after the preceding JSON; assert its content, not its screen row.
        const report =
          /steered:\s*Task\s*"Slow"\s*on\s*fake\/default\s*model\s*finished/;
        expect(flat(await ui.until(report))).toMatch(report);
      } finally {
        await ui.done();
      }
    },
  );

  test("wait: when the parent's turn ends during the wait (Send now), the child's later end wakes it", async () => {
    const ui = await delegating();
    await ui.mockInput.typeText(
      'delegate:{"agent":"claude","title":"Nap","prompt":"sleep:2500","mode":"review","wait":true}',
    );
    ui.mockInput.pressEnter();
    await ui.until("◐ running 0:0"); // the child's card: the parent waits in the tool call
    await ui.mockInput.typeText("wait");
    ui.mockInput.pressEnter({ ctrl: true }); // queue it
    (await Bun.sleep(100), await ui.renderOnce());
    ui.mockInput.pressArrow("up"); // pick the queued prompt
    (await Bun.sleep(50), await ui.renderOnce());
    ui.mockInput.pressEnter(); // Send now: cancels the waiting turn, then sends "wait", a turn that runs until steered
    // The waited call is gone, so the child's end is steered into the new turn, not lost.
    expect(await ui.until('steered: Task "Nap"')).toContain(
      'steered: Task "Nap" on Claude Code/fake-a finished: slept',
    );
    await ui.done();
  });

  test("wait with mode edit is a tool error", async () => {
    const ui = await delegating();
    await ui.mockInput.typeText(
      'delegate:{"agent":"fake","title":"x","prompt":"y","mode":"edit","wait":true}',
    );
    ui.mockInput.pressEnter();
    expect(await ui.until("error: wait is only")).toContain(
      'error: wait is only for mode "review"',
    );
    await ui.done();
  });

  test("task_status says running; cancel_task stops the child, returns cancelled, and wakes no thread", async () => {
    const ui = await delegating();
    await ui.mockInput.typeText(
      'delegate:{"agent":"claude","title":"Hold","prompt":"wait","mode":"review"};status',
    );
    ui.mockInput.pressEnter();
    expect(flat(await ui.until("/ {"))).toMatch(
      /"status":"running",.*\} ?\/ \{"taskId":"[0-9a-f-]+","status":"running",/,
    );
    const taskId = /"taskId":"([0-9a-f-]+)"/.exec(await ui.frame())![1]!;
    await ui.mockInput.typeText(`tool:cancel_task:{"taskId":"${taskId}"}`);
    ui.mockInput.pressEnter();
    expect(await ui.until('"status":"cancelled"')).toContain(
      `{"taskId":"${taskId}","status":"cancelled","result":"",`,
    );
    (await Bun.sleep(200), await ui.renderOnce());
    expect(await ui.frame()).not.toContain('read: Task "Hold"');
    await ui.done();
  });

  test("task_status says waiting-approval while the child waits for the user; an unknown id is a tool error", async () => {
    const ui = await delegating({ permission: "supervised" });
    // The child's approval replaces the parent's composer (step 8), so the fake asks for the status itself, 300 ms on.
    // A review child: it runs while the parent's turn runs (an edit child would wait for the folder, step 10).
    await ui.mockInput.typeText(
      'delegate:{"agent":"claude","title":"Touch","prompt":"touch probe.txt","mode":"review"};status@300',
    );
    ui.mockInput.pressEnter();
    expect(flat(await ui.until("The user has to"))).toMatch(
      /"status":"running",.*\} ?\/ \{"taskId":"[0-9a-f-]+","status":"waiting-approval",/,
    );
    ui.mockInput.pressEnter(); // allow the child's command: the composer comes back
    await ui.until('read: Task "Touch"');
    await ui.mockInput.typeText('tool:task_status:{"taskId":"nope"}');
    ui.mockInput.pressEnter();
    expect(await ui.until("error: Unknown task")).toContain(
      'error: Unknown task "nope": not a task of this thread.',
    );
    await ui.done();
  });

  // PLAN-inline-subagents phase 2: the child has no row in the list; it opens from its card and goes back.
  test("step 9: the parent shows the child as a live card, not as a row in the list; a click opens it, and back returns", async () => {
    const ui = await delegating();
    await ui.mockInput.typeText(
      'delegate:{"agent":"fake","title":"Add the toggle","prompt":"edit the settings page","mode":"edit"}',
    );
    ui.mockInput.pressEnter();
    let frame = await ui.until("⧉ task Add the toggle");
    expect(frame).toContain("⧉ task Add the toggle  fake/default model · edit");
    const sidebar = frame
      .split("\n")
      .map((line) => line.slice(0, 30))
      .join("\n");
    expect(sidebar).not.toContain("Add the toggle");
    await ui.until("The toggle is in.");
    frame = await ui.until('read: Task "Add the toggle"'); // the woken parent writes no more: the rows stay
    const lines = frame.split("\n");
    const y = lines.findIndex((line) => line.includes("⧉ task"));
    expect(lines[y + 1]).toContain("✓ done"); // the card's state
    expect(lines[y + 2]).toContain("The toggle is in."); // the result's first line
    await ui.mockMouse.click(40, y);
    await ui.renderOnce();
    frame = await ui.frame();
    expect(frame).toContain(
      `▸ Add the toggle · fake · ${basename(process.cwd())}`,
    ); // the child thread is open (and focused)
    const back = frame
      .split("\n")
      .findIndex((line) => line.includes("‹ back to design demo"));
    expect(back).toBeGreaterThan(-1);
    await ui.mockMouse.click(40, back);
    expect(await ui.until("design demo · Claude Code")).toContain(
      "design demo · Claude Code",
    ); // the parent again
    // Esc in the child, which has nothing to stop, goes back too (the first Esc moves focus to the prompt).
    const card = (await ui.frame())
      .split("\n")
      .findIndex((line) => line.includes("⧉ task"));
    await ui.mockMouse.click(40, card);
    await ui.until("‹ back to design demo");
    for (const _ of [1, 2])
      (ui.mockInput.pressEscape(), await Bun.sleep(50), await ui.renderOnce());
    expect(await ui.frame()).not.toContain("‹ back to design demo");
    await ui.done();
  });

  // SPEC-v2 step 10: one turn that can edit per folder. The parent's turn can edit (not plan mode).
  test("step 10: an edit child waits for the folder while the parent's turn runs, then starts", async () => {
    const ui = await delegating();
    await ui.mockInput.typeText(
      'delegate:{"agent":"fake","title":"Add the toggle","prompt":"edit the settings page","mode":"edit"};hold@600',
    );
    ui.mockInput.pressEnter();
    expect(await ui.until("waiting for the folder")).toContain(
      "  ○ waiting for the folder (another turn edits it)",
    );
    expect(await ui.until('read: Task "Add the toggle"')).toContain(
      'read: Task "Add the toggle" on fake/default model finished: The toggle is in.',
    );
    await ui.done();
  });

  test("step 10: two edit children in one folder take turns", async () => {
    const ui = await delegating();
    const mock = ui.agents.find((a) => a.id === "fake")!;
    const prompt = mock.prompt.bind(mock);
    let active = 0,
      most = 0,
      runs = 0;
    mock.prompt = async (request, emit) => {
      (active++, runs++, (most = Math.max(most, active)));
      await prompt(request, emit);
      active--;
    };
    await ui.mockInput.typeText(
      'delegate:{"agent":"fake","title":"Edit","prompt":"edit the settings page","mode":"edit"};again',
    );
    ui.mockInput.pressEnter();
    for (
      let i = 0;
      i < 200 &&
      ((await ui.frame()).match(/read: Task "Edit"/g) ?? []).length < 2;
      i++
    )
      (await Bun.sleep(30), await ui.renderOnce());
    expect(((await ui.frame()).match(/read: Task "Edit"/g) ?? []).length).toBe(
      2,
    );
    expect([runs, most]).toEqual([2, 1]);
    await ui.done();
  });

  test("step 10: a running review child does not hold the folder, also on an agent without plan mode", async () => {
    const ui = await delegating();
    await ui.mockInput.typeText(
      'delegate:{"agent":"codex","title":"Hold","prompt":"wait","mode":"review"}',
    );
    ui.mockInput.pressEnter();
    await ui.until("◐ running 0:0"); // the review child runs on
    await ui.mockInput.typeText(
      'delegate:{"agent":"fake","title":"Edit","prompt":"edit the settings page","mode":"edit"}',
    );
    ui.mockInput.pressEnter();
    expect(await ui.until('read: Task "Edit"')).toContain(
      'read: Task "Edit" on fake/default model finished: The toggle is in.',
    );
    expect(await ui.frame()).toContain("◐ running"); // Hold still runs
    await ui.done();
  });

  test("/tasks lists running and ended subagents under their thread; x stops one, Enter opens it, Esc closes", async () => {
    const ui = await delegating();
    const press = async (run: () => void) => (
      run(),
      await Bun.sleep(30),
      await ui.frame()
    );
    const tasks = async () => (
      await ui.mockInput.typeText("/tasks"),
      ui.mockInput.pressEnter(),
      await ui.until("Subagents ·")
    );
    expect(await tasks()).toContain("No subagents yet.");
    await press(() => ui.mockInput.pressEscape());
    await ui.mockInput.typeText(
      'delegate:{"agent":"fake","title":"Quick","prompt":"edit the settings page","mode":"review"}',
    );
    ui.mockInput.pressEnter();
    await ui.until('read: Task "Quick"');
    await ui.mockInput.typeText(
      'delegate:{"agent":"codex","title":"Hold","prompt":"wait","mode":"review"}',
    );
    ui.mockInput.pressEnter();
    await ui.until("Codex · review  Hold");
    await tasks();
    const frame = await ui.until("◐ running"); // queued until git has answered
    expect(frame).toContain("1 running · 1 ended");
    expect(frame).toMatch(
      /design demo · .*\n.*Hold {2}◐ running .*\n.*Quick {2}✓ done \d:\d\d .*\n.*This is the plan\./,
    ); // newest first
    ui.mockInput.pressKey("x");
    expect(await ui.until("0 running · 2 ended")).toMatch(
      /Hold {2}\S cancelled/,
    );
    await press(() => ui.mockInput.pressArrow("down"));
    expect(await press(() => ui.mockInput.pressEnter())).toContain(
      "Quick · fake · ",
    );
    await tasks();
    expect(await press(() => ui.mockInput.pressEscape())).not.toContain(
      "0 running · 2 ended",
    );
    await ui.done();
  });

  test("Ctrl+T focuses the strip of running subagents: Enter opens one, x stops it, and focus goes back to the prompt", async () => {
    const ui = await delegating();
    const press = async (run: () => void) => (
      run(),
      await Bun.sleep(30),
      await ui.frame()
    );
    expect(
      await press(() => ui.mockInput.pressKey("t", { ctrl: true })),
    ).not.toContain("X stop all"); // nothing runs: no focus
    await ui.mockInput.typeText(
      'delegate:{"agent":"codex","title":"Hold","prompt":"wait","mode":"review"}',
    );
    ui.mockInput.pressEnter();
    await ui.until("Codex · review  Hold"); // the strip's row
    expect(
      await press(() => ui.mockInput.pressKey("t", { ctrl: true })),
    ).toContain("X stop all");
    expect(
      await press(() => ui.mockInput.pressKey("t", { ctrl: true })),
    ).not.toContain("X stop all"); // again: the prompt
    await press(() => ui.mockInput.pressTab({ shift: true })); // the strip comes last in the Tab order
    expect(await press(() => ui.mockInput.pressEnter())).toContain(
      "‹ back to design demo",
    );
    await press(() => ui.mockInput.pressKey("x"));
    for (let i = 0; i < 100 && (await ui.frame()).includes("X stop all"); i++)
      await Bun.sleep(30);
    await ui.mockInput.typeText("typed");
    expect(await ui.until("typed")).toContain("typed"); // the prompt has focus again
    await ui.done();
  });

  test("step 10: Esc in a child that waits for the folder takes it out of the line", async () => {
    const ui = await delegating();
    await ui.mockInput.typeText(
      'delegate:{"agent":"fake","title":"Edit","prompt":"edit the settings page","mode":"edit"};hold',
    );
    ui.mockInput.pressEnter();
    await ui.until("waiting for the folder");
    (await Bun.sleep(100), await ui.renderOnce()); // the transcript settles: the card's row must not move under the click
    await ui.mockMouse.click(
      40,
      (await ui.frame())
        .split("\n")
        .findIndex((line) => line.includes("⧉ task")),
    ); // open the child
    expect(
      await ui.until(`▸ Edit · fake · ${basename(process.cwd())}`),
    ).toContain(`▸ Edit · fake · ${basename(process.cwd())}`);
    ui.mockInput.pressEscape(); // focus: the transcript → the prompt
    (await Bun.sleep(50), await ui.renderOnce());
    ui.mockInput.pressEscape();
    (await Bun.sleep(50), await ui.renderOnce());
    // Nothing runs in the child now, so Esc goes back to the parent: its card says cancelled.
    ui.mockInput.pressEscape();
    (await Bun.sleep(50), await ui.renderOnce());
    expect(await ui.until("⊘ cancelled")).toContain("  ⊘ cancelled");
    expect(await ui.frame()).not.toContain("‹ back to");
    await ui.done();
  });

  test("step 10: cancel_task and Esc take a child out of the folder line; it ends cancelled without a turn", async () => {
    const ui = await delegating();
    await ui.mockInput.typeText(
      'delegate:{"agent":"fake","title":"Edit","prompt":"edit the settings page","mode":"edit"};cancel',
    );
    ui.mockInput.pressEnter();
    expect(flat(await ui.until('"cancelled"'))).toMatch(
      /"status":"queued",.*\} ?\/ \{"taskId":"[0-9a-f-]+","status":"cancelled",/,
    ); // the line wraps
    await ui.mockInput.typeText(
      'delegate:{"agent":"fake","title":"Other","prompt":"edit the settings page","mode":"edit"};hold',
    );
    ui.mockInput.pressEnter();
    await ui.until("waiting for the folder");
    ui.mockInput.pressEscape(); // the parent's turn and the waiting child
    for (
      let i = 0;
      i < 100 && (await ui.frame()).includes("waiting for the folder");
      i++
    )
      (await Bun.sleep(30), await ui.renderOnce());
    const frame = await ui.frame();
    expect(frame.match(/⊘ cancelled/g)?.length).toBe(2); // both cards
    expect(frame).not.toContain("read: Task");
    await Bun.sleep(200); // nothing starts later: the line is empty
    expect(await ui.frame()).not.toContain("The toggle is in.");
    await ui.done();
  });

  test("a queued child's thread shows the prompt that waits for its agent", async () => {
    const ui = await delegating();
    await ui.mockInput.typeText(
      'delegate:{"agent":"fake","title":"Edit","prompt":"edit the settings page","mode":"edit"};hold',
    );
    ui.mockInput.pressEnter();
    await ui.until("waiting for the folder");
    ui.mockInput.pressKey("t", { ctrl: true });
    await ui.until("X stop all");
    ui.mockInput.pressEnter();
    expect(await ui.until("not sent yet")).toContain(
      "Task · not sent yet  edit the settings page",
    );
    await ui.done();
  });

  // SPEC-v2 step 8. The mock's edit script asks one approval when the permission is supervised.
  test("a child's approval shows in the parent, labelled with the child; Enter there answers the child", async () => {
    const ui = await delegating({ permission: "supervised" });
    await ui.mockInput.typeText(
      'delegate:{"agent":"fake","title":"Edit","prompt":"edit the settings page","mode":"edit"}',
    );
    ui.mockInput.pressEnter();
    const frame = await ui.until('Approval needed · fake · "Edit"');
    expect(frame).toContain("Edit src/settings.tsx  +2 −0");
    expect(frame).toContain("  ◆ waiting for approval"); // the child's card (step 9)
    ui.mockInput.pressEnter(); // Yes
    expect(await ui.until('read: Task "Edit"')).toContain(
      'read: Task "Edit" on fake/default model finished: The toggle is in.',
    );
    await ui.done();
  });

  test("two approvals at once both reach the user, one after the other", async () => {
    const ui = await delegating();
    // Two review children run in parallel (two edit children would take turns in the folder, step 10).
    await ui.mockInput.typeText(
      'delegate:{"agent":"claude","title":"Touch","prompt":"touch probe.txt","mode":"review"};again',
    );
    ui.mockInput.pressEnter();
    expect(await ui.until("1 more waiting")).toContain(
      'Approval needed · Claude Code · "Touch" · 1 more waiting',
    );
    ui.mockInput.pressEnter();
    for (
      let i = 0;
      i < 100 && (await ui.frame()).includes("1 more waiting");
      i++
    )
      (await Bun.sleep(30), await ui.renderOnce());
    expect(await ui.frame()).toContain(
      'Approval needed · Claude Code · "Touch"',
    ); // the second child's
    ui.mockInput.pressEnter();
    for (
      let i = 0;
      i < 100 && (await ui.frame()).includes("Approval needed");
      i++
    )
      (await Bun.sleep(30), await ui.renderOnce());
    expect(await ui.frame()).not.toContain("Approval needed");
    await ui.done();
  });

  test("Esc in the parent rejects a child's shown approval; it does not cancel the child", async () => {
    const ui = await delegating({ permission: "supervised" });
    await ui.mockInput.typeText(
      'delegate:{"agent":"fake","title":"Edit","prompt":"edit the settings page","mode":"edit"}',
    );
    ui.mockInput.pressEnter();
    await ui.until('Approval needed · fake · "Edit"');
    ui.mockInput.pressEscape();
    expect(await ui.until('read: Task "Edit"')).toContain(
      'read: Task "Edit" on fake/default model finished: OK, I left the file as it was.',
    );
    await ui.done();
  });

  test("Esc in a running parent with a child's approval shown rejects the approval and keeps the parent's turn", async () => {
    const ui = await delegating();
    await ui.mockInput.typeText(
      'delegate:{"agent":"claude","title":"Touch","prompt":"touch probe.txt","mode":"review"};hold',
    );
    ui.mockInput.pressEnter();
    await ui.until('Approval needed · Claude Code · "Touch"');
    ui.mockInput.pressEscape();
    // The child's report is steered into the parent's turn, which still runs.
    expect(await ui.until('steered: Task "Touch"')).toContain(
      'steered: Task "Touch" on Claude Code/fake-a finished: I did not run it.',
    );
    await ui.done();
  });

  test("Esc in an idle parent cancels its running children; a cancelled child wakes no thread", async () => {
    const ui = await delegating();
    await ui.mockInput.typeText(
      'delegate:{"agent":"claude","title":"Hold","prompt":"wait","mode":"review"}',
    );
    ui.mockInput.pressEnter();
    await ui.until('"status":"running"');
    const taskId = /"taskId":"([0-9a-f-]+)"/.exec(await ui.frame())![1]!;
    expect(await ui.until("◐ running 0:0")).toContain("  ◐ running 0:0"); // the card's live state (step 9)
    ui.mockInput.pressEscape();
    await Bun.sleep(300);
    await ui.mockInput.typeText(`tool:task_status:{"taskId":"${taskId}"}`);
    ui.mockInput.pressEnter();
    expect(await ui.until('"status":"cancelled"')).toContain(
      `{"taskId":"${taskId}","status":"cancelled","result":"",`,
    );
    expect(await ui.frame()).not.toContain('read: Task "Hold"');
    expect(await ui.frame()).toContain("  ⊘ cancelled");
    await ui.done();
  });
});

// SPEC-providers step 5: the provider dialog opens from F2 › Providers and from F4 (the "Not signed in" error names F4).
describe("provider dialog", () => {
  const withAuth = (start = false, id = "fake", label = "Fake") => {
    let signedIn = start;
    const agent = Object.assign(createFakeAgent({ id, label, tickMs: 1 }), {
      auth: {
        methods: [{ id: "apiKey", label: "API key", kind: "key" as const }],
        status: async () => ({ installed: true, version: "9.9.9", signedIn }),
        signIn: async () => void (signedIn = true),
        signOut: async () => void (signedIn = false),
      },
    });
    return agent;
  };

  test("F4 opens the thread's agent; o turns it off and the setting is saved; Esc closes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "habi-providers-"));
    const settingsPath = join(dir, "settings.json");
    const { mockInput, renderOnce, captureCharFrame, renderer } =
      await testRender(
        <App agents={[withAuth()]} settingsPath={settingsPath} />,
        { width: 120, height: 32 },
      );
    await renderOnce();
    mockInput.pressKey("F4");
    (await Bun.sleep(30), await renderOnce());
    let frame = captureCharFrame();
    expect(frame).toContain("Fake  9.9.9");
    expect(frame).toContain("on ●");
    mockInput.pressKey("o");
    (await Bun.sleep(30), await renderOnce());
    expect(captureCharFrame()).toContain("off ○");
    expect((await Bun.file(settingsPath).json()).providers).toEqual([
      { id: "fake", enabled: false },
    ]);
    mockInput.pressEscape();
    (await Bun.sleep(60), await renderOnce());
    frame = captureCharFrame();
    expect(frame).not.toContain("Fake  9.9.9");
    expect(frame).toContain("agent off (/connect)"); // its open thread says so
    expect(frame).toContain("▸ Prompt"); // the keys are back with the main screen
    renderer.destroy();
  });

  test("d on an instance that has threads says so and keeps it", async () => {
    const settings = {
      ...defaultSettings,
      providers: [
        {
          id: "claude_dad",
          agent: "claude" as const,
          name: "Claude Dad",
          enabled: true,
        },
      ],
    };
    const s0 = sampleState(settings);
    const initialState = {
      ...s0,
      threads: s0.threads.map((t, i) =>
        i < 2 ? { ...t, agentId: "claude_dad" } : t,
      ),
    };
    const { mockInput, renderOnce, captureCharFrame, renderer } =
      await testRender(
        <RealApp
          agents={[withAuth()]}
          initialState={initialState}
          skillNames={noSkills}
        />,
        { width: 120, height: 32 },
      );
    const frame = async () => (
      await Bun.sleep(30),
      await renderOnce(),
      captureCharFrame()
    );
    await renderOnce();
    (mockInput.pressKey("F2"), await frame());
    (mockInput.pressArrow("down"), await frame());
    (mockInput.pressEnter(), await frame());
    for (const _ of agentCatalog) (mockInput.pressArrow("down"), await frame()); // one render per key: the cursor moves from the drawn row
    mockInput.pressKey("d");
    expect(await frame()).toContain(
      "claude_dad has 2 threads; delete them first, or turn it off.",
    );
    renderer.destroy();
  });

  test("while the dialog is open, typed keys do not reach the prompt below it", async () => {
    const { mockInput, renderOnce, captureCharFrame, renderer } =
      await testRender(<App agents={[withAuth()]} />, {
        width: 120,
        height: 32,
      });
    await renderOnce();
    mockInput.pressKey("F4");
    (await Bun.sleep(30), await renderOnce());
    await mockInput.typeText("rrr");
    mockInput.pressEscape();
    (await Bun.sleep(60), await renderOnce());
    expect(captureCharFrame()).not.toContain("rrr");
    await mockInput.typeText("xyz"); // the prompt has the keys again
    await renderOnce();
    expect(captureCharFrame()).toContain("xyz");
    renderer.destroy();
  });

  test("Add provider (step 8): a in Providers, a name, Ctrl+Enter: saved, made, and its sign-in opens; d deletes it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "habi-add-"));
    const settingsPath = join(dir, "settings.json");
    const made: string[] = [];
    const agents: Agent[] = [withAuth()];
    const makeAgent = (i: { id: string; name: string }) => {
      made.push(i.id);
      const agent = Object.assign(
        createFakeAgent({ id: i.id, label: i.name, tickMs: 1 }),
        { auth: withAuth().auth },
      );
      return Object.assign(agent, {
        dispose: () => void made.push(`disposed ${i.id}`),
      });
    };
    const { mockInput, renderOnce, captureCharFrame, renderer } =
      await testRender(
        <App
          agents={agents}
          makeAgent={makeAgent}
          settingsPath={settingsPath}
        />,
        { width: 120, height: 32, kittyKeyboard: true },
      );
    const frame = async () => (
      await Bun.sleep(30),
      await renderOnce(),
      captureCharFrame()
    );
    await renderOnce();
    (mockInput.pressKey("F2"), await frame());
    (mockInput.pressArrow("down"), await frame()); // General → Providers
    mockInput.pressKey("a");
    expect(await frame()).toContain("Add provider");
    (mockInput.pressEnter(), await frame()); // Claude
    await mockInput.typeText("Claude Dad"); // a "d" that must not delete a row behind the dialog
    (mockInput.pressTab(), await frame());
    await mockInput.typeText(join(dir, "claude_dad"));
    await frame(); // React has the typed text before the key that reads it
    mockInput.pressEnter({ ctrl: true });
    let shown = await frame();
    expect(shown).toContain("Claude Dad  9.9.9"); // its sign-in dialog
    expect(made).toEqual(["claude_dad"]);
    expect(agents.map((a) => a.id)).toEqual(["fake", "claude_dad"]);
    expect(existsSync(join(dir, "claude_dad"))).toBe(true); // the dialog made the folder
    expect((await Bun.file(settingsPath).json()).providers).toEqual([
      {
        id: "claude_dad",
        agent: "claude",
        name: "Claude Dad",
        configDir: join(dir, "claude_dad"),
        enabled: true,
      },
    ]);
    mockInput.pressEscape();
    await Bun.sleep(60);
    shown = await frame();
    expect(shown).toContain("Claude Dad"); // its row in Providers
    (mockInput.pressEnter(), await frame()); // into the rows; the cursor is on Claude Code
    mockInput.pressKey("d");
    expect(await frame()).toContain("A built-in agent cannot be deleted");
    for (const _ of agentCatalog) (mockInput.pressArrow("down"), await frame()); // past the built-in rows: Claude Dad
    mockInput.pressKey("d");
    expect(await frame()).toContain("Deleted claude_dad.");
    expect((await Bun.file(settingsPath).json()).providers).toEqual([]);
    expect(agents.map((a) => a.id)).toEqual(["fake"]);
    expect(made).toEqual(["claude_dad", "disposed claude_dad"]); // its process stops
    renderer.destroy();
  });

  test("the dialog sits in the middle over a dimmed screen", async () => {
    const { mockInput, renderOnce, captureCharFrame, captureSpans, renderer } =
      await testRender(<App agents={[withAuth()]} />, {
        width: 120,
        height: 32,
      });
    await renderOnce();
    // The sidebar's title on the top row: its text colour, which the backdrop darkens.
    const titleFg = () =>
      captureSpans().lines[0]!.spans.find((s) => s.text.includes("Threads"))!.fg
        .buffer;
    const before = titleFg();
    mockInput.pressKey("F4");
    (await Bun.sleep(30), await renderOnce());
    const lines = captureCharFrame().split("\n");
    const top = lines.findIndex((l) => l.includes("Fake  9.9.9"));
    const col = lines[top]!.indexOf("╭");
    const width = lines[top]!.lastIndexOf("╮") - col + 1;
    expect(Math.abs(col - (120 - width - col))).toBeLessThanOrEqual(1); // as much room left as right
    const bottom = lines.findIndex((l, i) => i > top && l.includes("╰"));
    expect(Math.abs(top - (32 - 1 - bottom))).toBeLessThanOrEqual(1); // as much room above as below
    const after = titleFg();
    const light = (c: ArrayLike<number>) => c[0]! + c[1]! + c[2]!;
    expect(light(after)).toBeLessThan(light(before) * 0.5); // the screen behind is darker, still readable
    renderer.destroy();
  });

  test("F2 › Providers rows show each agent's sign-in: signed in, then off", async () => {
    const { mockInput, renderOnce, captureCharFrame, renderer } =
      await testRender(
        <App agents={[withAuth(true, "claude", "Claude Code")]} />,
        { width: 120, height: 32 },
      );
    const frame = async () => (
      await Bun.sleep(30),
      await renderOnce(),
      captureCharFrame()
    );
    await renderOnce();
    (mockInput.pressKey("F2"), await frame());
    mockInput.pressArrow("down");
    const row = (f: string) =>
      f.split("\n").find((l) => / Claude Code /.test(l)) ?? "";
    expect(row(await frame())).toContain("● signed in");
    (mockInput.pressEnter(), await frame()); // into the rows: Claude Code is first
    (mockInput.pressEnter(), await frame()); // its dialog
    (mockInput.pressKey("o"), await frame());
    mockInput.pressEscape();
    await Bun.sleep(60);
    expect(row(await frame())).toContain("○ off");
    renderer.destroy();
  });

  test("F2 › Providers: Enter on an agent's row opens its dialog; keys go to the dialog, not to settings", async () => {
    const { mockInput, renderOnce, captureCharFrame, renderer } =
      await testRender(
        <App agents={[withAuth(false, "claude", "Claude Code")]} />,
        { width: 120, height: 32 },
      );
    await renderOnce();
    mockInput.pressKey("F2");
    await renderOnce();
    mockInput.pressArrow("down"); // General → Providers
    await renderOnce();
    mockInput.pressEnter(); // into the options: Claude Code is first
    await renderOnce();
    mockInput.pressEnter();
    (await Bun.sleep(30), await renderOnce());
    expect(captureCharFrame()).toContain("Claude Code  9.9.9");
    mockInput.pressKey("F2"); // ignored while the dialog is open
    await renderOnce();
    expect(captureCharFrame()).toContain("Settings / Providers");
    renderer.destroy();
  });
});

test("a click on a link in an agent reply opens it (⌘click comes as a plain click); a drag and a non-web link do not (SPEC-phase2 step 24)", async () => {
  const s = sampleState();
  const text =
    "Read [the docs](https://opentui.dev/docs) or [mail](mailto:a@b.c) now.";
  const t1 = {
    ...s.threads[0]!,
    messages: [
      ...s.threads[0]!.messages,
      { role: "agent" as const, text, streaming: false, at: 0 },
    ],
  };
  const opened: string[] = [];
  const { mockMouse, renderOnce, captureCharFrame, renderer } =
    await testRender(
      <RealApp
        initialState={{ ...s, threads: [t1, ...s.threads.slice(1)] }}
        openUrl={(u) => opened.push(u)}
        skillNames={noSkills}
      />,
      { width: 120, height: 40 },
    );
  // A terminal with hyperlinks, whatever terminal runs the tests: without them the reply shows each link's URL.
  renderer.emit(
    "capabilities",
    setRendererCapabilities(renderer, { hyperlinks: true }),
  );
  await renderOnce();
  const lines = captureCharFrame().split("\n");
  const y = lines.findIndex((l) => l.includes("Read the docs or mail now."));
  expect(y).toBeGreaterThan(-1);
  const docs = lines[y]!.indexOf("the docs") + 2;
  const mail = lines[y]!.indexOf("mail now") + 1;
  await mockMouse.drag(docs, y, docs + 4, y);
  await mockMouse.click(docs, y, MouseButtons.RIGHT);
  await mockMouse.click(mail, y);
  await renderOnce();
  expect(opened).toEqual([]);
  await mockMouse.click(docs, y);
  await mockMouse.click(docs, y, undefined, { modifiers: { ctrl: true } });
  await renderOnce();
  expect(opened).toEqual(Array(2).fill("https://opentui.dev/docs"));
  renderer.destroy();
});

test("the first character of a prompt gets the session ready; a turn that waits for it says so", async () => {
  const opened: string[] = [];
  let emit!: (event: AgentEvent) => void;
  const agent: Agent = {
    ...createFakeAgent(),
    open: async (request) => void opened.push(request.threadId),
    prompt: (_request, send) => ((emit = send), new Promise<void>(() => {})),
  };
  const ui = await testRender(<App agents={[agent]} />, {
    width: 120,
    height: 40,
  });
  await ui.renderOnce();
  await Bun.sleep(30);
  expect(opened).toEqual([]); // a look at a thread with a history
  await ui.mockInput.typeText("go on");
  await Bun.sleep(30);
  expect(opened).toEqual(["t1"]);
  ui.mockInput.pressEnter();
  await Bun.sleep(60);
  emit({ type: "resuming", on: true });
  await shows(ui, "Resuming session…");
  emit({ type: "resuming", on: false });
  await Bun.sleep(60);
  await ui.renderOnce();
  expect(ui.captureCharFrame()).not.toContain("Resuming session…");
  ui.renderer.destroy();
});

test("/goal: a mark on the prompt and a line above the composer, until the goal's turn ends or it is cleared", async () => {
  let emit!: (event: AgentEvent) => void;
  let finish!: () => void;
  const asked: (boolean | undefined)[] = [];
  const agent: Agent = {
    ...createFakeAgent(),
    commands: [{ name: "goal", description: "Set a goal" }],
    prompt: (request, send) => (
      asked.push(request.goal),
      (emit = send),
      new Promise<void>((done) => (finish = done))
    ),
  };
  const ui = await testRender(<App agents={[agent]} />, {
    width: 120,
    height: 40,
  });
  const say = async (text: string) => {
    const before = asked.length;
    await ui.mockInput.typeText(text);
    await ui.renderOnce();
    ui.mockInput.pressEnter();
    for (let i = 0; i < 100 && asked.length === before; i++)
      await Bun.sleep(10);
    expect(asked).toHaveLength(before + 1);
  };
  const end = async (reason: "end" | "cancelled") => {
    emit({ type: "done", reason });
    finish();
    await Bun.sleep(80);
    await ui.renderOnce();
    return ui.captureCharFrame();
  };
  await ui.renderOnce();

  await say("/goal all tests pass");
  const frame = await shows(ui, "Goal all tests pass · 0:0");
  expect(frame).toMatch(/┃ Goal\s/); // the mark on the prompt
  expect(await end("cancelled")).toContain(
    "Goal all tests pass · stopped, your next prompt goes on with it",
  );
  await say("go on");
  expect(await end("end")).not.toContain("Goal all tests pass");

  await say("/goal ship it");
  expect(await end("cancelled")).toContain("Goal ship it · stopped");
  await say("/goal clear");
  expect(await end("end")).not.toContain("Goal ship it");
  expect(asked).toEqual([true, true, true, false]);
  ui.renderer.destroy();
});

test("an agent's questionnaire shows in place of the composer; the picks reach the agent (SPEC-phase2 step 14)", async () => {
  const mock = createFakeAgent({ tickMs: 1 });
  const got: unknown[][] = [];
  let finish!: () => void;
  const request = {
    id: "approval-9",
    toolCallId: "q1",
    title: "Which stack?",
    options: [
      { id: "accept", label: "Send", kind: "allow" as const },
      { id: "decline", label: "Skip", kind: "reject" as const },
    ],
    form: [
      {
        key: "question_0",
        kind: "single" as const,
        title: "Stack",
        options: [
          { value: "Bun", label: "Bun" },
          { value: "Node", label: "Node" },
        ],
      },
    ],
  };
  const agent = {
    ...mock,
    prompt: (
      _r: Parameters<typeof mock.prompt>[0],
      emit: Parameters<typeof mock.prompt>[1],
    ) => (
      emit({ type: "approval-request", request }),
      new Promise<void>((done) => (finish = done))
    ),
    respond: (...args: unknown[]) => (got.push(args), finish()),
  };
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App agents={[agent]} />, { width: 120, height: 40 });
  await renderOnce();
  await mockInput.typeText("pick one");
  await renderOnce();
  mockInput.pressEnter();
  await shows({ mockInput, renderOnce, captureCharFrame }, "( ) Node");
  for (const key of ["down", "enter", "enter"] as const) {
    key === "down" ? mockInput.pressArrow("down") : mockInput.pressEnter();
    await Bun.sleep(30);
    await renderOnce();
  }
  expect(got).toEqual([
    [expect.any(String), "approval-9", "accept", { question_0: "Node" }],
  ]);
  renderer.destroy();
});

test("Ctrl+C with no agent at work quits at once (SPEC-phase2 step 20)", async () => {
  const s = sampleState();
  const idle = {
    ...s,
    threads: s.threads.map((t) => ({
      ...t,
      status: "idle" as const,
      approval: null,
    })),
  };
  const agent = createFakeAgent({ tickMs: 1 });
  let disposed = 0;
  agent.dispose = async () => void disposed++;
  const { mockInput, renderOnce, renderer } = await testRender(
    <RealApp agents={[agent]} initialState={idle} skillNames={noSkills} />,
    { width: 120, height: 32, exitOnCtrlC: false },
  );
  await renderOnce();
  mockInput.pressKey("c", { ctrl: true });
  await Bun.sleep(20);
  expect(disposed).toBe(1);
  expect(renderer.isDestroyed).toBe(true);
});

test("Ctrl+L lists every agent's models; a pick from another agent switches the thread, and its next prompt gets the handoff (SPEC-phase2 step 25)", async () => {
  const s = sampleState();
  const idle = {
    ...s,
    threads: s.threads.map((t) => ({
      ...t,
      status: "idle" as const,
      approval: null,
    })),
  };
  const codex = createFakeAgent({ id: "codex", label: "Codex", tickMs: 1 });
  const got: { text: string; context?: string; sessionId?: string }[] = [];
  const agents = [
    createFakeAgent({ tickMs: 1 }),
    {
      ...codex,
      models: [],
      prompt: (
        r: Parameters<typeof codex.prompt>[0],
        e: Parameters<typeof codex.prompt>[1],
      ) => (
        got.push({ text: r.text, context: r.context, sessionId: r.sessionId }),
        codex.prompt(r, e)
      ),
    },
  ];
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(
      <RealApp agents={agents} initialState={idle} skillNames={noSkills} />,
      { width: 120, height: 32 },
    );
  await renderOnce();
  mockInput.pressKey("l", { ctrl: true });
  await renderOnce();
  expect(captureCharFrame()).toContain("Fake Deep");
  expect(captureCharFrame()).toMatch(/Codex +│[^\n]*\n[^\n]*default model/);
  for (let i = 0; i < 3; i++)
    (mockInput.pressArrow("down"), await renderOnce());
  mockInput.pressEnter();
  await Bun.sleep(30);
  await renderOnce();
  expect(captureCharFrame()).toContain("Switched agent: Fake -> Codex");
  await mockInput.typeText("go on");
  await renderOnce();
  mockInput.pressEnter();
  await eventually(() => got.length > 0);
  expect(got).toHaveLength(1);
  expect(got[0]!.text).toBe("go on");
  expect(got[0]!.sessionId).toBeUndefined();
  expect(got[0]!.context).toStartWith(
    "<chat-history-summary>\nChat history from this habi conversation before switching from Fake to Codex.",
  );
  expect(got[0]!.context).toContain("[Switched agent: Fake -> Codex]");
  renderer.destroy();
});

test("Ctrl+L says how to switch agents, when to wait, and what to do when there is no other", async () => {
  const s = sampleState();
  const two = [
    createFakeAgent({ tickMs: 1 }),
    createFakeAgent({ id: "codex", label: "Codex", tickMs: 1 }),
  ];
  for (const [status, agents, text] of [
    ["idle", two, "Pick a model under another agent to switch this thread."],
    ["running", two, "Switch agents after the current turn ends."],
    ["idle", two.slice(0, 1), "Install or enable another agent in Settings"],
  ] as const) {
    const ui = await testRender(
      <RealApp
        agents={[...agents]}
        initialState={{
          ...s,
          threads: s.threads.map((t) => ({ ...t, status, approval: null })),
        }}
        skillNames={noSkills}
      />,
      { width: 80, height: 24 },
    );
    await ui.renderOnce();
    ui.mockInput.pressKey("l", { ctrl: true });
    await ui.renderOnce();
    const frame = ui.captureCharFrame();
    expect(frame).toContain("Agent and model");
    expect(frame.replace(/[\s│┃]+/g, " ")).toContain(text);
    expect(frame).toContain("Search models…");
    expect(frame).toContain("(now)");
    if (process.env.SHOW) console.log(frame);
    ui.renderer.destroy();
  }
});

test("files that another thread changed too show above the prompt, in Full access and at 80 columns", async () => {
  const s = sampleState();
  const threads = s.threads.map((t) => ({
    ...t,
    ...{ status: "idle" as const, approval: null, permission: "full" as const },
  }));
  const [mine, other] = threads;
  const ui = await testRender(
    <App
      initialState={{
        ...s,
        threads,
        activeThreadId: mine!.id,
        overlapWarnings: {
          [mine!.id]: {
            rows: [{ path: "src/export.ts", threadId: other!.id }],
            moreFiles: 2,
          },
        },
      }}
    />,
    { width: 80, height: 24 },
  );
  await ui.renderOnce();
  const lines = ui.captureCharFrame().split("\n");
  const at = lines.findIndex((l) =>
    l.includes(`Shared checkout: src/export.ts changed by "${other!.title}"`),
  );
  expect(at).toBeGreaterThan(0);
  expect(lines[at + 1]).toContain("+2 more files");
  expect(lines.findIndex((l) => l.includes("Prompt"))).toBeGreaterThan(at);
  ui.renderer.destroy();
});

test("@ lists the project's files; typing filters; Tab puts @path in the prompt (SPEC-phase2 step 17)", async () => {
  let asked = "";
  const files = async (cwd: string) => (
    (asked = cwd),
    ["src/app.tsx", "src/state/store.tsx", "README.md"]
  );
  const ui = await testRender(<App files={files} />, {
    width: 120,
    height: 40,
  });
  const show = async () => (
    await Bun.sleep(20),
    await ui.renderOnce(),
    ui.captureCharFrame()
  );
  await ui.mockInput.typeText("look at @");
  let frame = await show();
  for (const text of ["@src/app.tsx", "@README.md", "3 of 3"])
    expect(frame).toContain(text);
  expect(asked).not.toBe("");
  await ui.mockInput.typeText("sto");
  frame = await show();
  expect(frame).not.toContain("@README.md");
  ui.mockInput.pressTab();
  await show();
  await ui.mockInput.typeText("please");
  expect(await show()).toContain("❯ look at @src/state/store.tsx please"); // in the prompt box
  ui.renderer.destroy();
});

test("a paste of 32 KiB or more becomes an attachment, not prompt text; it goes with the prompt (SPEC-phase2 step 19)", async () => {
  const mock = createFakeAgent({ tickMs: 1 });
  const sent: { text: string; images?: unknown[] }[] = [];
  const agents = [
    {
      ...mock,
      prompt: (
        r: Parameters<typeof mock.prompt>[0],
        e: Parameters<typeof mock.prompt>[1],
      ) => (sent.push({ text: r.text, images: r.images }), mock.prompt(r, e)),
    },
  ];
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App agents={agents} />, { width: 120, height: 40 });
  await renderOnce();
  const big = "line of log output\n".repeat(2000); // 38 KB
  await mockInput.pasteBracketedText(big);
  await Bun.sleep(30);
  await renderOnce();
  expect(captureCharFrame()).toContain("▤ pasted text 1 · 38 KB");
  expect(captureCharFrame()).not.toContain("line of log output");
  const small = `small paste stays text ${"x".repeat(100)}`; // over 32 bytes, under 32 KiB
  await mockInput.pasteBracketedText(small);
  await renderOnce();
  expect(captureCharFrame()).toContain("x".repeat(40)); // in the prompt box, as text
  mockInput.pressEnter();
  await eventually(() => sent.length > 0);
  await renderOnce();
  expect(sent).toEqual([
    { text: small, images: [{ name: "pasted text 1", text: big }] },
  ]);
  expect(captureCharFrame()).toContain("▤ pasted text 1 · 38 KB"); // in the transcript too
  renderer.destroy();
});

test("F5 opens the command palette: every action with its key; typing filters; Enter runs it (SPEC-phase2 step 23)", async () => {
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, { width: 120, height: 40 });
  const show = async () => (
    await Bun.sleep(20),
    await renderOnce(),
    captureCharFrame()
  );
  await renderOnce();
  mockInput.pressKey("F5");
  let frame = await show();
  for (const text of [
    "Command palette",
    "new thread",
    "Ctrl+N",
    "settings",
    "/config",
    "plan mode",
  ])
    expect(frame).toContain(text);
  await mockInput.typeText("sett");
  frame = await show();
  expect(frame).not.toContain("new thread");
  mockInput.pressEnter();
  frame = await show();
  expect(frame).toContain("Settings");
  expect(frame).not.toContain("Command palette");
  renderer.destroy();
});

test("x on an empty thread deletes it at once; u brings it back within 5 s (SPEC-phase2 step 21)", async () => {
  const s = sampleState();
  const empty = {
    ...s.threads[0]!,
    id: "e1",
    title: "scratch thread",
    messages: [],
    status: "idle" as const,
    approval: null,
    groupId: null,
  };
  const initial = {
    ...s,
    threads: [...s.threads, empty],
    activeThreadId: "e1",
    sidebarCursor: { kind: "thread" as const, threadId: "e1" },
    focus: "sidebar" as const,
  };
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<RealApp initialState={initial} skillNames={noSkills} />, {
      width: 120,
      height: 32,
    });
  const show = async () => (
    await Bun.sleep(20),
    await renderOnce(),
    captureCharFrame()
  );
  await renderOnce();
  expect(captureCharFrame()).toContain("scratch thread");
  mockInput.pressKey("x");
  let frame = await show();
  expect(frame).not.toContain("scratch thread ");
  expect(frame).not.toContain("Keep"); // no confirmation screen (its choices are Keep and Delete)
  expect(frame).toContain('Deleted "scratch thread" · u undo');
  mockInput.pressKey("u");
  frame = await show();
  expect(frame).toContain("scratch thread");
  expect(frame).not.toContain("u undo");
  renderer.destroy();
});

test("x on a group deletes it with an undo; u puts the group and its threads back (SPEC-phase2 step 21)", async () => {
  const s = sampleState();
  const auth = s.groups.find((g) => g.name === "auth")!;
  const initial = {
    ...s,
    sidebarCursor: { kind: "group" as const, groupId: auth.id },
    focus: "sidebar" as const,
  };
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<RealApp initialState={initial} skillNames={noSkills} />, {
      width: 120,
      height: 32,
    });
  const show = async () => (
    await Bun.sleep(20),
    await renderOnce(),
    captureCharFrame()
  );
  await renderOnce();
  mockInput.pressKey("x");
  let frame = await show();
  expect(frame).not.toContain("▾ auth  1");
  expect(frame).toContain('Deleted group "auth" · u undo');
  mockInput.pressKey("u");
  frame = await show();
  expect(frame).toContain("▾ auth  1");
  renderer.destroy();
});

test("p pins a thread to the top of its group, with ▴; p again unpins (SPEC-phase2 step 22)", async () => {
  const s = sampleState();
  const second = s.threads.find((t) => t.title === "add dark mode")!;
  const initial = {
    ...s,
    sidebarCursor: { kind: "thread" as const, threadId: second.id },
    focus: "sidebar" as const,
  };
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<RealApp initialState={initial} skillNames={noSkills} />, {
      width: 120,
      height: 32,
    });
  const show = async () => (
    await Bun.sleep(20),
    await renderOnce(),
    captureCharFrame()
  );
  // The sidebar rows' lines (skip the header rows at the top).
  const order = (frame: string) => {
    const lines = frame.split("\n").slice(2);
    return (
      lines.findIndex((l) => l.includes(" add dark mode")) <
      lines.findIndex((l) => l.includes(" design demo "))
    );
  };
  let frame = await show();
  expect(order(frame)).toBe(false);
  mockInput.pressKey("p");
  frame = await show();
  expect(order(frame)).toBe(true);
  expect(frame).toContain("add dark mode ▴");
  mockInput.pressKey("p");
  frame = await show();
  expect(order(frame)).toBe(false);
  renderer.destroy();
});

test("the composer bottom border shows the context window; the status bar shows cost and the account's limits (SPEC-phase2 steps 16 & 28)", async () => {
  const s = sampleState();
  const t1 = {
    ...s.threads[0]!,
    usage: { used: 50_000, size: 200_000, cost: 0.42 },
  };
  const agent = Object.assign(createFakeAgent({ tickMs: 1 }), {
    limits: [
      {
        label: "5-hour limit",
        pool: "plan",
        window: "PT5H",
        usedPercent: 62,
        resetsAt: new Date(Date.now() + 90 * 60_000).toISOString(),
      },
      { label: "Weekly limit", pool: "plan", window: "P7D", usedPercent: 85 },
    ],
  });
  const { renderOnce, captureCharFrame, captureSpans, resize, renderer } =
    await testRender(
      <RealApp
        agents={[agent]}
        initialState={{ ...s, threads: [t1, ...s.threads.slice(1)] }}
        skillNames={noSkills}
      />,
      { width: 160, height: 32 },
    );
  await renderOnce();
  const frame = captureCharFrame();
  const lines = frame.trimEnd().split("\n");
  const last = lines.at(-1)!;
  const composerBottom = lines.at(-2)!;
  expect(composerBottom).toContain("context 25% · 50k / 200k");
  expect(last).not.toContain("ctx ");
  expect(last).toContain("$0.42");
  expect(last).toContain("5h 62% (1h 30m) · week 85% · default model");
  const spans = captureSpans().lines.at(-1)!.spans;
  const fg = (text: string) =>
    spans.find((s) => s.text.includes(text))!.fg.toInts();
  expect(fg("week 85%")).not.toEqual(fg("5h 62%")); // from 80% in the warning colour
  resize(100, 32);
  await renderOnce();
  const narrow = captureCharFrame().trimEnd().split("\n").at(-1)!;
  expect(narrow).toContain("$0.42 · 5h 62% · week 85% · default model");
  renderer.destroy();
});

test("Ctrl+B collapses and restores the sidebar on wide terminals, skips it on Tab, moves focus to transcript when hidden, and saves to settings (SPEC-phase2 step 26)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "habi-sidebar-"));
  const path = join(dir, "settings.json");
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App settingsPath={path} />, { width: 120, height: 28 });
  await renderOnce();
  expect(captureCharFrame()).toContain("Threads");

  // Focus sidebar, then Ctrl+B collapses it and moves focus to transcript.
  mockInput.pressTab();
  await renderOnce();
  expect(captureCharFrame()).toContain("▸ Threads");

  mockInput.pressKey("b", { ctrl: true });
  await Bun.sleep(30);
  await renderOnce();
  let frame = captureCharFrame();
  expect(frame).not.toContain("▸ Threads");
  expect(frame).toContain("▸ design demo");
  expect(frame).toContain("^B sidebar");

  // Tab skips the hidden sidebar and goes straight back to prompt, then transcript.
  mockInput.pressTab();
  await renderOnce();
  expect(captureCharFrame()).toContain("▸ Prompt");
  mockInput.pressTab();
  await renderOnce();
  expect(captureCharFrame()).toContain("▸ design demo");

  // Saved in settings.json as sidebarOpen: false.
  await Bun.sleep(50);
  expect((await Bun.file(path).json()).sidebarOpen).toBe(false);

  // Ctrl+B brings it back.
  mockInput.pressKey("b", { ctrl: true });
  await Bun.sleep(50);
  await renderOnce();
  expect(captureCharFrame()).toContain("Threads");
  expect((await Bun.file(path).json()).sidebarOpen).toBe(true);
  renderer.destroy();
});

test("clicking the waiting fleet counter in the status bar jumps straight to the thread waiting for approval", async () => {
  const { mockMouse, renderOnce, captureCharFrame, renderer } =
    await testRender(<App />, {
      width: 120,
      height: 28,
      useMouse: true,
      autoFocus: false,
    });
  await renderOnce();
  expect(captureCharFrame()).toContain(
    `design demo · fake · ${basename(process.cwd())}`,
  );
  const lines = captureCharFrame().trimEnd().split("\n");
  const y = lines.length - 1;
  const x = lines[y]!.indexOf("◆ 1 waiting") + 2;
  await mockMouse.click(x, y);
  await renderOnce();
  expect(captureCharFrame()).toContain(
    `add dark mode · fake · ${basename(process.cwd())}`,
  );
  expect(captureCharFrame()).toContain("◆ Approval needed");
  renderer.destroy();
});

test("with several waiting, the fleet counter lists them by name; a pick opens it without answering its approval", async () => {
  const s = sampleState();
  const waiting = s.threads.find((t) => t.status === "waiting")!;
  const child = {
    ...waiting,
    id: "child",
    title: "Review UI",
    parentId: s.threads[0]!.id,
    groupId: null,
  };
  const { mockMouse, mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(
      <RealApp
        initialState={{ ...s, threads: [...s.threads, child] }}
        skillNames={noSkills}
      />,
      { width: 120, height: 28, useMouse: true, autoFocus: false },
    );
  const openList = async () => {
    await renderOnce();
    const lines = captureCharFrame().trimEnd().split("\n");
    const y = lines.length - 1;
    await mockMouse.click(lines[y]!.indexOf("◆ 2 waiting") + 2, y);
    await renderOnce();
    return captureCharFrame();
  };
  const frame = await openList();
  expect(frame).toContain("Waiting for you");
  expect(frame).toMatch(/add dark mode · \S+/);
  expect(frame).toContain("Review UI · subagent of design demo");

  mockInput.pressArrow("down");
  await renderOnce();
  mockInput.pressEnter();
  await Bun.sleep(50);
  await renderOnce();
  let after = captureCharFrame();
  expect(after).not.toContain("Waiting for you");
  expect(after).toContain("Approval needed");
  expect(after).toContain("◆ 2 waiting"); // the Enter did not answer it

  // From a thread whose own approval is on screen: Enter still only picks.
  after = await openList();
  expect(after).toContain("Review UI · subagent of design demo  (now)");
  mockInput.pressArrow("up");
  await renderOnce();
  mockInput.pressEnter();
  await Bun.sleep(50);
  await renderOnce();
  expect(captureCharFrame()).toContain(`add dark mode · fake · `);
  expect(captureCharFrame()).toContain("◆ 2 waiting");
  await openList();
  mockInput.pressEscape();
  await Bun.sleep(50);
  await renderOnce();
  expect(captureCharFrame()).not.toContain("Waiting for you");
  expect(captureCharFrame()).toContain("◆ 2 waiting"); // nor did Esc reject it
  renderer.destroy();
});

test("a newer habi shows in the status bar, and on a first start with the running version", async () => {
  const { renderOnce, captureCharFrame, renderer } = await testRender(
    <RealApp
      initialState={sampleState()}
      skillNames={noSkills}
      checkUpdate={async () => "9.9.9"}
    />,
    { width: 120, height: 28 },
  );
  await renderOnce();
  await Bun.sleep(20);
  await renderOnce();
  expect(captureCharFrame().trimEnd().split("\n").at(-1)).toContain(
    "habi 9.9.9 is out · run habi update",
  );
  renderer.destroy();

  const first = await testRender(
    <RealApp
      skillNames={noSkills}
      version="1.0.0 main@abc1234"
      checkUpdate={async () => "9.9.9"}
    />,
    { width: 120, height: 28 },
  );
  await first.renderOnce();
  await Bun.sleep(20);
  await first.renderOnce();
  expect(first.captureCharFrame()).toContain("1.0.0 main@abc1234");
  expect(first.captureCharFrame()).toContain("habi 9.9.9 is out");
  first.renderer.destroy();
});

test("status bar hides running and waiting counters when their count is 0", async () => {
  const s = sampleState();
  const idleThreads = s.threads.map((t) => ({
    ...t,
    status: "idle" as const,
    approval: null,
  }));
  const { renderOnce, captureCharFrame, renderer } = await testRender(
    <RealApp
      initialState={{ ...s, threads: idleThreads }}
      skillNames={noSkills}
    />,
    { width: 120, height: 28 },
  );
  await renderOnce();
  const last = captureCharFrame().trimEnd().split("\n").at(-1)!;
  expect(last).not.toContain("running");
  expect(last).not.toContain("waiting");
  expect(last).not.toContain("◐");
  expect(last).not.toContain("◆");
  renderer.destroy();
});

test("user prompts render as elevated surface cards and agent replies use the ● marker; child threads label their opening Task prompt", async () => {
  const s = sampleState();
  const child = {
    ...s.threads[0]!,
    id: "c-ui",
    parentId: "t1",
    title: "Audit auth",
    task: {
      title: "Audit auth",
      mode: "review" as const,
      status: "done" as const,
      result: "ok",
    },
    messages: [
      { role: "user" as const, text: "Check auth edge cases", at: Date.now() },
      {
        role: "agent" as const,
        text: "All edge cases look good.",
        streaming: false,
        at: Date.now(),
      },
    ],
  };
  const { renderOnce, captureCharFrame, captureSpans, renderer } =
    await testRender(
      <RealApp
        initialState={{
          ...s,
          activeThreadId: "c-ui",
          threads: [...s.threads, child],
        }}
        skillNames={noSkills}
      />,
      { width: 120, height: 28 },
    );
  await renderOnce();
  const frame = captureCharFrame();
  expect(frame).toContain("┃ Task");
  expect(frame).toContain("┃ Check auth edge cases");
  expect(frame).toContain("● All edge cases look good.");
  const lines = captureSpans().lines;
  const promptRow = frame
    .split("\n")
    .findIndex((l) => l.includes("Check auth edge cases"));
  const replyRow = frame
    .split("\n")
    .findIndex((l) => l.includes("All edge cases look good."));
  const hasRaisedBg = (row: number) =>
    lines[row]!.spans.slice(-3).some(
      // the transcript, not the sidebar
      (sp) => sp.bg.a > 0 && (sp.bg.r > 0 || sp.bg.g > 0 || sp.bg.b > 0),
    );
  expect(hasRaisedBg(promptRow)).toBe(true);
  expect(hasRaisedBg(replyRow)).toBe(false);
  renderer.destroy();
});

test("/theme opens the live theme picker with 10 presets; Enter saves to settings.json and Esc reverts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "habi-theme-"));
  const path = join(dir, "settings.json");
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App settingsPath={path} />, { width: 120, height: 28 });
  const show = async () => (
    await Bun.sleep(20),
    await renderOnce(),
    captureCharFrame()
  );
  await renderOnce();

  await mockInput.typeText("/theme");
  mockInput.pressEnter();
  let frame = await show();
  for (const name of [
    "Auto (terminal)",
    "Catppuccin Mocha",
    "Tokyo Night",
    "Vesper",
    "Gruvbox Dark",
    "Dracula",
    "Nord",
    "Rosé Pine",
    "Kanagawa",
    "One Dark",
    "Catppuccin Latte",
  ]) {
    expect(frame).toContain(name);
  }

  // Move down to Catppuccin Mocha and press Esc: nothing saved, picker closes.
  mockInput.pressArrow("down");
  await show();
  mockInput.pressEscape();
  await Bun.sleep(50);
  frame = await show();
  expect(frame).not.toContain("↑↓ preview");
  expect(await Bun.file(path).exists()).toBe(false);

  // Open /theme again, move down twice (Tokyo Night), press Enter: saved!
  await mockInput.typeText("/theme");
  mockInput.pressEnter();
  await show();
  mockInput.pressArrow("down");
  mockInput.pressArrow("down");
  await show();
  mockInput.pressEnter();
  await Bun.sleep(50);
  frame = await show();
  expect(frame).not.toContain("↑↓ preview");
  expect((await Bun.file(path).json()).theme).toBe("tokyonight");
  renderer.destroy();
});

test("/effort opens the effort picker; a pick sets the thread's effort, shown after the model, and goes with the next prompt (SPEC-phase2 step 18)", async () => {
  const mock = createFakeAgent({ tickMs: 1 });
  const sent: (string | undefined)[] = [];
  const agent = {
    ...mock,
    efforts: [
      { id: "low", name: "Low" },
      { id: "high", name: "High" },
    ],
    prompt: (
      r: Parameters<typeof mock.prompt>[0],
      e: Parameters<typeof mock.prompt>[1],
    ) => (sent.push(r.effort), mock.prompt(r, e)),
  };
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App agents={[agent]} />, { width: 140, height: 32 });
  const show = async () => (
    await Bun.sleep(30),
    await renderOnce(),
    captureCharFrame()
  );
  await renderOnce();
  await mockInput.typeText("/effort");
  mockInput.pressEnter();
  let frame = await show();
  expect(frame).toContain("Effort for");
  expect(frame).toContain("High");
  mockInput.pressArrow("down");
  await show();
  mockInput.pressEnter();
  frame = await show();
  expect(frame).not.toContain("Effort for");
  expect(frame.trimEnd().split("\n").at(-1)).toContain("default model · High");
  await mockInput.typeText("hello");
  mockInput.pressEnter();
  await eventually(() => sent.length > 0);
  expect(sent).toEqual(["high"]);
  renderer.destroy();
});

test("/resume lists the agent's earlier sessions of the folder; a pick opens one in a new thread with its history (SPEC-phase2 step 13)", async () => {
  const mock = createFakeAgent({ tickMs: 1 });
  const loaded: (string | undefined)[] = [];
  const agent = {
    ...mock,
    listSessions: async () => [
      {
        sessionId: "old-1",
        title: "fix the build",
        updatedAt: "2026-12-19T10:00:00Z",
      },
      { sessionId: "old-2" },
    ],
    load: async (r: { sessionId?: string }, emit: (e: AgentEvent) => void) => {
      loaded.push(r.sessionId);
      emit({ type: "user", text: "why does the build fail?" });
      emit({ type: "text", delta: "A missing import." });
    },
  };
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App agents={[agent]} />, { width: 140, height: 32 });
  const show = async () => (
    await Bun.sleep(30),
    await renderOnce(),
    captureCharFrame()
  );
  await renderOnce();
  await mockInput.typeText("/resume");
  mockInput.pressEnter();
  let frame = await show();
  expect(frame).toContain("Earlier sessions");
  expect(frame).toContain("fix the build");
  expect(frame).toContain("Untitled session");
  mockInput.pressEnter();
  frame = await show();
  expect(loaded).toEqual(["old-1"]);
  expect(frame).toContain("why does the build fail?");
  expect(frame).toContain("A missing import.");
  expect(frame).toContain("fix the build"); // the new thread's title
  renderer.destroy();
});

test("Ctrl+L opens the model picker as a dialog over the thread, as the provider dialog; typing does not reach the prompt", async () => {
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App agents={[createFakeAgent({ tickMs: 1 })]} />, {
      width: 120,
      height: 32,
    });
  await renderOnce();
  mockInput.pressKey("l", { ctrl: true });
  await renderOnce();
  const frame = captureCharFrame();
  expect(frame).toContain("Fake Deep");
  expect(frame).toContain("Prompt"); // the main screen stays behind the dialog
  expect(frame).toContain("╭"); // the dialog's rounded border
  await mockInput.typeText("zz");
  mockInput.pressEscape();
  await Bun.sleep(30);
  await renderOnce();
  expect(captureCharFrame()).not.toContain("Fake Deep");
  expect(captureCharFrame()).not.toContain("zz");
  renderer.destroy();
});

test("Ctrl+L groups OpenCode's models by provider and starts with the models the threads used last", async () => {
  const s = sampleState();
  const model = (provider: string, name: string) => ({
    id: `${provider}/${name}`.toLowerCase(),
    name: `${provider} / ${name}`,
  });
  const agents = [
    {
      ...createFakeAgent({ id: "opencode", label: "OpenCode", tickMs: 1 }),
      models: [
        model("Anthropic", "Opus"),
        model("Go", "Kimi"),
        model("Anthropic", "Haiku"),
        model("Go", "Glm"),
      ],
    },
  ];
  const used = ["anthropic/opus", "go/kimi", "go/glm", "gone/model"];
  const threads = used.map((id, i) => ({
    ...s.threads[0]!,
    id: `t${i}`,
    agentId: "opencode" as const,
    model: id,
    status: "idle" as const,
    approval: null,
    messages: [{ role: "user" as const, text: "hi", at: i }],
  }));
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(
      <RealApp
        agents={agents}
        initialState={{
          ...s,
          threads,
          activeThreadId: "t0",
          focus: "prompt" as const,
        }}
        skillNames={noSkills}
      />,
      { width: 120, height: 40 },
    );
  await renderOnce();
  mockInput.pressKey("l", { ctrl: true });
  await Bun.sleep(30);
  await renderOnce();
  const frame = captureCharFrame();
  const order = [
    "Recent",
    "Opus · OpenCode · Anthropic  (now)", // the thread's own first
    "Glm · OpenCode · Go", // then the newest; a model that is gone is left out
    "Kimi · OpenCode · Go",
    "Opus",
    "Haiku", // with its provider, though listed after another one's
    "Kimi",
    "Glm",
  ];
  let from = 0;
  for (const text of order) {
    const found = frame.indexOf(text, from);
    expect(found, text).toBeGreaterThan(-1);
    from = found + text.length;
  }
  expect(frame.split("gone/model")).toHaveLength(2); // only in the sidebar, for the thread that uses it
  renderer.destroy();
});

test("a handoff stays pending until the agent sends it: a failed or cancelled try keeps it, and the retry gets the history (audit findings 2 and 7)", async () => {
  const s = sampleState();
  const first = {
    ...s.threads[0]!,
    status: "idle" as const,
    approval: null,
    messages: [
      { role: "user" as const, text: "REQ-1: keep the API stable", at: 1 },
    ],
  };
  const idle = {
    ...s,
    threads: [
      first,
      ...s.threads
        .slice(1)
        .map((t) => ({ ...t, status: "idle" as const, approval: null })),
    ],
    activeThreadId: first.id,
    focus: "prompt" as const,
  };
  const got: (string | undefined)[] = [];
  let tries = 0;
  const codex = createFakeAgent({ id: "codex", label: "Codex", tickMs: 1 });
  const agents = [
    createFakeAgent({ tickMs: 1 }),
    {
      ...codex,
      models: [],
      prompt: async (
        r: Parameters<typeof codex.prompt>[0],
        e: Parameters<typeof codex.prompt>[1],
      ) => {
        got.push(r.context);
        tries++;
        if (tries === 1)
          return e({ type: "error", kind: "auth", message: "Not signed in." }); // fails before the prompt is sent
        if (tries === 2) return e({ type: "done", reason: "cancelled" }); // cancelled during setup
        return codex.prompt(r, e); // sent: the mock says context-sent
      },
    },
  ];
  const { mockInput, renderOnce, renderer } = await testRender(
    <RealApp agents={agents} initialState={idle} skillNames={noSkills} />,
    { width: 120, height: 32 },
  );
  await renderOnce();
  mockInput.pressKey("l", { ctrl: true });
  await renderOnce();
  for (let i = 0; i < 3; i++)
    (mockInput.pressArrow("down"), await renderOnce());
  mockInput.pressEnter();
  await Bun.sleep(30);
  for (const [i, text] of ["one", "two", "three", "four"].entries()) {
    await mockInput.typeText(text);
    await renderOnce();
    mockInput.pressEnter();
    await eventually(() => got.length > i);
    await Bun.sleep(150);
    await renderOnce();
  }
  expect(got).toHaveLength(4);
  for (const context of got.slice(0, 3))
    expect(context).toContain("REQ-1: keep the API stable");
  expect(got[3]).toBeUndefined(); // the third try sent it
  renderer.destroy();
});

test("switching back to an agent with a session sends what it missed, and the full history in case its resume fails (audit finding 3)", async () => {
  const s = sampleState();
  const first = {
    ...s.threads[0]!,
    status: "idle" as const,
    approval: null,
    sessionId: "m-1",
    messages: [
      { role: "user" as const, text: "REQ-1: keep the API stable", at: 1 },
    ],
  };
  const idle = {
    ...s,
    threads: [
      first,
      ...s.threads
        .slice(1)
        .map((t) => ({ ...t, status: "idle" as const, approval: null })),
    ],
    activeThreadId: first.id,
    focus: "prompt" as const,
  };
  const mock = createFakeAgent({ tickMs: 1 });
  const codex = createFakeAgent({ id: "codex", label: "Codex", tickMs: 1 });
  const got: { context?: string; fullContext?: string }[] = [];
  const agents = [
    {
      ...mock,
      prompt: (
        r: Parameters<typeof mock.prompt>[0],
        e: Parameters<typeof mock.prompt>[1],
      ) => (
        got.push({ context: r.context, fullContext: r.fullContext }),
        mock.prompt(r, e)
      ),
    },
    { ...codex, models: [] },
  ];
  const { mockInput, renderOnce, renderer } = await testRender(
    <RealApp agents={agents} initialState={idle} skillNames={noSkills} />,
    { width: 120, height: 32 },
  );
  const step = async (ms = 30) => (await Bun.sleep(ms), await renderOnce());
  await renderOnce();
  mockInput.pressKey("l", { ctrl: true });
  await step();
  for (let i = 0; i < 3; i++)
    (mockInput.pressArrow("down"), await renderOnce());
  mockInput.pressEnter(); // to Codex
  await step();
  await mockInput.typeText("codex turn");
  mockInput.pressEnter();
  await step(300);
  mockInput.pressKey("l", { ctrl: true });
  await step();
  mockInput.pressArrow("down");
  await renderOnce();
  mockInput.pressEnter(); // back to Mock, its first model
  await step();
  await mockInput.typeText("back");
  mockInput.pressEnter();
  await eventually(() => got.length > 0);
  expect(got).toHaveLength(1);
  expect(got[0]!.context).toContain("codex turn");
  expect(got[0]!.context).not.toContain("REQ-1");
  expect(got[0]!.fullContext).toContain("REQ-1: keep the API stable");
  renderer.destroy();
});

test("Ctrl+G opens the git diff pane at the right with each file whole; n jumps to a change, r reads git again, Ctrl+G closes it (SPEC-phase2 step 27)", async () => {
  const body = Array.from({ length: 60 }, (_, i) =>
    i === 50 ? "-old fifty\n+new fifty" : ` line ${i}`,
  ).join("\n");
  const file = {
    path: "src/far.ts",
    diff: `--- a/src/far.ts\n+++ b/src/far.ts\n@@ -1,60 +1,60 @@\n${body}`,
    rows: 62,
    stat: "+1 −1",
  };
  let reads = 0;
  const gitDiff = async () => (
    reads++,
    { files: [file, { ...file, path: "b.ts" }] }
  );
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App gitDiff={gitDiff} />, { width: 120, height: 28 });
  await renderOnce();
  expect(captureCharFrame()).not.toContain("Git diff");

  mockInput.pressKey("g", { ctrl: true });
  await Bun.sleep(30);
  await renderOnce();
  let frame = captureCharFrame();
  expect(frame).toContain("▸ Git diff · 2 files"); // it takes the focus
  expect(frame).toContain("src/far.ts  +1 −1");
  expect(frame).toContain("line 0"); // the file from its first line: full context
  expect(frame).not.toContain("new fifty");
  expect(frame).not.toContain("Threads"); // half of 120 columns leaves no room for the sidebar too
  const paneLeft = frame
    .split("\n")
    .find((l) => l.includes("Git diff"))!
    .indexOf("┃");
  expect(paneLeft).toBe(60); // half the terminal, at the right

  mockInput.pressKey("n");
  await Bun.sleep(30);
  await renderOnce();
  expect(captureCharFrame()).toContain("new fifty");

  expect(reads).toBe(1);
  mockInput.pressKey("r");
  await Bun.sleep(30);
  expect(reads).toBe(2);

  mockInput.pressKey("g", { ctrl: true });
  await Bun.sleep(30);
  await renderOnce();
  frame = captureCharFrame();
  expect(frame).not.toContain("Git diff");
  expect(frame).toContain("▸ Prompt"); // the focus goes back to the prompt
  expect(frame).toContain("Threads");
  renderer.destroy();
});

test("the git diff pane: v and V change what is compared, b opens the choice of the base", async () => {
  const asked: (string | undefined)[] = [];
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(
      <App
        gitDiff={async (_root, view) => (asked.push(view), { files: [] })}
      />,
      { width: 120, height: 28 },
    );
  await renderOnce();
  mockInput.pressKey("g", { ctrl: true });
  for (const key of ["v", "v", "v", "V"]) {
    await Bun.sleep(30);
    await renderOnce();
    mockInput.pressKey(key, { shift: key === "V" });
  }
  await Bun.sleep(30);
  await renderOnce();
  // "This thread" comes after "All changes" and is made of it: git is not asked again.
  expect(asked).toEqual(["all", "staged", "unstaged", "staged"]);
  mockInput.pressKey("b");
  for (
    let i = 0;
    i < 100 && !captureCharFrame().includes("Comparison base");
    i++
  ) {
    await Bun.sleep(10);
    await renderOnce();
  }
  expect(captureCharFrame()).toContain("Comparison base");
  renderer.destroy();
});

test("the git diff pane says when the folder is not a git repository", async () => {
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(<App gitDiff={async () => "not-repo"} />, {
      width: 120,
      height: 28,
    });
  await renderOnce();
  mockInput.pressKey("g", { ctrl: true });
  await Bun.sleep(30);
  await renderOnce();
  expect(captureCharFrame()).toContain("Not a git repository");
  renderer.destroy();
});

test("skill names are purple and plugin commands blue, in the composer as one block and in the sent message (SPEC-phase2 step 29)", async () => {
  const mock = createFakeAgent({ tickMs: 1 });
  Object.assign(mock, {
    commands: [
      ...(mock.commands ?? []),
      { name: "claude-mem:make-plan", description: "Plan" },
    ],
  });
  const { mockInput, renderOnce, captureCharFrame, captureSpans, renderer } =
    await testRender(
      <App agents={[mock]} skillNames={() => new Set(["deploy"])} />,
      { width: 100, height: 30 },
    );
  const bgOf = (word: string) => {
    // The last span that is exactly the word: the composer is below the transcript.
    const spans = captureSpans()
      .lines.flatMap((line) => line.spans)
      .filter((s) => s.text === word);
    return spans.at(-1)?.bg.toString() ?? "missing";
  };
  const purple = "rgba(0.49, 0.23, 0.93, 1.00)";
  const blue = "rgba(0.15, 0.39, 0.92, 1.00)";
  await renderOnce();
  await mockInput.typeText("/deploy");
  await renderOnce();
  expect(bgOf("/deploy")).not.toBe(purple); // still being typed: no mark yet
  await mockInput.typeText(" ");
  await renderOnce();
  expect(bgOf("/deploy")).toBe(purple);

  mockInput.pressBackspace(); // the space
  await renderOnce();
  expect(bgOf("/deploy")).toBe(purple); // the mark stays at the end
  mockInput.pressBackspace(); // one key takes the whole name
  await renderOnce();
  expect(captureCharFrame()).toContain("Ask the agent…");

  await mockInput.typeText(
    "/claude-mem:make-plan and src/deploy/x then /deploy go",
  );
  await renderOnce();
  expect(bgOf("/claude-mem:make-plan")).toBe(blue);
  expect(bgOf("/deploy")).toBe(purple);
  mockInput.pressEnter();
  await Bun.sleep(300);
  await renderOnce();
  expect(captureCharFrame()).toContain(
    "┃ /claude-mem:make-plan and src/deploy/x then /deploy go",
  );
  expect(captureCharFrame()).toContain("Ask the agent…"); // so the coloured words below are the card's
  expect(bgOf("/claude-mem:make-plan")).toBe(blue); // the sent message's card
  expect(bgOf("/deploy")).toBe(purple);
  renderer.destroy();
});

describe("in-app agent installation and hiding uninstalled agents", () => {
  const makeCheckableAgent = (
    id: string,
    label: string,
    getInstalled: () => boolean,
  ): Agent => {
    const auth: ProviderAuth = {
      methods: [{ id: "link", label: "Browser", kind: "link" }],
      status: async () => ({
        installed: getInstalled(),
        version: getInstalled() ? "2.0.0" : undefined,
        signedIn: false,
      }),
      signIn: async () => {},
      signOut: async () => {},
    };
    return Object.assign(createFakeAgent({ id, label, tickMs: 1 }), { auth });
  };

  test("uninstalled agents are hidden from the new-thread picker and Ctrl+L agent switcher", async () => {
    const agents = [
      makeCheckableAgent("claude", "Claude Code", () => false),
      makeCheckableAgent("codex", "Codex", () => true),
    ];
    const { mockInput, renderOnce, captureCharFrame, renderer } =
      await testRender(<App agents={agents} />, { width: 120, height: 36 });
    const frame = async () => (
      await Bun.sleep(40),
      await renderOnce(),
      captureCharFrame()
    );
    await frame(); // let startup detection resolve

    // New Thread: Claude Code is not installed, so it cannot be used; Codex is proposed
    const ui = { mockInput, renderOnce, captureCharFrame };
    let shown = await agentStep(ui);
    expect(shown).toMatch(/Claude Code +Not installed/);
    mockInput.pressEnter();
    shown = await startReviewed(ui);
    expect(shown).toContain("New thread · Codex");

    // Ctrl+L model switcher must also omit uninstalled Claude Code
    mockInput.pressKey("l", { ctrl: true });
    shown = await frame();
    expect(shown).not.toContain("Claude Code");
    renderer.destroy();
  });

  test("when no agents are installed, offers in-app install on Welcome and New thread, then reveals the agent once installed", async () => {
    let claudeInstalled = false;
    const ran: string[] = [];
    const agents = [
      makeCheckableAgent("claude", "Claude Code", () => claudeInstalled),
      makeCheckableAgent("codex", "Codex", () => false),
    ];
    const { mockInput, renderOnce, captureCharFrame, renderer } =
      await testRender(
        <RealApp
          agents={agents}
          skillNames={noSkills}
          installRunner={async (method, opts) => {
            ran.push(method.id);
            opts?.onOutput?.("Installing...");
            claudeInstalled = true;
            return { ok: true, code: 0, output: "Installing..." };
          }}
          checkBinary={() => ({
            installed: true,
            path: "/usr/local/bin/claude",
          })}
        />,
        { width: 120, height: 36 },
      );
    const frame = async () => (
      await Bun.sleep(40),
      await renderOnce(),
      captureCharFrame()
    );

    // Welcome screen notices no agents are installed
    let shown = await frame();
    expect(shown).toContain("none installed");
    expect(shown).toContain("install an agent");

    // Pressing i opens New thread in install mode
    mockInput.pressKey("i");
    shown = await frame();
    expect(shown).toContain("No coding agent installed");
    expect(shown).toContain("Install Claude Code");
    expect(shown).toContain("Install Codex");

    // Enter on Install Claude Code opens InstallAgentDialog with command preview (not yet run)
    mockInput.pressEnter();
    shown = await frame();
    expect(shown).toContain("Install Claude Code");
    expect(shown).toContain("https://code.claude.com/docs");
    expect(ran).toEqual([]);

    // Enter confirms and runs the installer
    mockInput.pressEnter();
    shown = await frame();
    expect(ran.length).toBe(1);
    expect(shown).toContain("Claude Code installed");

    // Enter continues back to New thread, which now shows the normal folder picker (Claude Code is installed)
    mockInput.pressEnter();
    shown = await frame();
    expect(shown).toContain("Choose the folder this thread works in.");
    expect(shown).not.toContain("No coding agent installed");
    expect(shown).not.toContain("Codex"); // Codex is still uninstalled, so still hidden
    renderer.destroy();
  });

  test("F2 › Providers: Enter on an agent that is not running (OpenCode) opens its install & docs dialog", async () => {
    const opened: string[] = [];
    const { mockInput, renderOnce, captureCharFrame, renderer } =
      await testRender(<App openUrl={(u) => opened.push(u)} />, {
        width: 120,
        height: 36,
      });
    const frame = async () => (
      await Bun.sleep(30),
      await renderOnce(),
      captureCharFrame()
    );
    await renderOnce();
    (mockInput.pressKey("F2"), await frame());
    (mockInput.pressArrow("down"), await frame()); // General → Providers
    (mockInput.pressEnter(), await frame()); // into rows: Claude Code (0)
    for (
      let i = 0;
      i < agentCatalog.findIndex((a) => a.id === "opencode");
      i++
    ) {
      (mockInput.pressArrow("down"), await frame());
    }
    mockInput.pressEnter();
    const shown = await frame();
    expect(shown).toContain("Install OpenCode");
    expect(shown).toContain("opencode acp");
    expect(shown).toContain("https://opencode.ai/docs");
    mockInput.pressKey("d");
    await frame();
    expect(opened).toEqual(["https://opencode.ai/docs"]);
    renderer.destroy();
  });

  test("SPEC-phase3 step 12a (D3): an agent with no permission modes hides the permission picker and ignores Ctrl+P", async () => {
    const noModeAgent: Agent = {
      ...createFakeAgent({ id: "pi", label: "Pi", tickMs: 1 }),
      permissions: [],
      planMode: false,
    };
    const s0 = sampleState();
    const initialState = {
      ...s0,
      threads: s0.threads.map((t, i) =>
        i === 0 ? { ...t, agentId: "pi", messages: [] } : t,
      ),
    };
    const { mockInput, renderOnce, captureCharFrame, renderer } =
      await testRender(
        <RealApp
          agents={[noModeAgent]}
          initialState={initialState}
          skillNames={noSkills}
        />,
        { width: 120, height: 32 },
      );
    await renderOnce();
    let shown = captureCharFrame();
    expect(shown).toContain("Pi");
    expect(shown).not.toContain("Supervised");
    mockInput.pressKey("p", { ctrl: true });
    await renderOnce();
    shown = captureCharFrame();
    expect(shown).not.toContain("Auto-accept edits");
    expect(shown).not.toContain("Supervised");
    renderer.destroy();
  });
});

test("F2 › Integrations: source control and issue trackers on one page; Enter sets a tracker up with only its fields; # then lists its issues; d disconnects", async () => {
  const { memoryTrackers } = await import("../src/workspace/issues");
  const trackers = memoryTrackers(async (_url, init) =>
    Response.json(
      String(init?.body).includes("assignedIssues")
        ? {
            data: {
              viewer: {
                assignedIssues: {
                  nodes: [
                    {
                      identifier: "ENG-12",
                      title: "Fix login",
                      url: "https://linear.app/x/ENG-12",
                    },
                  ],
                },
              },
            },
          }
        : { data: { viewer: { name: "Ann" } } },
    ),
  );
  const ui = await testRender(
    <App
      trackers={trackers}
      sourceStatus={async () => ({ installed: true, account: "ann" })}
      pulls={async () => []}
    />,
    {
      width: 120,
      height: 40,
    },
  );
  const show = async () => (
    await Bun.sleep(30),
    await ui.renderOnce(),
    ui.captureCharFrame()
  );
  ui.mockInput.pressKey("F2");
  await show();
  for (let i = 0; i < 3; i++)
    (ui.mockInput.pressArrow("down"), await ui.renderOnce()); // General → Providers → Threads → Integrations
  ui.mockInput.pressEnter(); // to its rows; the source control providers are first
  let frame = await show();
  expect(frame).toContain("Settings / Integrations");
  for (const text of [
    "Source control",
    "● signed in as ann",
    "Issue trackers",
    "Linear",
    "GitHub Issues",
    "Jira",
    "Enter: set up",
  ])
    expect(frame).toContain(text);
  for (let i = 0; i < 4; i++) (ui.mockInput.pressArrow("down"), await show()); // past the four providers
  ui.mockInput.pressEnter();
  await show();
  await ui.mockInput.typeText("lin_key");
  ui.mockInput.pressEnter();
  frame = await show();
  expect(frame).toContain("Connected as Ann.");
  expect(frame).not.toContain("lin_key");
  ui.mockInput.pressEscape(); // the dialog; settings stay
  frame = await show();
  expect(frame).toContain("● connected");
  ui.mockInput.pressEscape(); // settings
  await show();
  await ui.mockInput.typeText("do #eng");
  frame = await show();
  for (const text of ["ENG-12", "Fix login", "1 of 1"])
    expect(frame).toContain(text);
  ui.mockInput.pressEnter();
  frame = await show();
  expect(frame).toContain(
    "do ENG-12 (Fix login · https://linear.app/x/ENG-12)",
  );
  ui.mockInput.pressKey("F2");
  await show();
  for (let i = 0; i < 3; i++)
    (ui.mockInput.pressArrow("down"), await ui.renderOnce());
  ui.mockInput.pressEnter();
  await show();
  for (let i = 0; i < 4; i++) (ui.mockInput.pressArrow("down"), await show());
  ui.mockInput.pressKey("d");
  frame = await show();
  expect(frame).toContain("Disconnected Linear.");
  expect(frame).not.toContain("● connected");
  ui.renderer.destroy();
});
