import { useKeyboard } from "@opentui/react";
import { useState } from "react";
import { Backdrop } from "../components/Backdrop";
import { Clickable } from "../components/Clickable";
import { Pane } from "../components/Pane";
import { useGlyphs, useTheme } from "../hooks/useTheme";
import { textStyle } from "../theme";

/** Asks before a thread and its messages go. y deletes; n or Esc (in app.tsx) keeps it. */
export function DeleteThreadDialog(props: {
  title: string;
  childCount?: number;
  onDelete: () => void;
  onKeep: () => void;
  dialogWidth?: number;
}) {
  const theme = useTheme();
  const g = useGlyphs();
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

  const body = (
    <>
      <text>
        {props.childCount
          ? `Delete this thread, its messages and its ${props.childCount} child thread${props.childCount > 1 ? "s" : ""}? Running children are stopped.`
          : "Delete this thread and its messages?"}
      </text>
      <text attributes={textStyle.muted}>
        Its files, worktree and branch stay.
      </text>
      <box flexDirection="column" flexShrink={0} marginTop={1}>
        {choices.map((c, i) => {
          const on = i === cursor;
          return (
            <Clickable
              key={c.name}
              flexShrink={0}
              backgroundColor={on ? theme.bg.surface : undefined}
              onClick={c.pick}
            >
              <text
                fg={
                  on
                    ? c.name === "Delete"
                      ? theme.status.error
                      : theme.text.accent
                    : undefined
                }
              >{`${on ? g.cursor : " "} ${c.name}`}</text>
            </Clickable>
          );
        })}
      </box>
      <text marginTop={1} attributes={textStyle.muted}>
        y yes · n/Esc no · ↑↓ Enter choose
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
          borderColor={theme.status.error}
          backgroundColor={theme.bg.overlay}
          flexDirection="column"
          paddingLeft={2}
          paddingRight={2}
          paddingTop={1}
          paddingBottom={1}
          title={` Delete "${props.title}" `}
        >
          {body}
        </box>
      </Backdrop>
    );
  }

  return (
    <Pane title={`Delete "${props.title}"`} flexGrow={1} focused>
      {body}
    </Pane>
  );
}
