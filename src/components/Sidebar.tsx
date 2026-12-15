import type { Thread } from "../state/types";
import { Pane } from "./Pane";

// TODO: [phase 1, docs/SPEC-phase1.md] groups as folders, new thread, unread markers.

export function Sidebar(props: {
  threads: Thread[];
  activeIndex: number;
  focused: boolean;
  onSelect: (index: number) => void;
}) {
  return (
    <Pane title="Threads" width={30} focused={props.focused}>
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
