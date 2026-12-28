// Unit & app tests for Phase 3 Part D (Steps 22–24): unified keymap, non-F-key defaults + slash
// commands, user keybindings with conflict checks, and multiplexer key-capture warnings.
import { describe, expect, test } from "bun:test";
import {
  createTerminalCapabilities,
  setRendererCapabilities,
} from "@opentui/core/testing";
import { testRender } from "@opentui/react/test-utils";
import { App } from "../src/app";
import { defaultSettings } from "../src/core/settings";
import {
  buildKeymap,
  defaultKeymap,
  formatKeyChord,
  keyHelp,
  keymapWarnings,
  matchesKey,
  parseKeyChord,
} from "../src/keys";
import { createFakeAgent } from "./fixtures/fake-agent";
import { sampleState } from "./fixtures/sample";

const noSkills = () => new Set<string>();

describe("Step 22: unified keymap and chord matching", () => {
  test("every keyHelp entry comes from the keymap and palette actions keep their ids", () => {
    expect(keyHelp).toEqual(defaultKeymap.help);
    const paletteIds = keyHelp
      .filter((k) => k.action)
      .map((k) => k.action as string);
    for (const id of [
      "new-thread",
      "threads",
      "help",
      "settings",
      "theme",
      "sign-in",
      "diff",
      "git-diff",
      "tasks",
      "task-list",
      "logs",
      "quit",
      "permission",
      "plan",
      "model",
      "effort",
      "resume",
    ]) {
      expect(paletteIds).toContain(id);
    }
  });

  test("primary defaults avoid function keys while keeping F-keys as secondary aliases", () => {
    expect(defaultKeymap.displayKeys("palette")).toBe("Ctrl+K");
    expect(defaultKeymap.displayKeys("help")).toBe("?, /help");
    expect(defaultKeymap.displayKeys("settings")).toBe("Ctrl+,, /config");
    expect(defaultKeymap.displayKeys("diff")).toBe("Ctrl+D, /diff");
    expect(defaultKeymap.displayKeys("sign-in")).toBe("/connect, /login");
    expect(defaultKeymap.displayKeys("logs")).toBe("Ctrl+\\, /logs");

    // Primary chords match.
    expect(defaultKeymap.matches({ name: "k", ctrl: true }, "palette")).toBe(
      true,
    );
    expect(defaultKeymap.matches({ name: "k", super: true }, "palette")).toBe(
      true,
    );
    expect(defaultKeymap.matches({ name: "d", ctrl: true }, "diff")).toBe(true);
    expect(defaultKeymap.matches({ name: ",", ctrl: true }, "settings")).toBe(
      true,
    );
    expect(defaultKeymap.matches({ name: "?", sequence: "?" }, "help")).toBe(
      true,
    );
    expect(defaultKeymap.matches({ name: "\\", ctrl: true }, "logs")).toBe(
      true,
    );

    // Legacy function keys still match for compatibility.
    expect(defaultKeymap.matches({ name: "f5" }, "palette")).toBe(true);
    expect(defaultKeymap.matches({ name: "f1" }, "help")).toBe(true);
    expect(defaultKeymap.matches({ name: "f2" }, "settings")).toBe(true);
    expect(defaultKeymap.matches({ name: "f3" }, "diff")).toBe(true);
    expect(defaultKeymap.matches({ name: "f4" }, "sign-in")).toBe(true);
    expect(defaultKeymap.matches({ name: "f12" }, "logs")).toBe(true);
  });

  test("parseKeyChord and formatKeyChord handle modifiers, aliases, and punctuation", () => {
    expect(parseKeyChord("ctrl+g")).toEqual({ name: "g", ctrl: true });
    expect(parseKeyChord("Ctrl+G")).toEqual({ name: "g", ctrl: true });
    expect(parseKeyChord("^b")).toEqual({ name: "b", ctrl: true });
    expect(parseKeyChord("shift+tab")).toEqual({ name: "tab", shift: true });
    expect(parseKeyChord("enter")).toEqual({ name: "return" });
    expect(parseKeyChord("esc")).toEqual({ name: "escape" });
    expect(parseKeyChord("cmd+enter")).toEqual({ name: "return", super: true });
    expect(parseKeyChord("ctrl+,")).toEqual({ name: ",", ctrl: true });
    expect(parseKeyChord("ctrl+\\")).toEqual({ name: "\\", ctrl: true });
    expect(parseKeyChord("?")).toEqual({ name: "?" });

    expect(formatKeyChord(parseKeyChord("ctrl+g")!)).toBe("Ctrl+G");
    expect(formatKeyChord(parseKeyChord("shift+tab")!)).toBe("Shift+Tab");
    expect(formatKeyChord(parseKeyChord("return")!)).toBe("Enter");
    expect(formatKeyChord(parseKeyChord("escape")!)).toBe("Esc");
    expect(formatKeyChord(parseKeyChord("up")!)).toBe("↑");

    for (const bad of [
      "",
      "   ",
      "ctrl+",
      "+g",
      "bogus+g",
      "ctrl+alt+nope+x",
    ]) {
      expect(parseKeyChord(bad)).toBeNull();
    }
  });

  test("matchesKey distinguishes modifiers and matches punctuation by name or sequence", () => {
    const ctrlG = parseKeyChord("ctrl+g")!;
    expect(matchesKey({ name: "g", ctrl: true }, ctrlG)).toBe(true);
    expect(matchesKey({ name: "g", ctrl: false }, ctrlG)).toBe(false);
    expect(matchesKey({ name: "g", ctrl: true, meta: true }, ctrlG)).toBe(
      false,
    );

    const tab = parseKeyChord("tab")!;
    const shiftTab = parseKeyChord("shift+tab")!;
    expect(matchesKey({ name: "tab" }, tab)).toBe(true);
    expect(matchesKey({ name: "tab", shift: true }, tab)).toBe(false);
    expect(matchesKey({ name: "tab", shift: true }, shiftTab)).toBe(true);

    const rBracket = parseKeyChord("]")!;
    expect(matchesKey({ name: "]" }, rBracket)).toBe(true);
    expect(matchesKey({ name: "", sequence: "]" }, rBracket)).toBe(true);
    expect(matchesKey({ name: "]", ctrl: true }, rBracket)).toBe(false);
  });

  test("app integration: Ctrl+K opens palette, Ctrl+D opens diff, ? works outside prompt, and /help /config work in prompt", async () => {
    const { mockInput, renderOnce, captureCharFrame, renderer } =
      await testRender(
        <App
          agents={[createFakeAgent()]}
          initialState={sampleState(defaultSettings)}
          skillNames={noSkills}
        />,
        { width: 100, height: 24 },
      );
    await renderOnce();

    // Ctrl+K opens Command palette.
    mockInput.pressKey("k", { ctrl: true });
    await renderOnce();
    expect(captureCharFrame()).toContain("Command palette");
    expect(captureCharFrame()).toContain("Esc close"); // it fits the smallest terminal: the list scrolls
    for (let i = 0; i < 30; i++)
      (mockInput.pressArrow("down"), await renderOnce());
    expect(captureCharFrame()).toMatch(/▶ switch theme/);
    mockInput.pressEscape();
    await Bun.sleep(50);
    await renderOnce();

    // Ctrl+D opens Diff screen and Ctrl+D closes it.
    mockInput.pressKey("d", { ctrl: true });
    await renderOnce();
    expect(captureCharFrame()).toContain("Diff · rounded corners");
    mockInput.pressKey("d", { ctrl: true });
    await renderOnce();
    expect(captureCharFrame()).not.toContain("Diff · rounded corners");

    // Typing "?" inside the prompt types a literal "?" instead of opening Help.
    await mockInput.typeText("why?");
    await renderOnce();
    expect(captureCharFrame()).toContain("why?");
    expect(captureCharFrame()).not.toContain("Help · keys");

    // Moving focus to Sidebar and pressing "?" opens Help; "?" closes it.
    mockInput.pressTab();
    await renderOnce();
    await mockInput.typeText("?");
    await renderOnce();
    expect(captureCharFrame()).toContain("Help · keys");
    await mockInput.typeText("?");
    await renderOnce();
    expect(captureCharFrame()).not.toContain("Help · keys");

    // Back in prompt, clear "why?" and run /config to open Settings.
    mockInput.pressEscape();
    await Bun.sleep(50);
    await renderOnce();
    mockInput.pressKey("e", { ctrl: true });
    for (let i = 0; i < 4; i++) mockInput.pressBackspace();
    await mockInput.typeText("/config");
    mockInput.pressEnter();
    await renderOnce();
    expect(captureCharFrame()).toContain("Settings");
    renderer.destroy();
  });
});

