import type { ScrollBoxRenderable } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import { useEffect, useRef, useState } from "react";
import { agentCatalog } from "../agents/catalog";
import { Clickable } from "../components/Clickable";
import { taskState } from "../components/MessageView";
import { Pane } from "../components/Pane";
import { useNow } from "../components/Transcript";
import { useGlyphs, useTheme } from "../hooks/useTheme";
import { clock, shortenMiddle } from "../state/transcript";
import type { Project, Thread } from "../state/types";
import { textStyle } from "../theme";

/** /tasks: every subagent, running and ended, under the thread that started it: newest first, threads with a running one on top. */
export function TasksScreen(props: {
  threads: Thread[];
  projects: Project[];
  width: number;
  inactive: boolean; // a dialog over it has the keys
  onOpen: (threadId: string) => void;
  onStop: (threadId: string) => void;
}) {
  const theme = useTheme();
  const g = useGlyphs();
  const isRunning = (t: Thread) => t.task?.status === "running";
  const groups = props.threads
    .map((parent) => ({
      parent,
      tasks: props.threads
        .filter((t) => t.task && t.parentId === parent.id)
        .reverse(),
    }))
    .filter((group) => group.tasks.length)
    .sort(
      (a, b) =>
        Number(b.tasks.some(isRunning)) - Number(a.tasks.some(isRunning)),
    );
  const rows = groups.flatMap((group) => group.tasks);
  const running = rows.filter(isRunning).length;
  const now = useNow(running > 0);
  const [picked, setPicked] = useState(rows[0]?.id); // a thread id: the order changes when a task ends
  const at = Math.max(
    0,
    rows.findIndex((t) => t.id === picked),
  );
  const scroll = useRef<ScrollBoxRenderable>(null);
  useEffect(
    () => scroll.current?.scrollChildIntoView(`task-${rows[at]?.id}`),
    [at],
  );

  useKeyboard((key) => {
    const row = rows[at];
    if (props.inactive || !row || key.ctrl || key.meta || key.super) return;
    if (key.name === "up" || key.name === "k")
      return setPicked(rows[Math.max(0, at - 1)]!.id);
    if (key.name === "down" || key.name === "j")
      return setPicked(rows[Math.min(rows.length - 1, at + 1)]!.id);
    if (key.name === "return")
      return (key.preventDefault(), props.onOpen(row.id));
    if (key.name === "x" && !key.shift && isRunning(row)) props.onStop(row.id);
  });

  return (
    <box flexDirection="column" flexGrow={1}>
      <Pane
        title={`Subagents ${g.sep} ${running} running ${g.sep} ${rows.length - running} ended`}
        flexGrow={1}
        focused
      >
        <scrollbox ref={scroll} flexGrow={1}>
          {!rows.length && (
            <text attributes={textStyle.muted}>
              No subagents yet. Ask an agent to delegate a task, e.g. a review.
            </text>
          )}
          {groups.map(({ parent, tasks }) => (
            <box
              key={parent.id}
              flexDirection="column"
              flexShrink={0}
              marginBottom={1}
            >
              <text wrapMode="none" truncate>
                <span fg={theme.text.accent} attributes={textStyle.heading}>
                  {parent.title}
                </span>
                <span
                  attributes={textStyle.muted}
                >{` ${g.sep} ${props.projects.find((p) => p.id === parent.projectId)?.name ?? "?"}`}</span>
              </text>
              {tasks.map((t) => {
                const task = t.task!;
                const on = t === rows[at];
                const [state, fg] = taskState(t, now, g, theme);
                const end = t.messages.findLast((m) => m.role === "turn-end");
                const agent =
                  agentCatalog.find((a) => a.id === t.agentId)?.label ??
                  t.agentId;
                const result = task.result
                  ?.split("\n")
                  .find((line) => line.trim());
                return (
                  <Clickable
                    key={t.id}
                    id={`task-${t.id}`}
                    flexDirection="column"
                    flexShrink={0}
                    backgroundColor={on ? theme.bg.overlay : undefined}
                    onClick={() => props.onOpen(t.id)}
                  >
                    <text wrapMode="none" truncate>
                      <span
                        fg={on ? theme.text.accent : theme.text.primary}
                      >{`${on ? g.cursor : " "} ${task.title}`}</span>
                      <span
                        fg={fg}
                      >{`  ${state}${!isRunning(t) && end ? ` ${clock(end.ms)}` : ""}`}</span>
                      <span
                        attributes={textStyle.muted}
                      >{`  ${agent}/${t.model ?? "default model"} ${g.sep} ${task.mode}`}</span>
                    </text>
                    {result && (
                      <text
                        wrapMode="none"
                        truncate
                        attributes={textStyle.muted}
                      >{`    ${shortenMiddle(result, Math.max(20, props.width - 10))}`}</text>
                    )}
                  </Clickable>
                );
              })}
            </box>
          ))}
        </scrollbox>
      </Pane>
      <box
        height={1}
        flexShrink={0}
        backgroundColor={theme.bg.surface}
        paddingLeft={1}
        paddingRight={1}
      >
        <text>
          <span fg={theme.text.accent} attributes={textStyle.heading}>
            habi
          </span>
          <span attributes={textStyle.muted}>
            {" │ ↑↓ choose · Enter open · x stop · Esc close"}
          </span>
        </text>
      </box>
    </box>
  );
}
