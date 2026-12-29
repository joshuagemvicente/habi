// Unit & renderer tests for Phase 3 Part C (Steps 17–18): terminal support matrix,
// capability helpers, and reading OpenTUI renderer.capabilities into app state.
import { describe, expect, test } from "bun:test";
import {
  createTerminalCapabilities,
  setRendererCapabilities,
} from "@opentui/core/testing";
import { testRender } from "@opentui/react/test-utils";
import {
  TERMINAL_SUPPORT_TABLE,
  colorMode,
  copyFallbackMessage,
  detectCapabilitiesFromEnv,
  hasClipboard,
  hasHyperlinks,
  hasInlineImages,
  hasKittyKeyboard,
  hasNotifications,
  hasSyncOutput,
  multiplexerWarnings,
  otherFollowUpKey,
  rexNotification,
} from "../../src/core/terminal";
import { AppProvider, useAppState } from "../../src/state/store";
import { defaultSettings } from "../../src/core/settings";
import { sampleState } from "../fixtures/sample";
import { createFakeAgent } from "../fixtures/fake-agent";
import { isDomainAction, isUiAction } from "../../src/core/protocol";

describe("terminal support table (Step 17)", () => {
  test("covers all 9 spec terminals plus Rex, tmux and Zellij", () => {
    const names = TERMINAL_SUPPORT_TABLE.map((t) => t.name);
    for (const required of [
      "Ghostty",
      "iTerm2",
      "Kitty",
      "WezTerm",
      "Alacritty",
      "macOS Terminal",
      "Warp",
      "VS Code",
      "Windows Terminal",
      "Rex",
      "tmux",
      "Zellij",
    ]) {
      expect(names).toContain(required);
    }
  });
});

