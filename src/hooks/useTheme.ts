import type { ThemeMode as TerminalThemeMode } from "@opentui/core";
import { useRenderer } from "@opentui/react";
import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import {
  glyphSets,
  resolveTheme,
  themes,
  type AppTheme,
  type GlyphMode,
  type GlyphSet,
  type ThemeId,
} from "../theme";

const ThemeContext = createContext<AppTheme>(themes.dark);
const GlyphContext = createContext<GlyphSet>(glyphSets.unicode);

/**
 * Provides the active AppTheme and GlyphSet: follows the terminal's dark/light mode for "auto",
 * or applies one of the 10 built-in developer/vibecoder themes (painting the renderer background).
 * NOTE: one theme_mode listener for the whole app; one per component passed Node's limit of 10
 * and printed a MaxListenersExceeded warning over the screen.
 */
export function ThemeProvider(props: {
  themeId?: ThemeId;
  glyphMode?: GlyphMode;
  children: ReactNode;
}) {
  const renderer = useRenderer();
  const [mode, setMode] = useState(renderer.themeMode ?? "dark");

  useEffect(() => {
    const onChange = (next: TerminalThemeMode) => {
      if (next) setMode(next);
    };
    renderer.on("theme_mode", onChange);
    return () => {
      renderer.off("theme_mode", onChange);
    };
  }, [renderer]);

  const id = props.themeId ?? "auto";
  const theme = resolveTheme(id, mode);
  const glyphs = glyphSets[props.glyphMode ?? "unicode"];

  useEffect(() => {
    renderer.setBackgroundColor(id === "auto" ? "transparent" : theme.bg.base);
  }, [renderer, id, theme.bg.base]);

  return createElement(
    ThemeContext.Provider,
    { value: theme },
    createElement(GlyphContext.Provider, { value: glyphs }, props.children),
  );
}

/** The colours for the current theme. */
export function useTheme(): AppTheme {
  return useContext(ThemeContext);
}

/** The active glyph set (unicode or ascii, from settings.glyphs). */
export function useGlyphs(): GlyphSet {
  return useContext(GlyphContext);
}
