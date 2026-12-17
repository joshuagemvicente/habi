import { TextAttributes } from "@opentui/core";
import { Pane } from "../components/Pane";

/** Name a new group, or rename a group or a thread. Enter saves; Esc (in app.tsx) goes back. */
export function NameScreen(props: { title: string; label: string; initialName: string; placeholder: string; onSave: (name: string) => void }) {
  return (
    <Pane title={props.title} flexGrow={1} focused>
      <text attributes={TextAttributes.DIM}>{props.label}, then Enter. Esc goes back without saving.</text>
      <box flexDirection="row" flexShrink={0} marginTop={1}>
        <text>{"Name  "}</text>
        {/* The input's own value on submit: a paste then Enter can arrive before the next render. */}
        <input flexGrow={1} value={props.initialName} placeholder={props.placeholder} focused onSubmit={props.onSave} />
      </box>
    </Pane>
  );
}