describe("Step 23: user keybindings with conflict checks", () => {
  test("applies valid user binding and reflects it in matches, help, and live app", async () => {
    const km = buildKeymap({ "git-diff": "ctrl+y" });
    expect(km.errors).toEqual([]);
    expect(km.matches({ name: "y", ctrl: true }, "git-diff")).toBe(true);
    expect(km.matches({ name: "g", ctrl: true }, "git-diff")).toBe(false);
    expect(km.help.find((h) => h.action === "git-diff")?.keys).toBe("Ctrl+Y");

    let gitLoads = 0;
    const settings = {
      ...defaultSettings,
      keybindings: { "git-diff": "ctrl+y" },
    };
    const { mockInput, renderOnce, captureCharFrame, renderer } =
      await testRender(
        <App
          agents={[createFakeAgent()]}
          initialState={sampleState(settings)}
          skillNames={noSkills}
          gitDiff={async () => {
            gitLoads++;
            return { files: [] };
          }}
        />,
        { width: 100, height: 24 },
      );
    await renderOnce();

    // Old Ctrl+G no longer opens git diff.
    mockInput.pressKey("g", { ctrl: true });
    await renderOnce();
    expect(gitLoads).toBe(0);

    // Rebound Ctrl+Y opens git diff.
    mockInput.pressKey("y", { ctrl: true });
    await renderOnce();
    expect(gitLoads).toBe(1);

    // Help reflects the rebound key.
    mockInput.pressKey("F1");
    await renderOnce();
    expect(captureCharFrame()).toContain("Ctrl+Y");
    renderer.destroy();
  });

  test("refuses a conflicting binding in the same scope, shows an error, and keeps the default", async () => {
    const km = buildKeymap({ "git-diff": "ctrl+n" });
    expect(km.errors.length).toBe(1);
    expect(km.errors[0]).toContain("git-diff");
    expect(km.errors[0]).toContain("new-thread");
    expect(km.matches({ name: "g", ctrl: true }, "git-diff")).toBe(true);
    expect(km.matches({ name: "n", ctrl: true }, "git-diff")).toBe(false);

    // In the live app, the conflict warning appears and default Ctrl+G still works.
    let gitLoads = 0;
    const settings = {
      ...defaultSettings,
      keybindings: { "git-diff": "ctrl+n" },
    };
    const { mockInput, renderOnce, captureCharFrame, renderer } =
      await testRender(
        <App
          agents={[createFakeAgent()]}
          initialState={sampleState(settings)}
          skillNames={noSkills}
          gitDiff={async () => {
            gitLoads++;
            return { files: [] };
          }}
        />,
        { width: 120, height: 24 },
      );
    await renderOnce();
    expect(captureCharFrame()).toContain('Key "Ctrl+N" conflicts');
    expect(captureCharFrame()).toContain("kept Ctrl+G");

    // Default Ctrl+G still opens git diff.
    mockInput.pressKey("g", { ctrl: true });
    await renderOnce();
    expect(gitLoads).toBe(1);

    // Full conflict error is also shown in Help.
    mockInput.pressKey("F1");
    await renderOnce();
    expect(captureCharFrame()).toContain("git-diff vs new-thread");
    renderer.destroy();
  });

  test("refuses invalid key syntax or unknown action ids and keeps defaults", () => {
    const km = buildKeymap({
      "git-diff": "not+a+key",
      "nonexistent-action": "ctrl+y",
    });
    expect(km.errors.length).toBe(2);
    expect(km.matches({ name: "g", ctrl: true }, "git-diff")).toBe(true);
  });

  test("the quote key gives way to a user's binding, in any scope, and can be rebound", () => {
    for (const id of ["git-diff", "model"] as const) {
      const km = buildKeymap({ [id]: "ctrl+y" });
      expect(km.errors).toEqual([]);
      expect(km.matches({ name: "y", ctrl: true }, id)).toBe(true);
      expect(km.matches({ name: "y", ctrl: true }, "quote")).toBe(false);
    }
    const both = buildKeymap({ quote: "ctrl+s", "git-diff": "ctrl+y" });
    expect(both.errors).toEqual([]);
    expect(both.matches({ name: "s", ctrl: true }, "quote")).toBe(true);
  });

  test("detects duplicate new bindings across two actions", () => {
    const km = buildKeymap({ "git-diff": "ctrl+y", threads: "ctrl+y" });
    expect(km.matches({ name: "y", ctrl: true }, "git-diff")).toBe(true);
    expect(km.matches({ name: "b", ctrl: true }, "threads")).toBe(true);
    expect(km.errors.length).toBe(1);
    expect(km.errors[0]).toContain("threads");
  });
});

