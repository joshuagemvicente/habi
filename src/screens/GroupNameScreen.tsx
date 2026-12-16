import { TextAttributes } from "@opentui/core";
import { Pane } from "../components/Pane";

/** Name a new group, or rename one (initialName set). Enter saves; Esc (in app.tsx) goes back. */
export function GroupNameScreen(props: { initialName: string; onSave: (name: string) => void }) {
  const renaming = props.initialName !== "";
  return (
    <Pane title={renaming ? "Rename group" : "New group"} flexGrow={1} focused>
      <text attributes={TextAttributes.DIM}>Group name, then Enter. Esc goes back without saving.</text>
      <box flexDirection="row" flexShrink={0} marginTop={1}>
        <text>{"Name  "}</text>
        {/* The input's own value on submit: a paste then Enter can arrive before the next render. */}
        <input flexGrow={1} value={props.initialName} placeholder="e.g. auth" focused onSubmit={props.onSave} />
      </box>
    </Pane>
  );
}
