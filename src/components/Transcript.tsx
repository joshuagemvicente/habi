import { TextAttributes } from "@opentui/core";
import { useTheme } from "../hooks/useTheme";
import { glyph } from "../theme";
import type { Thread } from "../state/types";
import { Pane } from "./Pane";

// TODO: [phase 1, docs/SPEC-phase1.md] markdown replies, tool call rows, error rows.

export function Transcript(props: { thread: Thread; focused: boolean; onFocus: () => void }) {
  const theme = useTheme();
  const { thread } = props;

  return (
    <Pane title={`${thread.title} · ${thread.agentId}`} flexGrow={1} focused={props.focused} onFocus={props.onFocus}>
      <scrollbox flexGrow={1} stickyScroll stickyStart="bottom" focused={props.focused}>
        {thread.messages.length === 0 && (
          <text attributes={TextAttributes.DIM}>No messages yet. Type below and press Enter.</text>
        )}
        {thread.messages.map((m, i) => (
          <text key={i} fg={m.role === "user" ? theme.text.accent : theme.text.primary}>
            {m.role === "user" ? `${glyph.user} ` : "  "}
            {m.text}
          </text>
        ))}
      </scrollbox>
    </Pane>
  );
}
