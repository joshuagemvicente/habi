import { useGlyphs, useTheme } from "../hooks/useTheme";
import { clock } from "../state/transcript";
import { useNow } from "./Transcript";

/** Above the composer: the goal that the thread's agent works on, or that a stopped turn left. */
export function GoalLine(props: {
  goal: { text: string; at: number };
  working: boolean;
  width: number;
}) {
  const theme = useTheme();
  const g = useGlyphs();
  const now = useNow(props.working);
  const note = props.working
    ? clock(now - props.goal.at)
    : "stopped, your next prompt goes on with it";
  const label = "Goal ";
  const text = props.goal.text.replace(/\s+/g, " ");
  const room = Math.max(
    10,
    props.width - 4 - label.length - note.length - g.sep.length - 2,
  );
  return (
    <box flexShrink={0} paddingLeft={2} paddingRight={2}>
      <text wrapMode="none" truncate>
        <span fg={theme.text.accent}>{label}</span>
        {text.length > room
          ? text.slice(0, room - g.ellipsis.length) + g.ellipsis
          : text}
        <span fg={theme.text.muted}>{` ${g.sep} ${note}`}</span>
      </text>
    </box>
  );
}
