// Phase 3 Part C (Steps 17–18): terminal support matrix, OpenTUI capability helpers,
// fallback queries, and environment-based inference for non-TUI CLI commands (habi doctor).
import type { TerminalCapabilities, TerminalMultiplexer } from "@opentui/core";

export type TerminalSupportEntry = {
  readonly name: string;
  readonly kittyKeyboard: boolean;
  readonly hyperlinks: boolean;
  readonly notifications: boolean;
  readonly truecolor: boolean;
  readonly inlineImages: "kitty" | "sixel" | "both" | "none";
  readonly osc52: boolean;
  readonly syncOutput: boolean;
  readonly notes?: string;
};

/**
 * Documented feature matrix for the 9 target terminals plus Rex, tmux and Zellij (SPEC-phase3 section 5, Step 17).
 * Runtime behaviour always prefers live OpenTUI `renderer.capabilities` over static defaults.
 */
export const TERMINAL_SUPPORT_TABLE: readonly TerminalSupportEntry[] = [
  {
    name: "Ghostty",
    kittyKeyboard: true,
    hyperlinks: true,
    notifications: true,
    truecolor: true,
    inlineImages: "kitty",
    osc52: true,
    syncOutput: true,
  },
  {
    // Asked of Rex 1.0.1 itself; its docs name the notifications and links.
    name: "Rex",
    kittyKeyboard: true,
    hyperlinks: true,
    notifications: true,
    truecolor: true,
    inlineImages: "kitty",
    osc52: true,
    syncOutput: true,
    notes: "Takes Cmd+Enter to split the pane; Ctrl+Enter reaches habi.",
  },
  {
    name: "iTerm2",
    kittyKeyboard: true,
    hyperlinks: true,
    notifications: true,
    truecolor: true,
    inlineImages: "sixel",
    osc52: true,
    syncOutput: true,
    notes:
      "Kitty keyboard requires CSI u / report modifiers enabled; OSC 9 notifications.",
  },
  {
    name: "Kitty",
    kittyKeyboard: true,
    hyperlinks: true,
    notifications: true,
    truecolor: true,
    inlineImages: "kitty",
    osc52: true,
    syncOutput: true,
  },
  {
    name: "WezTerm",
    kittyKeyboard: true,
    hyperlinks: true,
    notifications: true,
    truecolor: true,
    inlineImages: "both",
    osc52: true,
    syncOutput: true,
    notes: "enable_kitty_keyboard = true recommended for Cmd/Ctrl+Enter.",
  },
  {
    name: "Alacritty",
    kittyKeyboard: true,
    hyperlinks: true,
    notifications: false,
    truecolor: true,
    inlineImages: "none",
    osc52: true,
    syncOutput: true,
    notes: "No inline image protocol or OSC notifications.",
  },
  {
    name: "macOS Terminal",
    kittyKeyboard: false,
    hyperlinks: false,
    notifications: false,
    truecolor: false,
    inlineImages: "none",
    osc52: false,
    syncOutput: false,
    notes:
      "256-colour only; no Kitty keyboard, OSC 8 hyperlinks, OSC 52, or inline images.",
  },
  {
    name: "Warp",
    kittyKeyboard: true,
    hyperlinks: true,
    notifications: true,
    truecolor: true,
    inlineImages: "kitty",
    osc52: true,
    syncOutput: true,
  },
  {
    name: "VS Code",
    kittyKeyboard: false,
    hyperlinks: true,
    notifications: false,
    truecolor: true,
    inlineImages: "sixel",
    osc52: true,
    syncOutput: true,
    notes:
      "xterm.js integrated terminal; Sixel requires terminal.integrated.enableImages.",
  },
  {
    name: "Windows Terminal",
    kittyKeyboard: false,
    hyperlinks: true,
    notifications: false,
    truecolor: true,
    inlineImages: "sixel",
    osc52: true,
    syncOutput: true,
    notes: "Sixel in preview/modern builds; no Kitty keyboard yet.",
  },
  {
    name: "tmux",
    kittyKeyboard: false,
    hyperlinks: true,
    notifications: false,
    truecolor: true,
    inlineImages: "none",
    osc52: true,
    syncOutput: true,
    notes:
      "Captures Ctrl+B by default; inline images & OSC notifications need allow-passthrough.",
  },
  {
    name: "Zellij",
    kittyKeyboard: true,
    hyperlinks: true,
    notifications: false,
    truecolor: true,
    inlineImages: "sixel",
    osc52: true,
    syncOutput: true,
    notes:
      "Captures Ctrl+P (pane), Ctrl+O (session), and Ctrl+G (lock) in default mode.",
  },
];

export type ColorMode = "truecolor" | "ansi256" | "basic";

// Optimistic when capabilities === null (probe still in flight or minimal unit test without overrides).
export const hasKittyKeyboard = (caps: TerminalCapabilities | null): boolean =>
  caps === null || caps.kitty_keyboard;
export const hasHyperlinks = (caps: TerminalCapabilities | null): boolean =>
  caps === null || caps.hyperlinks;
export const hasNotifications = (caps: TerminalCapabilities | null): boolean =>
  caps === null || caps.notifications;

/** OSC 777 for Rex, which shows it, while OpenTUI does not know Rex and sends it nothing. Null: OpenTUI's own way. */
export const rexNotification = (
  caps: TerminalCapabilities | null,
  message: string,
): string | null =>
  caps?.terminal.name.toLowerCase() === "rex" && !caps.notifications
    ? `\x1b]777;notify;habi;${message.replace(/\p{Cc}+/gu, " ")}\x1b\\`
    : null;
