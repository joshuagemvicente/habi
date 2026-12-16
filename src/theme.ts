// All colours live here. Components get them through useTheme(), never as hex values.

export type ThemeMode = "dark" | "light";

export interface AppTheme {
  name: string;
  bg: { base: string; surface: string; overlay: string };
  text: { primary: string; muted: string; accent: string };
  border: { default: string; focused: string };
  status: { success: string; warning: string; error: string };
}

export const themes: Record<ThemeMode, AppTheme> = {
  dark: {
    name: "Midnight",
    bg: { base: "#1a1814", surface: "#24211b", overlay: "#3a3428" },
    text: { primary: "#d8d4cc", muted: "#8a8578", accent: "#ffb454" },
    border: { default: "#4a463e", focused: "#ffb454" },
    status: { success: "#8fbf7f", warning: "#e6c15a", error: "#e06c5a" },
  },
  light: {
    name: "Daylight",
    bg: { base: "#faf8f4", surface: "#f0ece4", overlay: "#e4ddd0" },
    text: { primary: "#2b2822", muted: "#7a7468", accent: "#b06a00" },
    border: { default: "#c9c2b4", focused: "#b06a00" },
    status: { success: "#3f7a32", warning: "#946b00", error: "#b3372a" },
  },
};

/** Status and focus symbols, so meaning never relies on colour alone. */
export const glyph = { idle: "○", running: "◐", waiting: "◆", error: "✕", done: "✓", unread: "•", user: "›", focus: "▸" };

// TODO: [later] a SyntaxStyle per theme for <markdown> and <code> blocks.
// Create it with SyntaxStyle.fromStyles(...) once per renderer, and destroy the old one when the theme changes.
