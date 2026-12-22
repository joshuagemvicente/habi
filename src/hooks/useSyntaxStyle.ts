import type { SyntaxStyle } from "@opentui/core";
import { useRenderer } from "@opentui/react";
import { useEffect, useMemo } from "react";
import { createSyntaxStyle } from "../theme";
import { useTheme } from "./useTheme";

/**
 * Syntax colours for markdown and code, made once per theme and destroyed when it changes.
 * PERF: Transcript remounts per thread, so a thread switch makes a new style. Move it into state/store.tsx
 * if a profile shows the cost.
 */
export function useSyntaxStyle(): SyntaxStyle {
  const renderer = useRenderer();
  const theme = useTheme();
  const style = useMemo(
    () => createSyntaxStyle(theme, renderer.nativeScene!),
    [theme, renderer],
  );
  useEffect(() => () => style.destroy(), [style]);
  return style;
}