describe("Step 24: multiplexer key-capture warnings", () => {
  test("warns about Ctrl+B in tmux and clears when threads is rebound away from Ctrl+B", async () => {
    const tmux = createTerminalCapabilities({ multiplexer: "tmux" });
    expect(
      keymapWarnings(defaultKeymap, tmux).some(
        (w) => w.includes("Ctrl+B") && w.includes("toggle sidebar"),
      ),
    ).toBe(true);
    expect(
      keymapWarnings(buildKeymap({ threads: "ctrl+y" }), tmux).some((w) =>
        w.includes("Ctrl+B"),
      ),
    ).toBe(false);

    // Live app test with fake tmux capabilities: warning shows in StatusBar and Help.
    const { mockInput, renderOnce, captureCharFrame, renderer } =
      await testRender(
        <App
          agents={[createFakeAgent()]}
          initialState={sampleState(defaultSettings)}
          skillNames={noSkills}
        />,
        { width: 120, height: 24 },
      );
    renderer.emit(
      "capabilities",
      setRendererCapabilities(renderer, { multiplexer: "tmux" }),
    );
    await renderOnce();
    expect(captureCharFrame()).toContain("tmux captures Ctrl+B");

    // Also visible in Help screen.
    mockInput.pressKey("F1");
    await renderOnce();
    expect(captureCharFrame()).toContain("tmux captures Ctrl+B");
    renderer.destroy();

    // When threads is rebound to Ctrl+Y, the warning disappears in the live app.
    const {
      renderOnce: render2,
      captureCharFrame: frame2,
      renderer: r2,
    } = await testRender(
      <App
        agents={[createFakeAgent()]}
        initialState={sampleState({
          ...defaultSettings,
          keybindings: { threads: "ctrl+y" },
        })}
        skillNames={noSkills}
      />,
      { width: 120, height: 24 },
    );
    r2.emit(
      "capabilities",
      setRendererCapabilities(r2, { multiplexer: "tmux" }),
    );
    await render2();
    expect(frame2()).not.toContain("tmux captures Ctrl+B");
    r2.destroy();
  });

  test("warns about captured keys in Zellij and GNU screen, and none outside a multiplexer", () => {
    const zellij = createTerminalCapabilities({ multiplexer: "zellij" });
    const screen = createTerminalCapabilities({ multiplexer: "screen" });
    const none = createTerminalCapabilities({ multiplexer: "none" });

    const zWarnings = keymapWarnings(defaultKeymap, zellij);
    expect(zWarnings.some((w) => w.includes("Ctrl+P"))).toBe(true);
    expect(zWarnings.some((w) => w.includes("Ctrl+O"))).toBe(true);
    expect(zWarnings.some((w) => w.includes("Ctrl+G"))).toBe(true);

    const sRebound = buildKeymap({ threads: "ctrl+a" });
    expect(
      keymapWarnings(sRebound, screen).some((w) => w.includes("Ctrl+A")),
    ).toBe(true);
    expect(keymapWarnings(defaultKeymap, none)).toEqual([]);
    expect(keymapWarnings(defaultKeymap, null)).toEqual([]);
  });
});
