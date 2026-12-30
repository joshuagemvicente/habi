import {
  MouseButton,
  type BoxRenderable,
  type MouseEvent,
  type ScrollBoxRenderable,
} from "@opentui/core";
import { useKeyboard, useRenderer } from "@opentui/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useGlyphs, useTheme } from "../hooks/useTheme";
import { useKeymap } from "../hooks/useKeymap";
import type { Density } from "../core/settings";
import {
  cursorIndex,
  dayOrTime,
  runTime,
  twoNames,
  threadState,
  type SidebarRow,
  type ThreadState,
} from "../state/sidebar";
import { lastActivity } from "../state/summary";
import { taskActive } from "../state/tasks";
import type {
  Action,
  AppState,
  Project,
  SidebarCursor,
  Thread,
  Workspace,
} from "../state/types";
import { type AppTheme, textStyle } from "../theme";
import { Clickable } from "./Clickable";
import { branchLabel } from "../workspace/context";
import { Spinner } from "./Working";

const WORDS: Record<ThreadState, string> = {
  "needs-you": "Needs you",
  working: "Working",
  failed: "Failed",
  new: "New reply",
  ready: "Ready",
};

function stateColor(state: ThreadState, theme: AppTheme): string {
  switch (state) {
    case "needs-you":
      return theme.status.warning;
    case "working":
    case "new":
      return theme.text.accent;
    case "failed":
      return theme.status.error;
    case "ready":
      return theme.text.muted;
  }
}

/** The time a turn has run. It redraws alone, and only when its text changes. */
function RunTime(props: { since: number }) {
  const now = () => runTime(Date.now() - props.since);
  const [shown, setShown] = useState(now);
  useEffect(() => {
    setShown(now());
    const timer = setInterval(() => setShown(now()), 1000);
    return () => clearInterval(timer);
  }, [props.since]);
  return shown;
}

/** The right-click menu of a row (SPEC-v1 step 11): the same screens as the r, m and x keys. Ungrouped has none. */
function menuItems(
  row: SidebarRow | undefined,
): { label: string; action: Action }[] {
  if (row?.kind === "thread") {
    const threadId = row.thread.id;
    return [
      {
        label: "Rename",
        action: { type: "route", route: { name: "thread-name", threadId } },
      },
      {
        label: "Move to group",
        action: { type: "route", route: { name: "move-thread", threadId } },
      },
      {
        label: row.thread.pinned ? "Unpin" : "Pin",
        action: { type: "thread-pin", threadId },
      },
      {
        label: "Delete",
        action: { type: "route", route: { name: "thread-delete", threadId } },
      },
    ];
  }
  const groupId = row?.kind === "group" ? row.group?.id : undefined;
  if (!groupId) return [];
  return [
    {
      label: "Rename",
      action: { type: "route", route: { name: "group-name", groupId } },
    },
    { label: "Delete group", action: { type: "group-delete", groupId } },
  ];
}
const MENU_WIDTH = 17;

