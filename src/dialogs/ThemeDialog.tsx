import { useKeyboard } from "@opentui/react";
import { useEffect, useState } from "react";
import { Backdrop } from "../components/Backdrop";
import { Clickable } from "../components/Clickable";
import { useGlyphs, useTheme } from "../hooks/useTheme";
import { resolveTheme, themeOptions, type ThemeId, textStyle } from "../theme";

/**
 * Floating theme picker with 4-dot colour swatches and live preview (/theme or F5 › switch theme).
 * Moving ↑/↓ previews each theme live behind the dialog; Enter saves; Esc reverts.
 */
export function ThemeDialog(props: {
  current: ThemeId;
  dialogWidth: number;
  onPreview: (id: ThemeId | null) => void;
  onPick: (id: ThemeId) => void;
}) {
  const theme = useTheme();
  const g = useGlyphs();
  const [cursor, setCursor] = useState(() =>
    Math.max(
      0,
      themeOptions.findIndex((o) => o.id === props.current),
    ),
  );

  const { onPreview } = props;
  useEffect(() => {
    onPreview(themeOptions[cursor]!.id);
    return () => onPreview(null);
  }, [cursor, onPreview]);

  useKeyboard((key) => {
    const step =
      key.name === "down" || key.name === "j"
        ? 1
        : key.name === "up" || key.name === "k"
          ? -1
          : 0;
    if (step)
      return setCursor(
        (c) => (c + step + themeOptions.length) % themeOptions.length,
      );
    if (key.name === "return") props.onPick(themeOptions[cursor]!.id);
  });

  return (
    <Backdrop zIndex={20}>
      <box
        width={Math.min(68, props.dialogWidth - 4)}
        border
        borderStyle="rounded"
        borderColor={theme.border.focused}
        backgroundColor={theme.bg.overlay}
        flexDirection="column"
        paddingLeft={2}
        paddingRight={2}
        paddingTop={1}
        paddingBottom={1}
        title=" Theme "
      >
        <text fg={theme.text.muted}>↑↓ preview · Enter apply · Esc revert</text>
        <box flexDirection="column" flexShrink={0} marginTop={1}>
          {themeOptions.map((opt, i) => {
            const on = i === cursor;
            const palette = resolveTheme(opt.id, theme.mode);
            return (
              <Clickable
                key={opt.id}
                flexDirection="row"
                flexShrink={0}
                backgroundColor={on ? theme.bg.surface : undefined}
                onClick={() => props.onPick(opt.id)}
              >
                <text flexGrow={1} wrapMode="none" truncate>
                  <span
                    fg={on ? theme.text.accent : theme.text.primary}
                    attributes={on ? textStyle.heading : 0}
                  >
                    {`${on ? g.cursor : " "} ${opt.label}`}
                  </span>
                  {opt.id === props.current && (
                    <span fg={theme.text.muted}>{" (now)"}</span>
                  )}
                  <span fg={theme.text.muted}>{`  ${opt.tagline}`}</span>
                </text>
                <text flexShrink={0}>
                  {"  "}
                  <span fg={palette.text.accent}>●</span>
                  <span fg={palette.status.success}>●</span>
                  <span fg={palette.status.warning}>●</span>
                  <span fg={palette.status.error}>●</span>
                </text>
              </Clickable>
            );
          })}
        </box>
      </box>
    </Backdrop>
  );
}
