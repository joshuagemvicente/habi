import { TextAttributes } from "@opentui/core";

export function StatusBar(props: { hints: string }) {
  return (
    <box height={1} flexShrink={0}>
      <text attributes={TextAttributes.DIM}> likha │ {props.hints}</text>
    </box>
  );
}
