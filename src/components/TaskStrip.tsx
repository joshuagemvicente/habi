import { agentCatalog } from "../agents/catalog";
import { useGlyphs, useTheme } from "../hooks/useTheme";
import { clock } from "../state/transcript";
import type { Thread } from "../state/types";
import { textStyle } from "../theme";
import { Clickable } from "./Clickable";
import { useNow } from "./Transcript";

const MAX_ROWS = 4;

/**
 * Below the composer: the subagents of this conversation that still run, one clickable row each
 * (as Claude Code's background task list), so a swarm stays in view while the transcript scrolls.
 */
export function TaskStrip(props: { tasks: Thread[]; activeId: string; width: number; onOpen: (threadId: string) => void }) {
  const theme = useTheme();
  const g = useGlyphs();
  const running = props.tasks.filter((t) => t.task?.status === "running");
  const now = useNow(running.length > 0);
  if (!running.length) return null;
  const shown = running.slice(0, MAX_ROWS);
  return (
    <box flexDirection="column" flexShrink={0} paddingLeft={2} paddingRight={2}>
      {shown.map((t) => {
        const [state, fg] =
          t.status === "waiting" ? [`${g.waiting} needs approval`, theme.status.warning]
          : t.status === "idle" ? [`${g.idle} waiting for the folder`, theme.text.muted]
          : [`${g.running} ${clock(now - (t.turnStartedAt ?? now))}`, theme.text.accent];
        const agent = agentCatalog.find((a) => a.id === t.agentId)?.label ?? t.agentId;
        const on = t.id === props.activeId;
        return (
          <Clickable key={t.id} flexShrink={0} onClick={() => props.onOpen(t.id)}>
            <text wrapMode="none" truncate>
              <span fg={fg}>{state}</span>
              <span fg={theme.text.muted}>{`  ${agent} ${g.sep} ${t.task!.mode}  `}</span>
              <span fg={on ? theme.text.accent : theme.text.primary} attributes={on ? textStyle.heading : 0}>{t.task!.title}</span>
            </text>
          </Clickable>
        );
      })}
      {running.length > MAX_ROWS && <text fg={theme.text.muted}>{`+${running.length - MAX_ROWS} more subagents running`}</text>}
    </box>
  );
}
