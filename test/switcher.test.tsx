import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { App } from "../src/app";
import { buildKeymap } from "../src/keys";
import { createFakeAgent } from "./fixtures/fake-agent";
import { sampleState } from "./fixtures/sample";

const noSkills = () => new Set<string>();

/** Lines inside the floating rounded dialog box, excluding background panes. */
function dialogText(frame: string): string {
  const lines = frame.split("\n");
  const top = lines.findIndex((l) => l.includes("╭─"));
  const bottom = lines.findIndex((l, i) => i > top && l.includes("╰─"));
  if (top === -1 || bottom === -1) return "";
  const left = lines[top]!.indexOf("╭─");
  const right = lines[top]!.lastIndexOf("╮") + 1;
  return lines
    .slice(top, bottom + 1)
    .map((l) => l.slice(left, right))
    .join("\n");
}

function multiProjectState() {
  const s = sampleState();
  const p1 = s.projects[0]!;
  const p2 = { id: "p2", name: "portfolio", path: "/tmp/portfolio" };
  return {
    ...s,
    projects: [p1, p2],
    groups: [{ id: "g-collapsed", name: "Archived", collapsed: true }],
    threads: [
      {
        ...s.threads[0]!,
        id: "t1",
        title: "Fix sidebar width",
        projectId: p1.id,
        groupId: null,
        status: "idle" as const,
        approval: null,
      },
      {
        ...s.threads[1]!,
        id: "t2",
        title: "Polish portfolio hero",
        projectId: p2.id,
        groupId: "g-collapsed",
        status: "idle" as const,
        approval: null,
      },
    ],
    activeThreadId: "t1",
  };
}

test("Ctrl+F opens the quick-switcher, filters across threads and projects, and jumps to a collapsed thread", async () => {
  const r = await testRender(
    <App
      agents={[createFakeAgent({ tickMs: 1 })]}
      initialState={multiProjectState()}
      skillNames={noSkills}
    />,
    { width: 120, height: 36 },
  );
  const frame = async () => {
    for (let i = 0; i < 4; i++) (await r.renderOnce(), await Bun.sleep(5));
    return r.captureCharFrame();
  };
  await frame();

  r.mockInput.pressKey("f", { ctrl: true });
  let f = await frame();
  expect(f).toContain("Switch thread or project");
  expect(f).toContain("Fix sidebar width");
  expect(f).toContain("Polish portfolio hero");
  expect(f).toContain("portfolio");

  await r.mockInput.typeText("portfolio hero");
  f = await frame();
  const modal = dialogText(f);
  expect(modal).toContain("Polish portfolio hero");
  expect(modal).not.toContain("Fix sidebar width");

  r.mockInput.pressEnter();
  f = await frame();
  expect(f).not.toContain("Switch thread or project");
  // The collapsed group expanded and the target thread became active.
  expect(f).toContain("Polish portfolio hero");
  r.renderer.destroy();
});

test("Tab switches to Projects, Enter drills into a project, Esc returns to All, and + New thread opens Step 2", async () => {
  const state = multiProjectState();
  const cwd = process.cwd();
  const withRealPath = {
    ...state,
    projects: [state.projects[0]!, { id: "p2", name: "portfolio", path: cwd }],
  };
  const ui = await testRender(
    <App
      agents={[createFakeAgent({ tickMs: 1 })]}
      initialState={withRealPath}
      skillNames={noSkills}
    />,
    { width: 120, height: 36 },
  );
  const frame = async () => {
    for (let i = 0; i < 4; i++) (await ui.renderOnce(), await Bun.sleep(5));
    return ui.captureCharFrame();
  };
  await frame();

  // Open switcher and Tab twice to Projects (All -> Threads -> Projects).
  ui.mockInput.pressKey("f", { ctrl: true });
  await frame();
  ui.mockInput.pressTab();
  await frame();
  ui.mockInput.pressTab();
  let f = await frame();
  expect(f).toContain("[Projects 2]");
  expect(f).toContain("portfolio");
  expect(f).toContain("Open another folder");

  // Filter to portfolio and drill into it.
  await ui.mockInput.typeText("portfolio");
  await frame();
  ui.mockInput.pressEnter();
  f = await frame();
  const scoped = dialogText(f);
  expect(scoped).toContain("← All");
  expect(scoped).toContain("+ New thread in portfolio");
  expect(scoped).toContain("Polish portfolio hero");
  expect(scoped).not.toContain("Fix sidebar width");

  // Esc pops back to top-level instead of closing the modal.
  ui.mockInput.pressEscape();
  await Bun.sleep(60); // a lone Esc byte is held briefly in case an escape sequence follows
  f = await frame();
  expect(f).toContain("Switch thread or project");
  expect(f).toContain("[Projects 2]");

  // Drill back in and pick "+ New thread in portfolio" -> jumps straight to Step 2 (Workspace).
  await ui.mockInput.typeText("portfolio");
  await frame();
  ui.mockInput.pressEnter();
  await frame();
  ui.mockInput.pressEnter();
  for (let i = 0; i < 40; i++) {
    f = await frame();
    if (f.includes("Step 2/4: Workspace")) break;
    await Bun.sleep(25);
  }
  expect(f).toContain("New thread");
  expect(f).toContain("Step 2/4: Workspace");
  ui.renderer.destroy();
});

test("/projects slash command opens the switcher directly on the Projects tab", async () => {
  const ui = await testRender(
    <App
      agents={[createFakeAgent({ tickMs: 1 })]}
      initialState={multiProjectState()}
      skillNames={noSkills}
    />,
    { width: 80, height: 24 },
  );
  const frame = async () => {
    for (let i = 0; i < 4; i++) (await ui.renderOnce(), await Bun.sleep(5));
    return ui.captureCharFrame();
  };
  await frame();
  await ui.mockInput.typeText("/projects");
  await frame();
  ui.mockInput.pressEnter();
  await frame();
  ui.mockInput.pressEnter();
  const f = await frame();
  expect(f).toContain("Switch thread or project");
  expect(f).toContain("[Projects 2]");
  ui.mockInput.pressEscape();
  await Bun.sleep(60);
  expect(await frame()).not.toContain("Switch thread or project");
  ui.renderer.destroy();
});

test("switch keybinding yields to existing user bindings without conflict", () => {
  const km = buildKeymap({ "git-diff": "ctrl+f" });
  expect(km.errors).toEqual([]);
  expect(km.matches({ name: "f", ctrl: true }, "git-diff")).toBe(true);
  expect(km.matches({ name: "f", ctrl: true }, "switch")).toBe(false);
});