describe("capability helpers (Step 18)", () => {
  test("null capabilities (unprobed) stay optimistic for existing features", () => {
    expect(hasKittyKeyboard(null)).toBe(true);
    expect(hasHyperlinks(null)).toBe(true);
    expect(hasNotifications(null)).toBe(true);
    expect(hasInlineImages(null)).toBe(true);
    expect(hasClipboard(null)).toBe(true);
    expect(hasSyncOutput(null)).toBe(true);
    expect(colorMode(null)).toBe("truecolor");
    expect(otherFollowUpKey(null)).toBe("⌘/^Enter");
    expect(multiplexerWarnings(null)).toEqual([]);
  });

  test("minimal capabilities disable unsupported features cleanly", () => {
    const bare = createTerminalCapabilities({
      kitty_keyboard: false,
      kitty_graphics: false,
      sixel: false,
      rgb: false,
      ansi256: true,
      hyperlinks: false,
      osc52: false,
      notifications: false,
      sync: false,
      multiplexer: "none",
      terminal: {
        name: "Apple_Terminal",
        version: "453",
        from_xtversion: false,
      },
    });

    expect(hasKittyKeyboard(bare)).toBe(false);
    expect(hasHyperlinks(bare)).toBe(false);
    expect(hasNotifications(bare)).toBe(false);
    expect(hasInlineImages(bare)).toBe(false);
    expect(hasClipboard(bare)).toBe(false);
    expect(hasSyncOutput(bare)).toBe(false);
    expect(colorMode(bare)).toBe("ansi256");
    expect(otherFollowUpKey(bare)).toBe("Ctrl+X");
    expect(copyFallbackMessage(bare)).toContain("OSC 52");
  });

  test("basic color mode when neither rgb nor ansi256 is supported", () => {
    const dumb = createTerminalCapabilities({ rgb: false, ansi256: false });
    expect(colorMode(dumb)).toBe("basic");
  });

  test("inline images require kitty_graphics or sixel and are disabled inside tmux", () => {
    const kitty = createTerminalCapabilities({
      kitty_graphics: true,
      sixel: false,
      multiplexer: "none",
    });
    const sixel = createTerminalCapabilities({
      kitty_graphics: false,
      sixel: true,
      multiplexer: "none",
    });
    const inTmux = createTerminalCapabilities({
      kitty_graphics: true,
      sixel: true,
      multiplexer: "tmux",
    });

    expect(hasInlineImages(kitty)).toBe(true);
    expect(hasInlineImages(sixel)).toBe(true);
    expect(hasInlineImages(inTmux)).toBe(false);
  });

  test("multiplexerWarnings flags taken keys in tmux and Zellij", () => {
    const tmux = createTerminalCapabilities({ multiplexer: "tmux" });
    const zellij = createTerminalCapabilities({ multiplexer: "zellij" });
    const none = createTerminalCapabilities({ multiplexer: "none" });

    expect(multiplexerWarnings(tmux).some((w) => w.includes("Ctrl+B"))).toBe(
      true,
    );
    expect(
      multiplexerWarnings(zellij).some(
        (w) => w.includes("Ctrl+P") || w.includes("Ctrl+O"),
      ),
    ).toBe(true);
    expect(multiplexerWarnings(none)).toEqual([]);
  });

  test("Rex gets its notification from habi, with no control character of the message, and only while OpenTUI has none", () => {
    const caps = (name: string, notifications: boolean) =>
      createTerminalCapabilities({
        notifications,
        terminal: { name, version: "1.0.1", from_xtversion: true },
      });
    expect(rexNotification(caps("rex", false), "done:\x1b]0;x\x07 a; b")).toBe(
      "\x1b]777;notify;habi;done: ]0;x  a; b\x1b\\",
    );
    expect(rexNotification(caps("rex", true), "a")).toBeNull();
    expect(rexNotification(caps("Ghostty", false), "a")).toBeNull();
    expect(rexNotification(null, "a")).toBeNull();
  });

  test("detectCapabilitiesFromEnv infers terminal features for non-TUI CLI checks", () => {
    const ghostty = detectCapabilitiesFromEnv({
      TERM: "xterm-ghostty",
      TERM_PROGRAM: "ghostty",
      TERM_PROGRAM_VERSION: "1.1.0",
      COLORTERM: "truecolor",
    });
    expect(ghostty.terminal.name).toBe("Ghostty");
    expect(ghostty.kitty_keyboard).toBe(true);
    expect(ghostty.kitty_graphics).toBe(true);
    expect(ghostty.rgb).toBe(true);
    expect(ghostty.multiplexer).toBe("none");

    // What Rex 1.0.1 sets, before and after `rex terminfo setup`.
    for (const TERM of ["xterm-256color", "xterm-rex"]) {
      const rex = detectCapabilitiesFromEnv({
        TERM,
        TERM_PROGRAM: "rex",
        TERM_PROGRAM_VERSION: "1.0.1",
        COLORTERM: "truecolor",
      });
      expect(rex.terminal.name).toBe("Rex");
      expect(rex.kitty_keyboard).toBe(true);
      expect(rex.kitty_graphics).toBe(true);
      expect(rex.notifications).toBe(true);
    }

    const appleTmux = detectCapabilitiesFromEnv({
      TERM: "tmux-256color",
      TERM_PROGRAM: "Apple_Terminal",
      TMUX: "/tmp/tmux-501/default,123,0",
    });
    expect(appleTmux.terminal.name).toBe("macOS Terminal");
    expect(appleTmux.rgb).toBe(false);
    expect(appleTmux.ansi256).toBe(true);
    expect(appleTmux.kitty_keyboard).toBe(false);
    expect(appleTmux.multiplexer).toBe("tmux");
  });

  test("capabilities action is classified as client-local UI state, not domain", () => {
    const caps = createTerminalCapabilities({ kitty_keyboard: true });
    const action = { type: "capabilities" as const, capabilities: caps };
    expect(isUiAction(action)).toBe(true);
    expect(isDomainAction(action)).toBe(false);
  });
});

describe("AppProvider reads renderer.capabilities into state (Step 18)", () => {
  test("reads initial capabilities and updates when renderer emits capabilities event", async () => {
    function Probe() {
      const { capabilities } = useAppState();
      if (!capabilities) return <text>caps:none</text>;
      return (
        <text>
          {`caps:${capabilities.terminal.name || "unknown"}|kb:${capabilities.kitty_keyboard}|img:${capabilities.kitty_graphics}|mux:${capabilities.multiplexer}`}
        </text>
      );
    }

    const { renderOnce, captureCharFrame, renderer } = await testRender(
      <AppProvider
        agents={[createFakeAgent()]}
        initialState={sampleState(defaultSettings)}
        settingsPath={null}
        db={null}
      >
        <Probe />
      </AppProvider>,
      { width: 100, height: 10 },
    );

    // Emit updated capabilities via OpenTUI's test helper + event bus.
    const next = setRendererCapabilities(renderer, {
      kitty_keyboard: false,
      kitty_graphics: true,
      multiplexer: "tmux",
      terminal: { name: "Ghostty", version: "1.1.0", from_xtversion: true },
    });
    renderer.emit("capabilities", next);
    await renderOnce();

    expect(captureCharFrame()).toContain(
      "caps:Ghostty|kb:false|img:true|mux:tmux",
    );
    renderer.destroy();
  });
});
