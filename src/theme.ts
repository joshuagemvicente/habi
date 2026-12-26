// All colours, text styles, and glyphs live here. Components get them through useTheme()/useGlyphs(), never raw hex or TextAttributes.
import {
  SyntaxStyle,
  TextAttributes,
  type BorderCharacters,
  type NativeResourceOwner,
} from "@opentui/core";

/**
 * Semantic terminal type scale (SPEC-phase3 step 26):
 * Every screen, dialog, and component uses these roles instead of raw TextAttributes.
 */
export const textStyle = {
  title: TextAttributes.BOLD,
  heading: TextAttributes.BOLD,
  body: TextAttributes.NONE,
  muted: TextAttributes.DIM,
  code: TextAttributes.NONE,
  key: TextAttributes.BOLD,
  emphasis: TextAttributes.ITALIC,
  link: TextAttributes.UNDERLINE,
} as const;

export type TextRole = keyof typeof textStyle;

export type ThemeMode = "dark" | "light";

/** One colour per letter of "ultrathink" and "ultracode"; at least 4.5:1 on every theme's backgrounds of the mode. */
export const RAINBOW: Record<ThemeMode, readonly string[]> = {
  dark: [
    "#ff8f8f",
    "#ffb066",
    "#f2d45c",
    "#8fdc8f",
    "#6fd3e0",
    "#8fb8ff",
    "#d3a6ff",
  ],
  light: [
    "#b3202a",
    "#9a4a00",
    "#775800",
    "#256b25",
    "#00666f",
    "#1f4fc4",
    "#7a2fb8",
  ],
};

export interface AppTheme {
  name: string;
  mode: ThemeMode;
  bg: { base: string; surface: string; overlay: string; user: string };
  text: { primary: string; muted: string; accent: string };
  border: { default: string; focused: string };
  status: { success: string; warning: string; error: string };
}

export const themes: Record<ThemeMode, AppTheme> = {
  dark: {
    name: "Midnight",
    mode: "dark",
    bg: {
      base: "#1a1814",
      surface: "#24211b",
      overlay: "#3a3428",
      user: "#322d26",
    },
    text: { primary: "#d8d4cc", muted: "#8a8578", accent: "#ffb454" },
    border: { default: "#4a463e", focused: "#ffb454" },
    status: { success: "#8fbf7f", warning: "#e6c15a", error: "#e06c5a" },
  },
  light: {
    name: "Daylight",
    mode: "light",
    bg: {
      base: "#faf8f4",
      surface: "#f0ece4",
      overlay: "#e4ddd0",
      user: "#eae4d8",
    },
    text: { primary: "#2b2822", muted: "#7a7468", accent: "#b06a00" },
    border: { default: "#c9c2b4", focused: "#b06a00" },
    status: { success: "#3f7a32", warning: "#946b00", error: "#b3372a" },
  },
};

export type ThemeId =
  | "auto"
  | "catppuccin"
  | "tokyonight"
  | "vesper"
  | "gruvbox"
  | "dracula"
  | "nord"
  | "rosepine"
  | "kanagawa"
  | "onedark"
  | "catppuccin-latte";

export type ThemePreset = {
  id: Exclude<ThemeId, "auto">;
  label: string;
  tagline: string;
  theme: AppTheme;
};

