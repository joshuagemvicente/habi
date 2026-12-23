import { useKeyboard } from "@opentui/react";
import { useEffect, useState } from "react";
import { agentCatalog } from "../agents/catalog";
import { useGlyphs, useTheme } from "../hooks/useTheme";
import { taskActive } from "../state/tasks";
import { clock } from "../state/transcript";
import type { Thread } from "../state/types";
import { textStyle } from "../theme";
import { Clickable } from "./Clickable";
import { useNow } from "./Transcript";

const MAX_ROWS = 4;

/**
 * Below the composer: the subagents of this conversation that still run, one clickable row each
 * (as Claude Code's background task list), so a swarm stays in view while the transcript scrolls.
 * With focus (Ctrl+T, Tab): ↑↓ choose, Enter opens (focus stays, to hop on), x stops one, X all; Esc is in app.tsx.
 */
export function TaskStrip(props: {
  tasks: Thread[];
  activeId: string;
  focused: boolean;
  onOpen: (threadId: string) => void;
  onStop: (threadId: string) => void;
  onLeave: () => void; // the last row ended while the strip had focus
}) {
  const theme = useTheme();
  const g = useGlyphs();
  const running = props.tasks.filter(taskActive);
  const now = useNow(running.length > 0);
  const [picked, setPicked] = useState(""); // a thread id, not an index: a row that ends above must not shift the choice
  const at = Math.max(
    0,
    running.findIndex((t) => t.id === picked),
  );
  const { focused, onLeave } = props;
  const stranded = focused && !running.length;
  useEffect(() => {
    if (stranded) onLeave();
  }, [stranded]);
  useKeyboard((key) => {
    if (!focused || !running.length || key.ctrl || key.meta || key.super)
      return;
    const take = (run: () => void) => (key.preventDefault(), run());
    if (key.name === "up" || key.name === "k")
      return take(() => setPicked(running[Math.max(0, at - 1)]!.id));
    if (key.name === "down" || key.name === "j")
      return take(() =>
        setPicked(running[Math.min(running.length - 1, at + 1)]!.id),
      );
    if (key.name === "return") return take(() => props.onOpen(running[at]!.id));
    if (key.name === "x")
      return take(() =>
        (key.shift ? running : [running[at]!]).forEach((t) =>
          props.onStop(t.id),
        ),
      );
  });
  if (!running.length) return null;
  const start = focused ? Math.max(0, at - MAX_ROWS + 1) : 0; // the chosen row stays in view
  const shown = running.slice(start, start + MAX_ROWS);
  return (
    <box flexDirection="column" flexShrink={0} paddingLeft={2} paddingRight={2}>
      {shown.map((t) => {
        const [state, fg] =
          t.status === "waiting"
            ? [`${g.waiting} needs approval`, theme.status.warning]
            : t.task!.status === "queued"
              ? [
                  `${g.idle} ${t.task!.waitingFor === "folder-busy" ? "waiting for the folder" : "queued"}`,
                  theme.text.muted,
                ]
              : [
                  `${g.running} ${clock(now - (t.turnStartedAt ?? now))}`,
                  theme.text.accent,
                ];
        const agent =
          agentCatalog.find((a) => a.id === t.agentId)?.label ?? t.agentId;
        const on = t.id === props.activeId;
        return (
          <Clickable
            key={t.id}
            flexShrink={0}
            backgroundColor={
              focused && t === running[at] ? theme.bg.overlay : undefined
            }
            onClick={() => props.onOpen(t.id)}
          >
            <text wrapMode="none" truncate>
              <span fg={fg}>{state}</span>
              <span
                fg={theme.text.muted}
              >{`  ${agent} ${g.sep} ${t.task!.mode}  `}</span>
              <span
                fg={on ? theme.text.accent : theme.text.primary}
                attributes={on ? textStyle.heading : 0}
              >
                {t.task!.title}
              </span>
            </text>
          </Clickable>
        );
      })}
      {running.length > MAX_ROWS && (
        <text
          fg={theme.text.muted}
        >{`+${running.length - MAX_ROWS} more subagents running`}</text>
      )}
    </box>
  );
}
