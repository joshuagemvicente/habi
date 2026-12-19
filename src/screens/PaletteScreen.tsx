import { TextAttributes } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import { useState } from "react";
import { Clickable } from "../components/Clickable";
import { Pane } from "../components/Pane";
import { useTheme } from "../hooks/useTheme";
import { keyHelp, type PaletteAction } from "../keys";
import { glyph } from "../theme";

// SPEC-phase2 step 23, as T3 Code's mod+K: every action that has a key, from keyHelp, so a new key shows here and in F1.
const actions = keyHelp.filter((k): k is typeof k & { action: PaletteAction } => Boolean(k.action));

export function PaletteScreen(props: { onRun: (action: PaletteAction) => void }) {
  const theme = useTheme();
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const shown = actions.filter((a) => `${a.label} ${a.keys}`.toLowerCase().includes(query.trim().toLowerCase()));
  const at = Math.min(cursor, Math.max(0, shown.length - 1));
  useKeyboard((key) => {
    if (key.name === "down" || key.name === "up") return setCursor(Math.min(shown.length - 1, Math.max(0, at + (key.name === "down" ? 1 : -1))));
    if (key.name === "return" && shown[at]) props.onRun(shown[at]!.action);
  });
  return (
    <Pane title="Command palette" flexGrow={1} focused>
      <text attributes={TextAttributes.DIM}>Type to filter · ↑↓ choose · Enter run · Esc back</text>
      <input focused placeholder="Search actions…" value={query} onInput={(v) => (setQuery(v), setCursor(0))} />
      <box flexDirection="column" flexShrink={0} marginTop={1}>
        {shown.map((a, i) => (
          <Clickable key={a.action} flexShrink={0} backgroundColor={i === at ? theme.bg.overlay : undefined} onClick={() => props.onRun(a.action)}>
            <text fg={i === at ? theme.text.accent : undefined}>
              {`${i === at ? glyph.cursor : " "} ${a.label}`}
              <span attributes={TextAttributes.DIM}>{`  ${a.keys}`}</span>
            </text>
          </Clickable>
        ))}
        {!shown.length && <text attributes={TextAttributes.DIM}>No action matches.</text>}
      </box>
    </Pane>
  );
}
