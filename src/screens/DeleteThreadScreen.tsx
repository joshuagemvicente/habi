import { TextAttributes } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import { useState } from "react";
import { Clickable } from "../components/Clickable";
import { Pane } from "../components/Pane";
import { useTheme } from "../hooks/useTheme";
import { glyph } from "../theme";

/** Asks before a thread and its messages go. y deletes; n or Esc (in app.tsx) keeps it. */
export function DeleteThreadScreen(props: { title: string; childCount?: number; onDelete: () => void; onKeep: () => void }) {
  const theme = useTheme();
  const choices = [
    { name: "Keep", pick: props.onKeep },
    { name: "Delete", pick: props.onDelete },
  ];
  const [cursor, setCursor] = useState(0); // Keep: a stray Enter never deletes

  useKeyboard((key) => {
    if (key.name === "y") return props.onDelete();
    if (key.name === "n") return props.onKeep();
    if (key.name === "up" || key.name === "k") return setCursor(0);
    if (key.name === "down" || key.name === "j") return setCursor(1);
    if (key.name === "return") choices[cursor]!.pick();
  });

  return (
    <Pane title={`Delete "${props.title}"`} flexGrow={1} focused>
      <text>
        {props.childCount
          ? `Delete this thread, its messages and its ${props.childCount} child thread${props.childCount > 1 ? "s" : ""}? Running children are stopped.`
          : "Delete this thread and its messages?"}
      </text>
      <text attributes={TextAttributes.DIM}>y yes · n/Esc no · ↑↓ Enter choose</text>
      <box flexDirection="column" flexShrink={0} marginTop={1}>
        {choices.map((c, i) => {
          const on = i === cursor;
          return (
            <Clickable key={c.name} flexShrink={0} backgroundColor={on ? theme.bg.overlay : undefined} onClick={c.pick}>
              <text fg={on ? theme.text.accent : undefined}>{`${on ? glyph.cursor : " "} ${c.name}`}</text>
            </Clickable>
          );
        })}
      </box>
    </Pane>
  );
}
