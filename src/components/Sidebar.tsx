import { TextAttributes, type ScrollBoxRenderable } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import { useEffect, useRef } from "react";
import { useTheme } from "../hooks/useTheme";
import { cursorIndex, type SidebarRow } from "../state/sidebar";
import type { Action, Project, SidebarCursor, Thread, ThreadStatus } from "../state/types";
import { glyph } from "../theme";
import { Clickable } from "./Clickable";
import { Pane } from "./Pane";

const STATUS: Record<ThreadStatus, string> = { idle: glyph.idle, running: glyph.running, waiting: glyph.waiting, error: glyph.error };

/** Group headers and their threads (spec section 3). The keys send actions; the reducer moves the cursor. */
export function Sidebar(props: {
  rows: SidebarRow[];
  cursor: SidebarCursor;
  activeThreadId: string | null;
  threads: Thread[]; // to find the cursor's row when its thread is in a collapsed group
  projects: Project[]; // for the "project · agent" second line
  focused: boolean;
  onFocus: () => void;
  width?: number;
  onAction: (action: Action) => void;
  onNew: () => void;
}) {
  const theme = useTheme();
  const scroll = useRef<ScrollBoxRenderable>(null);
  const { rows, focused, onAction } = props;
  const at = cursorIndex(rows, props.cursor, props.threads);
  const row = rows[at];

  useKeyboard((key) => {
    if (!focused) return;
    const step =
      key.name === "down" || key.name === "j" ? 1
      : key.name === "up" || key.name === "k" ? -1
      : key.name === "home" ? -rows.length
      : key.name === "end" ? rows.length
      : 0;
    if (step) return onAction({ type: "sidebar-move", dir: step });
    if (key.name === "a") return onAction({ type: "route", route: { name: "group-name", groupId: null } });
    if (!row) return;
    if (row.kind === "thread") {
      const { thread } = row;
      if (key.name === "return" || key.name === "space") return onAction({ type: "focus", pane: "prompt" });
      if (key.name === "left") return onAction({ type: "sidebar-cursor", cursor: { kind: "group", groupId: thread.groupId } });
      if (key.name === "m") return onAction({ type: "route", route: { name: "move-thread", threadId: thread.id } });
      if (key.name === "r") return onAction({ type: "route", route: { name: "thread-name", threadId: thread.id } });
      if (key.name === "x") return onAction({ type: "route", route: { name: "thread-delete", threadId: thread.id } });
      return;
    }
    const groupId = row.group?.id ?? null;
    if (key.name === "return" || key.name === "space") return onAction({ type: "group-toggle", groupId });
    if (key.name === "right") return onAction({ type: "group-toggle", groupId, collapsed: false });
    if (key.name === "left") return onAction({ type: "group-toggle", groupId, collapsed: true });
    // Ungrouped cannot be renamed or deleted.
    if (groupId && key.name === "r") return onAction({ type: "route", route: { name: "group-name", groupId } });
    if (groupId && key.name === "x") return onAction({ type: "group-delete", groupId });
  });
  useEffect(() => scroll.current?.scrollChildIntoView(`row-${at}`), [at]);

  return (
    <Pane title="Threads" width={props.width} flexGrow={props.width ? undefined : 1} focused={focused} onFocus={props.onFocus}>
      {/* NOTE: a mouse target, not a cursor row, so the thread list keys stay simple (spec decision 13). */}
      <Clickable flexDirection="row" flexShrink={0} onClick={props.onNew}>
        <text fg={theme.text.accent} flexGrow={1}>+ New thread</text>
        <text attributes={TextAttributes.DIM}>^N </text>
      </Clickable>
      {/* NOTE: own rows, not <select>: select ignores the mouse and cannot draw group headers. */}
      <scrollbox ref={scroll} flexGrow={1}>
        {rows.map((r, i) => {
          const bg = i === at ? (focused ? theme.bg.overlay : theme.bg.surface) : undefined;
          if (r.kind === "group") {
            const groupId = r.group?.id ?? null;
            // A collapsed group keeps its running and waiting counts, so an approval is never hidden.
            const parts = r.collapsed ? [r.running && `${glyph.running}${r.running}`, r.waiting && `${glyph.waiting}${r.waiting}`].filter(Boolean) : [];
            const counts = parts.length ? `  ${parts.join(" ")}` : "";
            return (
              <Clickable key={`g-${groupId}`} id={`row-${i}`} flexShrink={0} backgroundColor={bg} onClick={() => onAction({ type: "group-toggle", groupId })}>
                <text>
                  <span attributes={TextAttributes.DIM}>{r.collapsed ? glyph.folded : glyph.unfolded} </span>
                  <span attributes={TextAttributes.BOLD}>{r.group?.name ?? "Ungrouped"}</span>
                  <span attributes={TextAttributes.DIM}>{` (${r.count})`}</span>
                  <span fg={r.waiting && r.collapsed ? theme.status.warning : undefined}>{counts}</span>
                </text>
              </Clickable>
            );
          }
          const t = r.thread;
          const on = t.id === props.activeThreadId;
          return (
            <Clickable key={t.id} id={`row-${i}`} flexShrink={0} backgroundColor={bg} onClick={() => onAction({ type: "thread-select", threadId: t.id })}>
              <text fg={on ? theme.text.accent : undefined}>
                {`  ${STATUS[t.status]} ${t.title}${t.unread ? ` ${glyph.unread}` : ""}`}
              </text>
              <text attributes={TextAttributes.DIM}>
                {`    ${props.projects.find((p) => p.id === t.projectId)?.name ?? "?"} · ${t.agentId}`}
              </text>
            </Clickable>
          );
        })}
      </scrollbox>
    </Pane>
  );
}
