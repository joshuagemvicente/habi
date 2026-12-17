import type { ThemeMode as TerminalThemeMode } from "@opentui/core";
import { useRenderer } from "@opentui/react";
import { createContext, createElement, useContext, useEffect, useState, type ReactNode } from "react";
import { themes, type AppTheme } from "../theme";

const ThemeContext = createContext<AppTheme>(themes.dark);

/** Follows the terminal's dark or light mode. Falls back to dark when the terminal doesn't say.
 * NOTE: one theme_mode listener for the whole app; one per component passed Node's limit of 10
 * and printed a MaxListenersExceeded warning over the screen. */
export function ThemeProvider(props: { children: ReactNode }) {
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

  return createElement(ThemeContext.Provider, { value: themes[mode] }, props.children);
}

/** The colours for the current terminal theme. */
export function useTheme(): AppTheme {
  return useContext(ThemeContext);
}
