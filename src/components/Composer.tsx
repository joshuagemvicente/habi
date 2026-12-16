import { Pane } from "./Pane";

// TODO: [phase 1, docs/SPEC-phase1.md] multi-line textarea, a draft per thread, approval bar in its place.

export function Composer(props: {
  value: string;
  focused: boolean;
  onFocus: () => void;
  onChange: (text: string) => void;
  onSubmit: (text: string) => void;
}) {
  return (
    <Pane title="Prompt" height={3} focused={props.focused} onFocus={props.onFocus}>
      <input
        placeholder="Ask the agent…"
        value={props.value}
        onInput={props.onChange}
        onSubmit={props.onSubmit}
        focused={props.focused}
      />
    </Pane>
  );
}
