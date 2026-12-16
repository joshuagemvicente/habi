import type { SyntaxStyle } from "@opentui/core";
import { useRenderer } from "@opentui/react";
import { useEffect, useMemo } from "react";
import { createSyntaxStyle } from "../theme";
import { useTheme } from "./useTheme";

/**
 * Syntax colours for markdown and code, made once per theme and destroyed when it changes.
 * TODO: [phase 1, step 3] move into state/store.tsx so one instance serves the whole app (spec section 7).
 */
export function useSyntaxStyle(): SyntaxStyle {
  const renderer = useRenderer();
  const theme = useTheme();
  const style = useMemo(() => createSyntaxStyle(theme, renderer.nativeScene!), [theme, renderer]);
  useEffect(() => () => style.destroy(), [style]);
  return style;
}