/** The 10 most-used developer & vibecoder themes, plus "auto" (Midnight / Daylight following the terminal). */
export const themePresets: ThemePreset[] = [
  {
    id: "catppuccin",
    label: "Catppuccin Mocha",
    tagline: "soothing pastels on deep indigo",
    theme: {
      name: "Catppuccin Mocha",
      mode: "dark",
      bg: {
        base: "#1e1e2e",
        surface: "#181825",
        overlay: "#313244",
        user: "#2a2b3d",
      },
      text: { primary: "#cdd6f4", muted: "#a6adc8", accent: "#cba6f7" },
      border: { default: "#45475a", focused: "#cba6f7" },
      status: { success: "#a6e3a1", warning: "#f9e2af", error: "#f38ba8" },
    },
  },
  {
    id: "tokyonight",
    label: "Tokyo Night",
    tagline: "neon noir indigo and electric blue",
    theme: {
      name: "Tokyo Night",
      mode: "dark",
      bg: {
        base: "#1a1b26",
        surface: "#16161e",
        overlay: "#292e42",
        user: "#24283b",
      },
      text: { primary: "#c0caf5", muted: "#737aa2", accent: "#7aa2f7" },
      border: { default: "#3b4261", focused: "#7aa2f7" },
      status: { success: "#9ece6a", warning: "#e0af68", error: "#f7768e" },
    },
  },
  {
    id: "vesper",
    label: "Vesper",
    tagline: "OLED black with warm peach and mint",
    theme: {
      name: "Vesper",
      mode: "dark",
      bg: {
        base: "#101010",
        surface: "#161616",
        overlay: "#282828",
        user: "#1f1f1f",
      },
      text: { primary: "#ffffff", muted: "#a0a0a0", accent: "#ffc799" },
      border: { default: "#343434", focused: "#ffc799" },
      status: { success: "#99ffe4", warning: "#ffc799", error: "#ff8080" },
    },
  },
  {
    id: "gruvbox",
    label: "Gruvbox Dark",
    tagline: "warm retro groove, easy on the eyes",
    theme: {
      name: "Gruvbox Dark",
      mode: "dark",
      bg: {
        base: "#282828",
        surface: "#1d2021",
        overlay: "#3c3836",
        user: "#32302f",
      },
      text: { primary: "#ebdbb2", muted: "#a89984", accent: "#fabd2f" },
      border: { default: "#504945", focused: "#fabd2f" },
      status: { success: "#b8bb26", warning: "#fe8019", error: "#fb4934" },
    },
  },
  {
    id: "dracula",
    label: "Dracula",
    tagline: "high-contrast violet, purple and neon green",
    theme: {
      name: "Dracula",
      mode: "dark",
      bg: {
        base: "#282a36",
        surface: "#21222c",
        overlay: "#44475a",
        user: "#343746",
      },
      text: { primary: "#f8f8f2", muted: "#8b97c1", accent: "#bd93f9" },
      border: { default: "#44475a", focused: "#bd93f9" },
      status: { success: "#50fa7b", warning: "#f1fa8c", error: "#ff5555" },
    },
  },
  {
    id: "nord",
    label: "Nord",
    tagline: "calm arctic frost and slate minimalism",
    theme: {
      name: "Nord",
      mode: "dark",
      bg: {
        base: "#2e3440",
        surface: "#272c36",
        overlay: "#434c5e",
        user: "#3b4252",
      },
      text: { primary: "#eceff4", muted: "#9aa5ba", accent: "#88c0d0" },
      border: { default: "#4c566a", focused: "#88c0d0" },
      status: { success: "#a3be8c", warning: "#ebcb8b", error: "#bf616a" },
    },
  },
  {
    id: "rosepine",
    label: "Rosé Pine",
    tagline: "low-glare dusky rose, gold and pine",
    theme: {
      name: "Rosé Pine",
      mode: "dark",
      bg: {
        base: "#191724",
        surface: "#1f1d2e",
        overlay: "#26233a",
        user: "#2a273f",
      },
      text: { primary: "#e0def4", muted: "#908caa", accent: "#ebbcba" },
      border: { default: "#403d52", focused: "#ebbcba" },
      status: { success: "#9ccfd8", warning: "#f6c177", error: "#eb6f92" },
    },
  },
  {
    id: "kanagawa",
    label: "Kanagawa",
    tagline: "Hokusai ink-blue and warm paper",
    theme: {
      name: "Kanagawa",
      mode: "dark",
      bg: {
        base: "#1f1f28",
        surface: "#16161d",
        overlay: "#363646",
        user: "#2a2a37",
      },
      text: { primary: "#dcd7ba", muted: "#938aa9", accent: "#7e9cd8" },
      border: { default: "#54546d", focused: "#7e9cd8" },
      status: { success: "#98bb6c", warning: "#e6c384", error: "#e46876" },
    },
  },
  {
    id: "onedark",
    label: "One Dark",
    tagline: "classic balanced charcoal and sky blue",
    theme: {
      name: "One Dark",
      mode: "dark",
      bg: {
        base: "#282c34",
        surface: "#21252b",
        overlay: "#3e4451",
        user: "#323842",
      },
      text: { primary: "#abb2bf", muted: "#7f848e", accent: "#61afef" },
      border: { default: "#4b5263", focused: "#61afef" },
      status: { success: "#98c379", warning: "#e5c07b", error: "#e06c75" },
    },
  },
  {
    id: "catppuccin-latte",
    label: "Catppuccin Latte",
    tagline: "crisp light-mode pastels for daytime",
    theme: {
      name: "Catppuccin Latte",
      mode: "light",
      bg: {
        base: "#eff1f5",
        surface: "#e6e9ef",
        overlay: "#ccd0da",
        user: "#dce0e8",
      },
      text: { primary: "#4c4f69", muted: "#6c6f85", accent: "#8839ef" },
      border: { default: "#bcc0cc", focused: "#8839ef" },
      status: { success: "#40a02b", warning: "#df8e1d", error: "#d20f39" },
    },
  },
];

