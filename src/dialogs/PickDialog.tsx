import { useKeyboard } from "@opentui/react";
import { useState } from "react";
import { Backdrop } from "../components/Backdrop";
import { Clickable } from "../components/Clickable";
import { Pane } from "../components/Pane";
import { useGlyphs, useTheme } from "../hooks/useTheme";
import { textStyle } from "../theme";

/** A list to pick one row from: the group of a thread (m), the model of a thread (Ctrl+L). With dialogWidth: over the current view, as ProviderDialog. */
export function PickDialog(props: {
  title: string;
  verb: string; // the hint's "Enter <verb>"
  choices: { id: string | null; name: string }[];
  current: string | null;
  onPick: (id: string | null) => void;
  dialogWidth?: number; // the terminal's width: show as a dialog
  description?: string;
  highlightOnly?: boolean;
  empty?: string; // shown when there is no choice
}) {
  const theme = useTheme();
  const g = useGlyphs();
  // NOTE: own rows, not <select>: select ignores the mouse.
  const { choices } = props;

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
    if (key.name === "return" && choices[cursor])
      props.onPick(choices[cursor].id);
  });

  const hint = (
    <text attributes={textStyle.muted}>
      {choices.length
        ? `↑↓ choose · Enter ${props.verb} · Esc back`
        : `${props.empty ?? "Nothing to pick."} Press Esc.`}
    </text>
  );
  const list = (
    <box flexDirection="column" flexShrink={0} marginTop={1}>
      {props.description && (
        <text attributes={textStyle.muted} marginBottom={1}>
          {props.description}
        </text>
      )}
      {choices.map((c, i) => {
        const on = i === cursor;
        return (
          <Clickable
            key={c.id ?? "none"}
            flexShrink={0}
            backgroundColor={
              on
                ? props.highlightOnly
                  ? theme.text.accent
                  : theme.bg.overlay
                : undefined
            }
            onClick={() => props.onPick(c.id)}
          >
            <text
              fg={
                on
                  ? props.highlightOnly
                    ? theme.bg.overlay
                    : theme.text.accent
                  : undefined
              }
            >
              {props.highlightOnly
                ? ` ${c.name}`
                : `${on ? g.cursor : " "} ${c.name}`}
              <span attributes={textStyle.muted}>
                {c.id === props.current ? "  (now)" : ""}
              </span>
            </text>
          </Clickable>
        );
      })}
    </box>
  );
  if (props.dialogWidth)
    return (
      <Backdrop zIndex={20}>
        <box
          width={Math.min(64, props.dialogWidth - 4)}
          border
          borderStyle="rounded"
          borderColor={theme.border.focused}
          backgroundColor={theme.bg.overlay}
          flexDirection="column"
          paddingLeft={2}
          paddingRight={2}
          paddingTop={1}
          paddingBottom={1}
          title={` ${props.title} `}
        >
          {hint}
          {list}
        </box>
      </Backdrop>
    );
  return (
    <Pane title={props.title} flexGrow={1} focused>
      {hint}
      {list}
    </Pane>
  );
}
