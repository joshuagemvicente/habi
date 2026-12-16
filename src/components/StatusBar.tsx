import { TextAttributes } from "@opentui/core";
import { useTheme } from "../hooks/useTheme";
import { glyph } from "../theme";

/** The last row: name, key hints, and how many threads run and wait (right-aligned, never cut). */
export function StatusBar(props: { hints: string; running: number; waiting: number; width: number }) {
  const theme = useTheme();
  const counts =
    props.width >= 90
      ? `${glyph.running} ${props.running} running · ${glyph.waiting} ${props.waiting} waiting `
      : `${glyph.running} ${props.running} · ${glyph.waiting} ${props.waiting} `;
  return (
    <box height={1} flexShrink={0} flexDirection="row">
      <text attributes={TextAttributes.DIM} flexGrow={1} flexShrink={1}>
        {" likha │ "}
        {props.hints}
      </text>
      <text flexShrink={0}>
        <span fg={props.running ? theme.text.accent : undefined} attributes={props.running ? 0 : TextAttributes.DIM}>
          {counts.split(" · ")[0]}
        </span>
        <span attributes={TextAttributes.DIM}> · </span>
        <span fg={props.waiting ? theme.status.warning : undefined} attributes={props.waiting ? 0 : TextAttributes.DIM}>
          {counts.split(" · ")[1]}
        </span>
      </text>
    </box>
  );
}
