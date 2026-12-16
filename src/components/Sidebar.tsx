import { TextAttributes } from "@opentui/core";
import { useTheme } from "../hooks/useTheme";
import type { Project, Thread, ThreadStatus } from "../state/types";
import { glyph } from "../theme";
import { Pane } from "./Pane";

// TODO: [phase 1, docs/SPEC-phase1.md] groups as folders (step 6).

const STATUS: Record<ThreadStatus, string> = { idle: glyph.idle, running: glyph.running, waiting: glyph.waiting, error: glyph.error };

export function Sidebar(props: {
  threads: Thread[];
  projects: Project[]; // for the "project · agent" second line
  activeIndex: number;
  focused: boolean;
  onFocus: () => void;
  width?: number;
  onSelect: (index: number) => void;
  onNew: () => void;
}) {
  const theme = useTheme();
  return (
    <Pane title="Threads" width={props.width} flexGrow={props.width ? undefined : 1} focused={props.focused} onFocus={props.onFocus}>
      {/* NOTE: a mouse target, not a cursor row, so the thread list keys stay simple (spec decision 13). */}
      <box
        flexDirection="row"
        flexShrink={0}
        onMouseDown={(e) => {
          e.stopPropagation(); // else the Pane's click focuses the sidebar after onNew focused the prompt
          props.onNew();
        }}
      >
        <text fg={theme.text.accent} flexGrow={1}>+ New thread</text>
        <text attributes={TextAttributes.DIM}>^N </text>
      </box>
      <select
        flexGrow={1}
        options={props.threads.map((t) => ({ name: `${STATUS[t.status]} ${t.title}${t.unread ? ` ${glyph.unread}` : ""}`, description: `${props.projects.find((p) => p.id === t.projectId)?.name ?? "?"} · ${t.agentId}` }))}
        selectedIndex={props.activeIndex}
        focused={props.focused}
        onChange={(index) => props.onSelect(index)}
      />
    </Pane>
  );
}
