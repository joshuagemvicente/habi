import type { Thread } from "../state/types";
import { Pane } from "./Pane";

// TODO: [phase 1, docs/SPEC-phase1.md] groups as folders, new thread, unread markers.

export function Sidebar(props: {
  threads: Thread[];
  activeIndex: number;
  focused: boolean;
  onFocus: () => void;
  width?: number;
  onSelect: (index: number) => void;
}) {
  return (
    <Pane title="Threads" width={props.width} flexGrow={props.width ? undefined : 1} focused={props.focused} onFocus={props.onFocus}>
      <select
        flexGrow={1}
        options={props.threads.map((t) => ({ name: t.title, description: t.agentId }))}
        selectedIndex={props.activeIndex}
        focused={props.focused}
        onChange={(index) => props.onSelect(index)}
      />
    </Pane>
  );
}
