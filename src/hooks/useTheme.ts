import type { ThemeMode as TerminalThemeMode } from "@opentui/core";
import { useRenderer } from "@opentui/react";
import { createContext, createElement, useContext, useEffect, useState, type ReactNode } from "react";
import { resolveTheme, themes, type AppTheme, type ThemeId } from "../theme";

const ThemeContext = createContext<AppTheme>(themes.dark);

/**
 * Provides the active AppTheme: follows the terminal's dark/light mode for "auto", or applies one
 * of the 10 built-in developer/vibecoder themes (painting the renderer background to its base colour).
 * NOTE: one theme_mode listener for the whole app; one per component passed Node's limit of 10
 * and printed a MaxListenersExceeded warning over the screen.
 */
export function ThemeProvider(props: { themeId?: ThemeId; children: ReactNode }) {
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

  useEffect(() => {
    renderer.setBackgroundColor(id === "auto" ? "transparent" : theme.bg.base);
  }, [renderer, id, theme.bg.base]);

  return createElement(ThemeContext.Provider, { value: theme }, props.children);
}

/** The colours for the current theme. */
export function useTheme(): AppTheme {
  return useContext(ThemeContext);
}