/** All selectable theme options (Auto + the 10 curated presets), for Settings and /theme. */
export const themeOptions: { id: ThemeId; label: string; tagline: string }[] = [
  {
    id: "auto",
    label: "Auto (terminal)",
    tagline: "follows terminal dark / light",
  },
  ...themePresets.map(({ id, label, tagline }) => ({ id, label, tagline })),
];

export function resolveTheme(id: ThemeId, terminalMode: ThemeMode): AppTheme {
  if (id === "auto") return themes[terminalMode];
  return themePresets.find((p) => p.id === id)?.theme ?? themes[terminalMode];
}

export type GlyphMode = "unicode" | "ascii";

export const asciiBorderChars: BorderCharacters = {
  topLeft: "+",
  topRight: "+",
  bottomLeft: "+",
  bottomRight: "+",
  horizontal: "-",
  vertical: "|",
  topT: "+",
  bottomT: "+",
  leftT: "+",
  rightT: "+",
  cross: "+",
};

export type GlyphSet = {
  idle: string;
  running: string;
  waiting: string;
  error: string;
  done: string;
  rejected: string;
  unread: string;
  user: string;
  focus: string;
  image: string;
  paste: string;
  folded: string;
  unfolded: string;
  cursor: string;
  permission: string;
  task: string;
  pinned: string;
  reply: string;
  prompt: string;
  sep: string;
  bar: string;
  ellipsis: string;
  close: string;
  warning: string;
  spinner: readonly string[];
  borderChars?: BorderCharacters;
};

/** Unified glyph sets with Unicode (default) and pure ASCII choices (SPEC-phase3 step 27). */
export const glyphSets: Record<GlyphMode, GlyphSet> = {
  unicode: {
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
    paste: "▤",
    folded: "▸",
    unfolded: "▾",
    cursor: "▶",
    permission: "◈",
    task: "⧉",
    pinned: "▴",
    reply: "●",
    prompt: "❯",
    sep: "·",
    bar: "│",
    ellipsis: "…",
    close: "×",
    warning: "⚠",
    spinner: ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"],
  },
  ascii: {
    idle: "o",
    running: "*",
    waiting: "!",
    error: "x",
    done: "+",
    rejected: "-",
    unread: "*",
    user: "|",
    focus: ">",
    image: "[img]",
    paste: "[txt]",
    folded: ">",
    unfolded: "v",
    cursor: ">",
    permission: "#",
    task: "@",
    pinned: "^",
    reply: "*",
    prompt: ">",
    sep: "|",
    bar: "|",
    ellipsis: "...",
    close: "x",
    warning: "!",
    spinner: ["-", "\\", "|", "/"],
    borderChars: asciiBorderChars,
  },
};

/** Default Unicode glyph set; reactive components should call useGlyphs(). */
export const glyph: GlyphSet = glyphSets.unicode;

/**
 * Colours for markdown and code blocks, made from the theme. Scope names are tree-sitter's
 * (keyword, string, …) plus the markdown ones OpenTUI asks for (markup.*, conceal).
 * owner: renderer.nativeScene (README example; the renderer itself is not an owner).
 */
export function createSyntaxStyle(
  theme: AppTheme,
  owner: NativeResourceOwner,
): SyntaxStyle {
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
