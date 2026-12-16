import { TextAttributes, type ScrollBoxRenderable } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import { useEffect, useRef } from "react";
import { useTheme } from "../hooks/useTheme";
import type { Project, Thread, ThreadStatus } from "../state/types";
import { glyph } from "../theme";
import { Clickable } from "./Clickable";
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
  const scroll = useRef<ScrollBoxRenderable>(null);
  const { threads, activeIndex, focused, onSelect } = props;
  useKeyboard((key) => {
    if (!focused) return;
    const step = key.name === "down" || key.name === "j" ? 1 : key.name === "up" || key.name === "k" ? -1 : 0;
    const next = activeIndex + step;
    if (step && next >= 0 && next < threads.length) onSelect(next);
  });
  useEffect(() => scroll.current?.scrollChildIntoView(`thread-${activeIndex}`), [activeIndex]);
  return (
    <Pane title="Threads" width={props.width} flexGrow={props.width ? undefined : 1} focused={props.focused} onFocus={props.onFocus}>
      {/* NOTE: a mouse target, not a cursor row, so the thread list keys stay simple (spec decision 13). */}
      <Clickable flexDirection="row" flexShrink={0} onClick={props.onNew}>
        <text fg={theme.text.accent} flexGrow={1}>+ New thread</text>
        <text attributes={TextAttributes.DIM}>^N </text>
      </Clickable>
      {/* NOTE: own rows, not <select>: select ignores the mouse and has no hover. */}
      <scrollbox ref={scroll} flexGrow={1}>
        {threads.map((t, i) => {
          const on = i === activeIndex;
          return (
            <Clickable
              key={t.id}
              id={`thread-${i}`}
              flexShrink={0}
              backgroundColor={on ? (focused ? theme.bg.overlay : theme.bg.surface) : undefined}
              onClick={() => onSelect(i)}
            >
              <text fg={on ? theme.text.accent : undefined}>
                {`${STATUS[t.status]} ${t.title}${t.unread ? ` ${glyph.unread}` : ""}`}
              </text>
              <text attributes={TextAttributes.DIM}>
                {`  ${props.projects.find((p) => p.id === t.projectId)?.name ?? "?"} · ${t.agentId}`}
              </text>
            </Clickable>
          );
        })}
      </scrollbox>
    </Pane>
  );
}
