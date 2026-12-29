import { useKeyboard } from "@opentui/react";
import { useState } from "react";
import { Backdrop } from "../components/Backdrop";
import { Clickable } from "../components/Clickable";
import { useAppHeight } from "../components/DevBanner";
import { Pane } from "../components/Pane";
import { useKeymap } from "../hooks/useKeymap";
import { useGlyphs, useTheme } from "../hooks/useTheme";
import type { PaletteAction } from "../keys";
import { textStyle } from "../theme";

// SPEC-phase2 step 23, as T3 Code's mod+K: every action that has a key, from the active keymap, so rebound keys show here and in F1.
export function PaletteDialog(props: {
  onRun: (action: PaletteAction) => void;
  dialogWidth?: number;
}) {
  const theme = useTheme();
  const g = useGlyphs();
  const keymap = useKeymap();
  const actions = keymap.help.filter(
    (k): k is typeof k & { action: PaletteAction } => Boolean(k.action),
  );
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const shown = actions.filter((a) =>
    `${a.palette ?? a.label} ${a.label} ${a.keys}`
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const at = Math.min(cursor, Math.max(0, shown.length - 1));
  const room = Math.max(1, useAppHeight() - 9); // the rows left by the border, padding, search and hint
  const start = Math.max(0, at - room + 1); // the chosen action stays in view
  useKeyboard((key) => {
    if (key.name === "down" || key.name === "up")
      return setCursor(
        Math.min(
          shown.length - 1,
          Math.max(0, at + (key.name === "down" ? 1 : -1)),
        ),
      );
    if (key.name === "return" && shown[at]) props.onRun(shown[at]!.action);
  });

  const body = (
    <>
      <box
        flexDirection="row"
        flexShrink={0}
        border={["bottom"]}
        borderStyle="single"
        borderColor={theme.border.default}
        paddingBottom={0}
      >
        <text fg={theme.text.accent}>{"/ "}</text>
        <input
          flexGrow={1}
          focused
          placeholder="Search actions…"
          value={query}
          onInput={(v) => (setQuery(v), setCursor(0))}
        />
      </box>
      <box flexDirection="column" flexShrink={0} marginTop={1}>
        {shown.slice(start, start + room).map((a) => (
          <Clickable
            key={a.action}
            flexDirection="row"
            flexShrink={0}
            backgroundColor={a === shown[at] ? theme.bg.surface : undefined}
            onClick={() => props.onRun(a.action)}
          >
            <text
              flexGrow={1}
              fg={a === shown[at] ? theme.text.accent : theme.text.primary}
              wrapMode="none"
              truncate
            >
              {`${a === shown[at] ? g.cursor : " "} ${a.palette ?? a.label}`}
            </text>
            <text
              flexShrink={0}
              attributes={textStyle.muted}
            >{`  ${a.keys}`}</text>
          </Clickable>
        ))}
        {!shown.length && (
          <text attributes={textStyle.muted}>No action matches.</text>
        )}
      </box>
      <text marginTop={1} attributes={textStyle.muted}>
        ↑↓ choose · Enter run · Esc close
      </text>
    </>
  );

  if (props.dialogWidth) {
    return (
      <Backdrop zIndex={20}>
        <box
          width={Math.min(64, props.dialogWidth - 4)}
          border
          borderStyle="rounded"
          customBorderChars={g.borderChars}
          borderColor={theme.border.focused}
          backgroundColor={theme.bg.overlay}
          flexDirection="column"
          paddingLeft={2}
          paddingRight={2}
          paddingTop={1}
          paddingBottom={1}
          title=" Command palette "
        >
          {body}
        </box>
      </Backdrop>
    );
  }

  return (
    <Pane title="Command palette" flexGrow={1} focused>
      {body}
    </Pane>
  );
}
