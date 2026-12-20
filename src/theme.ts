// All colours live here. Components get them through useTheme(), never as hex values.
import { SyntaxStyle } from "@opentui/core";
import type { NativeResourceOwner } from "@opentui/core";

export type ThemeMode = "dark" | "light";

export interface AppTheme {
  name: string;
  bg: { base: string; surface: string; overlay: string; user: string };
  text: { primary: string; muted: string; accent: string };
  border: { default: string; focused: string };
  status: { success: string; warning: string; error: string };
}

export const themes: Record<ThemeMode, AppTheme> = {
  dark: {
    name: "Midnight",
    bg: { base: "#1a1814", surface: "#24211b", overlay: "#3a3428", user: "#322d26" },
    text: { primary: "#d8d4cc", muted: "#8a8578", accent: "#ffb454" },
    border: { default: "#4a463e", focused: "#ffb454" },
    status: { success: "#8fbf7f", warning: "#e6c15a", error: "#e06c5a" },
  },
  light: {
    name: "Daylight",
    bg: { base: "#faf8f4", surface: "#f0ece4", overlay: "#e4ddd0", user: "#eae4d8" },
    text: { primary: "#2b2822", muted: "#7a7468", accent: "#b06a00" },
    border: { default: "#c9c2b4", focused: "#b06a00" },
    status: { success: "#3f7a32", warning: "#946b00", error: "#b3372a" },
  },
};

/** Status and focus symbols, so meaning never relies on colour alone. */
export const glyph = {
  idle: "○",
  running: "◐",
  waiting: "◆",
  error: "✕",
  done: "✓",
  rejected: "⊘",
  unread: "•",
  user: "┃",
  focus: "▸",
  image: "▣",
  folded: "▸",
  unfolded: "▾",
  cursor: "▶",
  permission: "◈",
  task: "⧉",
  pinned: "▴",
  reply: "●",
};

/**
 * Colours for markdown and code blocks, made from the theme. Scope names are tree-sitter's
 * (keyword, string, …) plus the markdown ones OpenTUI asks for (markup.*, conceal).
 * owner: renderer.nativeScene (README example; the renderer itself is not an owner).
 */
export function createSyntaxStyle(theme: AppTheme, owner: NativeResourceOwner): SyntaxStyle {
  const { text, status } = theme;
  return SyntaxStyle.fromStyles(
    {
      default: { fg: text.primary },
      keyword: { fg: text.accent, bold: true },
      string: { fg: status.success },
      number: { fg: status.warning },
      comment: { fg: text.muted, italic: true },
      function: { fg: text.primary, bold: true },
      type: { fg: status.warning },
      operator: { fg: text.muted },
      punctuation: { fg: text.muted },
      "markup.heading": { fg: text.accent, bold: true },
      "markup.raw": { fg: text.accent },
      "markup.list": { fg: text.muted },
      "markup.quote": { fg: text.muted, italic: true },
      "markup.link.label": { fg: text.accent, underline: true },
      "markup.link.url": { fg: text.muted, underline: true },
      "markup.strikethrough": { strikethrough: true },
      conceal: { fg: text.muted },
    },
    owner,
  );
}
