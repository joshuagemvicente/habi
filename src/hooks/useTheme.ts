import type { ThemeMode as TerminalThemeMode } from "@opentui/core";
import { useRenderer } from "@opentui/react";
import { useEffect, useState } from "react";
import { themes, type AppTheme, type ThemeMode } from "../theme";

/** "dark" or "light", following the terminal. Falls back to dark when the terminal doesn't say. */
export function useThemeMode(): ThemeMode {
  const renderer = useRenderer();
  const [mode, setMode] = useState<ThemeMode>(renderer.themeMode ?? "dark");

  useEffect(() => {
    const onChange = (next: TerminalThemeMode) => {
      if (next) setMode(next);
    };
    renderer.on("theme_mode", onChange);
    return () => {
      renderer.off("theme_mode", onChange);
    };
  }, [renderer]);

  return mode;
}

/** The colours for the current terminal theme. */
export function useTheme(): AppTheme {
  return themes[useThemeMode()];
}