/** Orchestrator fleet sidebar: group headers and threads with status-coded glyphs (spec section 3). */
export function Sidebar(props: {
  rows: SidebarRow[];
  cursor: SidebarCursor;
  activeThreadId: string | null;
  threads: Thread[]; // to find the cursor's row when its thread is in a collapsed group, and child task counts
  projects: Project[];
  workspaces: Workspace[]; // for the branches
  modelOf: (thread: Thread) => [provider: string, model: string];
  columns: number; // how wide it shows: width, or the whole terminal
  tab: AppState["sidebarTab"];
  filter: string | null; // null = the filter row is closed (E-05)
  menu?: { x: number; y: number } | null; // the cursor row's right-click menu, at a screen cell
  focused: boolean;
  onFocus: () => void;
  width?: number;
  onResize?: (columns: number) => void; // its right edge is dragged there
  onResized?: (columns: number) => void; // and released
  onAction: (action: Action) => void;
  onNew: () => void;
  onSwitch?: () => void;
  density?: Density;
  reduceMotion?: boolean; // the spinner of a working thread stands still
}) {
  const theme = useTheme();
  const g = useGlyphs();
  const MARKS: Record<ThreadState, ReactNode> = {
    "needs-you": g.waiting,
    working: <Spinner reduceMotion={Boolean(props.reduceMotion)} />,
    failed: g.error,
    new: g.unread,
    ready: g.idle,
  };
  const compact = props.density === "compact";
  const keymap = useKeymap();
  const scroll = useRef<ScrollBoxRenderable>(null);
  const { rows, focused, onAction } = props;
  const at = cursorIndex(rows, props.cursor, props.threads);
  const row = rows[at];
  const area = useRef<BoxRenderable>(null);
  const items = focused && props.menu ? menuItems(row) : [];
  const [pick, setPick] = useState(0);
  useEffect(() => setPick(0), [props.menu]);
  const choose = (action: Action) => (
    onAction({ type: "sidebar-menu", at: null }),
    onAction(action)
  );
  const openMenu = (e: MouseEvent, select: Action) => {
    onAction(select);
    props.onFocus();
    onAction({ type: "sidebar-menu", at: { x: e.x, y: e.y + 1 } }); // below the row, so the row stays in sight
  };
  // A ref for the key handler: keys in the same input chunk as "/" arrive before React renders the state.
  const typing = useRef(false);
  const [typingShown, setTypingShown] = useState(false);
  const setTyping = (on: boolean) => (
    (typing.current = on),
    setTypingShown(on)
  );
  const editing = focused && typingShown && props.filter !== null; // Esc (app.tsx) closes the filter

  useKeyboard((key) => {
    if (!focused) return;
    if (items.length) {
      // The open menu takes the keys; Esc (app.tsx) closes it.
      const n = items.length;
      if (key.name === "down" || key.name === "j") setPick((p) => (p + 1) % n);
      if (key.name === "up" || key.name === "k")
        setPick((p) => (p + n - 1) % n);
      if (key.name === "return" || key.name === "space")
        choose(items[pick % n]!.action);
      return;
    }
    if (typing.current) {
      // The input gets the letters; Enter or ↓ goes to the first match in the list.
      if (key.name !== "return" && key.name !== "down") return;
      setTyping(false);
      const first = rows.find((r) => r.kind === "thread");
      return first?.kind === "thread"
        ? onAction({ type: "thread-select", threadId: first.thread.id })
        : undefined;
    }
    if (keymap.matches(key, "sidebar-filter"))
      return (
        setTyping(true),
        onAction({ type: "filter", text: props.filter ?? "" })
      );
    if (keymap.matches(key, "sidebar-needs-you"))
      return onAction({ type: "sidebar-tab" });
    const step = keymap.matches(key, "sidebar-down")
      ? 1
      : keymap.matches(key, "sidebar-up")
        ? -1
        : keymap.matches(key, "sidebar-first")
          ? -rows.length
          : keymap.matches(key, "sidebar-last")
            ? rows.length
            : 0;
    if (step) return onAction({ type: "sidebar-move", dir: step });
    if (keymap.matches(key, "group-create"))
      return onAction({
        type: "route",
        route: { name: "group-name", groupId: null },
      });
    if (!row) return;
    if (row.kind === "thread") {
      const { thread } = row;
      if (keymap.matches(key, "sidebar-open"))
        return onAction({ type: "focus", pane: "prompt" });
      if (keymap.matches(key, "sidebar-collapse") && thread.groupId !== null)
        return onAction({
          type: "sidebar-cursor",
          cursor: { kind: "group", groupId: thread.groupId },
        });
      if (keymap.matches(key, "thread-move"))
        return onAction({
          type: "route",
          route: { name: "move-thread", threadId: thread.id },
        });
      if (keymap.matches(key, "thread-pin"))
        return onAction({ type: "thread-pin", threadId: thread.id });
      if (keymap.matches(key, "rename"))
        return onAction({
          type: "route",
          route: { name: "thread-name", threadId: thread.id },
        });
      if (keymap.matches(key, "delete"))
        return onAction({
          type: "route",
          route: { name: "thread-delete", threadId: thread.id },
        });
      return;
    }
    if (row.kind === "more")
      return keymap.matches(key, "sidebar-open")
        ? onAction({ type: "sidebar-more" })
        : undefined;
    const groupId = row.group?.id ?? null;
    if (keymap.matches(key, "sidebar-open"))
      return onAction({ type: "group-toggle", groupId });
    if (keymap.matches(key, "sidebar-expand"))
      return onAction({ type: "group-toggle", groupId, collapsed: false });
    if (keymap.matches(key, "sidebar-collapse"))
      return onAction({ type: "group-toggle", groupId, collapsed: true });
    // Ungrouped cannot be renamed or deleted.
    if (groupId && keymap.matches(key, "rename"))
      return onAction({
        type: "route",
        route: { name: "group-name", groupId },
      });
    if (groupId && keymap.matches(key, "delete"))
      return onAction({ type: "group-delete", groupId });
  });
  useEffect(() => scroll.current?.scrollChildIntoView(`row-${at}`), [at]);
  useEffect(() => void (focused || setTyping(false)), [focused]); // coming back lands in the list, not the input
  useEffect(
    () => void (props.filter === null && setTyping(false)),
    [props.filter],
  ); // Esc closed the filter

  // The right border: dragging it changes the width.
  const outer = useRef<BoxRenderable>(null);
  const drag = useRef<"down" | number | null>(null); // a number: the width it was dragged to
  const [edge, setEdge] = useState(false);
  const renderer = useRenderer();
  const onEdge = (e: MouseEvent) =>
    props.width !== undefined &&
    e.x === outer.current!.x + outer.current!.width - 1;
  useEffect(() => {
    if (!edge) return;
    renderer.setMousePointer("col-resize");
    return () => renderer.setMousePointer("default");
  }, [edge, renderer]);

  const top = props.threads.filter((t) => !t.parentId);
  const needYou = top.filter(
    (t) => threadState(t, props.threads) === "needs-you",
  ).length;

  return (
    <box
      width={props.width}
      flexGrow={props.width ? undefined : 1}
      flexShrink={props.width ? 0 : 1}
      flexDirection="column"
      border={props.width ? ["right"] : false}
      borderStyle={focused ? "heavy" : "single"}
      customBorderChars={g.borderChars}
      borderColor={
        focused || edge ? theme.border.focused : theme.border.default
      }
      ref={outer}
      onMouseDown={(e) => {
        if (e.button === MouseButton.LEFT && onEdge(e)) drag.current = "down";
        else props.onFocus();
      }}
      onMouseDrag={(e) => {
        if (!drag.current) return;
        drag.current = Math.max(1, e.x - outer.current!.x + 1);
        props.onResize?.(drag.current);
      }}
      onMouseUp={() => {
        if (typeof drag.current === "number") props.onResized?.(drag.current);
        drag.current = null;
        setEdge(false);
      }}
      onMouseMove={(e) => setEdge(onEdge(e))}
      onMouseOut={() => drag.current || setEdge(false)}
    >
      {/* Header row with bottom rule matching the transcript header */}
      <box
        flexDirection="row"
        flexShrink={0}
        paddingLeft={1}
        paddingRight={1}
        border={["bottom"]}
        borderStyle={focused ? "heavy" : "single"}
        customBorderChars={g.borderChars}
        borderColor={focused ? theme.border.focused : theme.border.default}
      >
        <text
          fg={focused ? theme.text.accent : theme.text.primary}
          attributes={textStyle.heading}
          flexGrow={1}
        >
          {focused ? `${g.focus} Threads` : "Threads"}
        </text>
        {props.onSwitch && (
          <Clickable flexShrink={0} onClick={props.onSwitch}>
            <text attributes={textStyle.muted}>^F</text>
          </Clickable>
        )}
      </box>

      <box flexDirection="row" flexShrink={0} paddingLeft={1} gap={1}>
        {(
          [
            ["all", `All ${top.length}`],
            ["needs-you", `Needs you ${needYou}`],
          ] as const
        ).map(([tab, label]) => (
          <Clickable
            key={tab}
            flexShrink={0}
            onClick={() => onAction({ type: "sidebar-tab", tab })}
          >
            <text
              fg={
                tab === "needs-you" && needYou
                  ? theme.status.warning
                  : tab === props.tab
                    ? theme.text.accent
                    : theme.text.muted
              }
              attributes={tab === props.tab ? textStyle.heading : 0}
            >
              {tab === props.tab ? `[${label}]` : ` ${label} `}
            </text>
          </Clickable>
        ))}
      </box>
      <box
        flexDirection="column"
        flexShrink={0}
        paddingLeft={1}
        paddingRight={1}
        marginBottom={compact ? 0 : 1}
      >
        {props.filter !== null ? (
          <box flexDirection="row" flexShrink={0}>
            <text attributes={textStyle.muted}>/ </text>
            <input
              flexGrow={1}
              value={props.filter}
              placeholder="filter threads"
              focused={editing}
              onInput={(text) => onAction({ type: "filter", text })}
            />
          </box>
        ) : (
          // NOTE: mouse targets, not cursor rows, so the thread list keys stay simple (spec decision 13).
          <>
            <Clickable flexDirection="row" flexShrink={0} onClick={props.onNew}>
              <text fg={theme.text.primary} flexGrow={1}>
                + New thread
              </text>
              <text attributes={textStyle.muted}>^N</text>
            </Clickable>
            <Clickable
              flexDirection="row"
              flexShrink={0}
              onClick={() =>
                onAction({
                  type: "route",
                  route: { name: "group-name", groupId: null },
                })
              }
            >
              <text attributes={textStyle.muted} flexGrow={1}>
                + New group
              </text>
              <text attributes={textStyle.muted}>a</text>
            </Clickable>
          </>
        )}
      </box>

      {/* NOTE: own rows, not <select>: select ignores the mouse and cannot draw group headers. */}
      <box ref={area} flexGrow={1} paddingLeft={1} paddingRight={1}>
        <scrollbox ref={scroll} flexGrow={1}>
          {rows.length === 0 && (
            <text attributes={textStyle.muted}>
              {props.tab === "needs-you" && !props.filter?.trim()
                ? "Nothing needs you."
                : "No threads match"}
            </text>
          )}
          {rows.map((r, i) => {
            const bg =
              i === at
                ? focused
                  ? theme.bg.overlay
                  : theme.bg.surface
                : undefined;
            if (r.kind === "more")
              return (
                <Clickable
                  key="more"
                  id={`row-${i}`}
                  flexShrink={0}
                  marginTop={compact ? 0 : 1}
                  backgroundColor={bg}
                  onClick={() => onAction({ type: "sidebar-more" })}
                >
                  <text wrapMode="none" fg={theme.text.accent}>
                    {"  Show more"}
                    <span fg={theme.text.muted}>{`  ${r.hidden}`}</span>
                  </text>
                </Clickable>
              );
            if (r.kind === "group") {
              const groupId = r.group?.id ?? null;
              // A collapsed group keeps its running and waiting counts, so an approval is never hidden.
              const parts = r.collapsed
                ? [
                    r.running && `${g.running}${r.running}`,
                    r.waiting && `${g.waiting}${r.waiting}`,
                  ].filter(Boolean)
                : [];
              const counts = parts.length ? `  ${parts.join(" ")}` : "";
              return (
                <Clickable
                  key={`g-${groupId}`}
                  id={`row-${i}`}
                  flexShrink={0}
                  marginTop={i > 0 && !compact ? 1 : 0}
                  backgroundColor={bg}
                  onClick={() => onAction({ type: "group-toggle", groupId })}
                  onRightClick={
                    groupId
                      ? (e) =>
                          openMenu(e, {
                            type: "sidebar-cursor",
                            cursor: { kind: "group", groupId },
                          })
                      : undefined
                  }
                >
                  <text wrapMode="none" truncate>
                    <span fg={theme.text.muted}>
                      {r.collapsed ? g.folded : g.unfolded}{" "}
                    </span>
                    <span
                      fg={theme.text.primary}
                      attributes={textStyle.heading}
                    >
                      {r.group?.name ?? "Ungrouped"}
                    </span>
                    <span fg={theme.text.muted}>{`  ${r.count}`}</span>
                    <span
                      fg={
                        r.waiting && r.collapsed
                          ? theme.status.warning
                          : theme.text.accent
                      }
                    >
                      {counts}
                    </span>
                  </text>
                </Clickable>
              );
            }
            const t = r.thread;
            const before = rows[i - 1];
            const firstUngrouped = // no heading, so the empty line sets them apart
              t.groupId === null &&
              before !== undefined &&
              (before.kind !== "thread" || before.thread.groupId !== null);
            const on = t.id === props.activeThreadId;
            const children = props.threads.filter(
              (c) => c.parentId === t.id && taskActive(c),
            );
            const childWaiting = children.some((c) => c.status === "waiting");
            const status = threadState(t, props.threads);
            const statusColor = stateColor(status, theme);
            const indent = t.groupId === null ? "  " : "    ";
            const room = props.columns - 4 - indent.length; // the border, the padding, the scrollbar
            const active = lastActivity(t);
            const checkout = props.workspaces.find(
              (w) => w.id === t.workspaceId,
            );
            const branch = checkout ? branchLabel(checkout) : "";
            const projectName =
              props.projects.find((p) => p.id === t.projectId)?.name ?? "?";
            return (
              <Clickable
                key={t.id}
                id={`row-${i}`}
                flexShrink={0}
                marginTop={firstUngrouped && !compact ? 1 : 0}
                backgroundColor={bg}
                onClick={() =>
                  onAction({ type: "thread-select", threadId: t.id })
                }
                onRightClick={(e) =>
                  openMenu(e, { type: "thread-select", threadId: t.id })
                }
              >
                <text wrapMode="none" truncate>
                  {indent.slice(2)}
                  <span fg={statusColor}>{MARKS[status]}</span>{" "}
                  <span
                    fg={on ? theme.text.accent : theme.text.primary}
                    attributes={on ? textStyle.heading : 0}
                  >
                    {t.title}
                  </span>
                  {t.pinned && (
                    <span attributes={textStyle.muted}>{` ${g.pinned}`}</span>
                  )}
                  {compact && children.length > 0 && (
                    <span
                      fg={
                        childWaiting ? theme.status.warning : theme.text.accent
                      }
                    >{` ${g.sep} ${g.task}${children.length}`}</span>
                  )}
                </text>
                {!compact && (
                  <>
                    <text wrapMode="none" fg={theme.text.muted}>
                      {indent}
                      <span fg={statusColor}>{WORDS[status]}</span>
                      {status === "working" && t.turnStartedAt ? (
                        <>
                          {` ${g.sep} `}
                          <RunTime since={t.turnStartedAt} />
                        </>
                      ) : active === undefined ? (
                        ""
                      ) : (
                        ` ${g.sep} ${dayOrTime(active, Date.now())}`
                      )}
                      {children.length > 0 && (
                        <span
                          fg={
                            childWaiting
                              ? theme.status.warning
                              : theme.text.accent
                          }
                        >{` ${g.sep} ${g.task}${children.length}`}</span>
                      )}
                    </text>
                    <text wrapMode="none" fg={theme.text.muted}>
                      {indent}
                      {twoNames(
                        projectName,
                        branch,
                        ` ${g.sep} `,
                        room,
                        g.ellipsis,
                      )}
                    </text>
                    <text wrapMode="none" fg={theme.text.muted}>
                      {indent}
                      {twoNames(
                        ...props.modelOf(t),
                        ` ${g.sep} `,
                        room,
                        g.ellipsis,
                      )}
                    </text>
                  </>
                )}
              </Clickable>
            );
          })}
        </scrollbox>
        {items.length > 0 && props.menu && (
          // At the click, moved left or up so it stays inside the list.
          <box
            position="absolute"
            zIndex={10}
            left={Math.max(
              0,
              Math.min(
                props.menu.x - (area.current?.x ?? 0),
                (area.current?.width ?? MENU_WIDTH) - MENU_WIDTH,
              ),
            )}
            top={Math.max(
              0,
              Math.min(
                props.menu.y - (area.current?.y ?? 0),
                (area.current?.height ?? 0) - items.length - 2,
              ),
            )}
            width={MENU_WIDTH}
            border
            borderStyle="rounded"
            customBorderChars={g.borderChars}
            borderColor={theme.border.focused}
            backgroundColor={theme.bg.overlay}
            flexDirection="column"
          >
            {items.map((item, i) => (
              <Clickable
                key={item.label}
                backgroundColor={
                  i === pick % items.length ? theme.bg.surface : undefined
                }
                onClick={() => choose(item.action)}
              >
                <text>{` ${item.label}`}</text>
              </Clickable>
            ))}
          </box>
        )}
      </box>
    </box>
  );
}