export const hasClipboard = (caps: TerminalCapabilities | null): boolean =>
  caps === null || caps.osc52;
export const hasSyncOutput = (caps: TerminalCapabilities | null): boolean =>
  caps === null || caps.sync;

/** Inline image graphics require Kitty graphics or Sixel and cannot pass through tmux by default. */
export const hasInlineImages = (caps: TerminalCapabilities | null): boolean =>
  caps === null ||
  ((caps.kitty_graphics || caps.sixel) && caps.multiplexer !== "tmux");

export function colorMode(caps: TerminalCapabilities | null): ColorMode {
  if (caps === null || caps.rgb) return "truecolor";
  return caps.ansi256 ? "ansi256" : "basic";
}

/** Label for the alternate steer/queue key in Composer and help hints. */
export const otherFollowUpKey = (caps: TerminalCapabilities | null): string =>
  hasKittyKeyboard(caps) ? "⌘/^Enter" : "Ctrl+X";

export function copyFallbackMessage(
  caps: TerminalCapabilities | null,
): string | null {
  if (hasClipboard(caps)) return null;
  return "This terminal lacks OSC 52 clipboard support — select text with your mouse (or Shift+drag) to copy.";
}

/** Warnings about habi bindings captured by an active terminal multiplexer (SPEC-phase3 section 5). */
export function multiplexerWarnings(
  caps: TerminalCapabilities | null,
): string[] {
  if (!caps) return [];
  if (caps.multiplexer === "tmux") {
    return [
      "tmux captures Ctrl+B by default (habi's sidebar toggle) — press Ctrl+B twice or open Ctrl+K › toggle sidebar.",
      "tmux blocks inline image protocols by default — habi shows image placeholders (press o to view).",
    ];
  }
  if (caps.multiplexer === "zellij") {
    return [
      "Zellij captures Ctrl+P (permission mode), Ctrl+O (plan mode), and Ctrl+G (git diff) in normal mode — use Zellij locked mode or Ctrl+K command palette.",
    ];
  }
  return [];
}

/**
 * Best-effort environment inference for non-TUI commands (such as `habi doctor`) that do not
 * mount an OpenTUI renderer. Matches TERM_PROGRAM, TERM, COLORTERM, and multiplexer env vars.
 */
export function detectCapabilitiesFromEnv(
  env: Record<string, string | undefined> = process.env,
): TerminalCapabilities {
  const term = (env.TERM ?? "").toLowerCase();
  const program = (env.TERM_PROGRAM ?? "").toLowerCase();
  const colorterm = (env.COLORTERM ?? "").toLowerCase();

  const multiplexer: TerminalMultiplexer = env.TMUX
    ? "tmux"
    : env.ZELLIJ || env.ZELLIJ_SESSION_NAME
      ? "zellij"
      : term.startsWith("screen")
        ? "screen"
        : "none";

  const entry =
    env.GHOSTTY_RESOURCES_DIR ||
    program === "ghostty" ||
    term === "xterm-ghostty"
      ? findEntry("Ghostty")
      : env.KITTY_WINDOW_ID || term === "xterm-kitty"
        ? findEntry("Kitty")
        : program === "iterm.app" || env.ITERM_SESSION_ID
          ? findEntry("iTerm2")
          : program === "wezterm" || env.WEZTERM_EXECUTABLE
            ? findEntry("WezTerm")
            : program === "alacritty" || term === "alacritty"
              ? findEntry("Alacritty")
              : program === "apple_terminal"
                ? findEntry("macOS Terminal")
                : program === "warpterminal" || env.WARP_IS_LOCAL_SHELL_SESSION
                  ? findEntry("Warp")
                  : program === "vscode"
                    ? findEntry("VS Code")
                    : env.WT_SESSION
                      ? findEntry("Windows Terminal")
                      : program === "rex"
                        ? findEntry("Rex")
                        : null;

  const rgb =
    colorterm === "truecolor" ||
    colorterm === "24bit" ||
    (entry?.truecolor ?? false);
  const ansi256 =
    rgb || term.includes("256color") || entry?.name === "macOS Terminal";
  const kittyGraphics =
    entry?.inlineImages === "kitty" || entry?.inlineImages === "both";
  const sixel =
    entry?.inlineImages === "sixel" || entry?.inlineImages === "both";
  const osc52 = entry?.osc52 ?? false;

  return {
    kitty_keyboard: (entry?.kittyKeyboard ?? false) && multiplexer !== "tmux",
    kitty_graphics: kittyGraphics && multiplexer !== "tmux",
    sixel: sixel && multiplexer !== "tmux",
    rgb,
    ansi256,
    unicode: "unicode",
    sgr_pixels: false,
    color_scheme_updates: false,
    explicit_width: false,
    scaled_text: false,
    focus_tracking: true,
    sync: entry?.syncOutput ?? false,
    bracketed_paste: true,
    hyperlinks: entry?.hyperlinks ?? false,
    osc52,
    osc52_support: osc52 ? "supported" : "unknown",
    notifications: (entry?.notifications ?? false) && multiplexer === "none",
    explicit_cursor_positioning: false,
    remote: Boolean(env.SSH_CONNECTION || env.SSH_TTY),
    program_status: false,
    multiplexer,
    image_protocol: "auto",
    terminal: {
      name: entry?.name ?? (env.TERM_PROGRAM || env.TERM || "unknown"),
      version: env.TERM_PROGRAM_VERSION ?? "",
      from_xtversion: false,
    },
  };
}

const findEntry = (name: string) =>
  TERMINAL_SUPPORT_TABLE.find((e) => e.name === name) ?? null;
