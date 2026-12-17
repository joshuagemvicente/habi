import { TextAttributes } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import { useState } from "react";
import { Clickable } from "../components/Clickable";
import { Pane } from "../components/Pane";
import { useTheme } from "../hooks/useTheme";
import type { Group } from "../state/types";
import { glyph } from "../theme";

export function MoveThreadScreen(props: {
  title: string;
  groups: Group[];
  current: string | null;
  onPick: (groupId: string | null) => void;
}) {
  const theme = useTheme();
  // NOTE: own rows, not <select>: select ignores the mouse.
  const choices = [
    ...props.groups.map((g) => ({ id: g.id as string | null, name: g.name })),
    { id: null, name: "Ungrouped" },
  ];

  const [cursor, setCursor] = useState(
    Math.max(
      0,
      choices.findIndex((c) => c.id === props.current),
    ),
  );

  useKeyboard((key) => {
    const step =
      key.name === "down" || key.name === "j"
        ? 1
        : key.name === "up" || key.name === "k"
          ? -1
          : 0;
    if (step)
      return setCursor((c) =>
        Math.min(choices.length - 1, Math.max(0, c + step)),
      );
    if (key.name === "return") props.onPick(choices[cursor]!.id);
  });

  return (
    <Pane title={`Move "${props.title}" to`} flexGrow={1} focused>
      <text attributes={TextAttributes.DIM}>
        ↑↓ choose · Enter move · Esc back
      </text>
      <box flexDirection="column" flexShrink={0} marginTop={1}>
        {choices.map((c, i) => {
          const on = i === cursor;
          return (
            <Clickable
              key={c.id ?? "ungrouped"}
              flexShrink={0}
              backgroundColor={on ? theme.bg.overlay : undefined}
              onClick={() => props.onPick(c.id)}
            >
              <text fg={on ? theme.text.accent : undefined}>
                {`${on ? glyph.cursor : " "} ${c.name}`}
                <span attributes={TextAttributes.DIM}>
                  {c.id === props.current ? "  (now)" : ""}
                </span>
              </text>
            </Clickable>
          );
        })}
      </box>
    </Pane>
  );
}
