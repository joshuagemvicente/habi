import { useKeyboard } from "@opentui/react";
import {
  useEffect,
  useMemo,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Backdrop } from "../components/Backdrop";
import { Clickable } from "../components/Clickable";
import { useAppHeight } from "../components/DevBanner";
import { Spinner } from "../components/Working";
import { useGlyphs, useTheme } from "../hooks/useTheme";
import { dayOrTime, runTime, type ThreadState } from "../state/sidebar";
import {
  buildSwitchRows,
  isSelectable,
  type SwitchRow,
  type SwitchSelectable,
  type SwitchTab,
} from "../state/switcher";
import { shortenMiddle } from "../state/transcript";
import type { Group, Project, Thread, Workspace } from "../state/types";
import { type AppTheme, textStyle } from "../theme";
import { shortPath } from "../workspace/launch";

const TABS: readonly SwitchTab[] = ["all", "threads", "projects"];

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

/** Quick-switcher modal for jumping to any thread or browsing/starting threads in any project (Ctrl+F / ⌘P). */
export function SwitchDialog(props: {
  threads: Thread[];
  projects: Project[];
  workspaces: Workspace[];
  groups: Group[];
  activeThreadId: string | null;
  modelOf: (thread: Thread) => [provider: string, model: string];
  initialTab?: SwitchTab;
  dialogWidth: number;
  reduceMotion?: boolean;
  back: RefObject<(() => boolean) | null>;
  onSelectThread: (threadId: string) => void;
  onNewInProject: (projectPath: string) => void;
  onOpenFolder: () => void;
}) {
  const theme = useTheme();
  const g = useGlyphs();
  const height = useAppHeight();
  const [tab, setTab] = useState<SwitchTab>(props.initialTab ?? "all");
  const [scopedProjectId, setScopedProjectId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState<{ id?: string; at: number }>({ at: 0 });

  const { rows, threadTotal, projectTotal, scopedProject } = useMemo(
    () =>
      buildSwitchRows({
        threads: props.threads,
        projects: props.projects,
        workspaces: props.workspaces,
        groups: props.groups,
        activeThreadId: props.activeThreadId,
        modelOf: props.modelOf,
        tab,
        scopedProjectId,
        query,
      }),
    [
      props.threads,
      props.projects,
      props.workspaces,
      props.groups,
      props.activeThreadId,
      props.modelOf,
      tab,
      scopedProjectId,
      query,
    ],
  );

  const selectable = useMemo(() => rows.filter(isSelectable), [rows]);
  const indexOf = (c: { id?: string; at: number }) => {
    if (!selectable.length) return -1;
    const same = c.id ? selectable.findIndex((r) => r.id === c.id) : -1;
    return same >= 0
      ? same
      : Math.max(0, Math.min(c.at, selectable.length - 1));
  };
  const at = indexOf(cursor);
  const selected = at >= 0 ? selectable[at] : undefined;

  const move = (step: number) =>
    setCursor((c) => {
      if (!selectable.length) return { at: 0 };
      const cur = indexOf(c);
      const next = Math.min(selectable.length - 1, Math.max(0, cur + step));
      return { id: selectable[next]!.id, at: next };
    });

  const resetCursor = () => setCursor({ at: 0 });

  const leaveProject = () => {
    setScopedProjectId(null);
    setQuery("");
    resetCursor();
  };

  // Esc pops out of a drilled-in project first; at the top level it returns false so app.tsx closes the modal.
  props.back.current = () => {
    if (!scopedProjectId) return false;
    leaveProject();
    return true;
  };
  useEffect(() => () => void (props.back.current = null), []);

  const activate = (row: SwitchSelectable) => {
    switch (row.kind) {
      case "thread":
        return props.onSelectThread(row.thread.id);
      case "project":
        setScopedProjectId(row.project.id);
        setQuery("");
        resetCursor();
        return;
      case "all-threads":
        setTab("threads");
        resetCursor();
        return;
      case "new-in-project":
        return props.onNewInProject(row.project.path);
      case "open-folder":
        return props.onOpenFolder();
    }
  };

  const startNewFrom = (row: SwitchSelectable | undefined) => {
    if (scopedProject) return props.onNewInProject(scopedProject.path);
    if (row?.kind === "project") return props.onNewInProject(row.project.path);
    if (row?.kind === "thread" && row.projectPath)
      return props.onNewInProject(row.projectPath);
    return props.onOpenFolder();
  };

  const boxWidth = Math.min(78, props.dialogWidth - 4);
  const innerWidth = Math.max(30, boxWidth - 6); // borders + paddingLeft/Right (2 each)
  const room = Math.max(4, height - 13); // border, padding, tabs/breadcrumb, search, hint, breathing room

  // Scroll window over `rows` (including headings), centered around the selected row.
  const selectedRowIndex = selected
    ? rows.findIndex((r) => r.id === selected.id)
    : 0;
  const start = Math.max(
    0,
    Math.min(selectedRowIndex - Math.floor(room / 2), rows.length - room),
  );
  const shown: SwitchRow[] = rows.slice(start, start + room);
  // Keep section context visible if the heading for the first shown row scrolled off the top.
  if (
    shown[0] &&
    shown[0].kind !== "heading" &&
    start > 0 &&
    shown[0] !== selected
  ) {
    for (let i = start - 1; i >= 0; i--) {
      if (rows[i]!.kind === "heading") {
        shown[0] = rows[i]!;
        break;
      }
    }
  }

  useKeyboard((key) => {
    if (key.name === "down") return (key.preventDefault(), move(1));
    if (key.name === "up") return (key.preventDefault(), move(-1));
    if (key.name === "pagedown") return (key.preventDefault(), move(room - 1));
    if (key.name === "pageup") return (key.preventDefault(), move(1 - room));
    if (key.name === "tab" && !scopedProject) {
      key.preventDefault();
      const dir = key.shift ? -1 : 1;
      const next = TABS[(TABS.indexOf(tab) + dir + TABS.length) % TABS.length]!;
      setTab(next);
      resetCursor();
      return;
    }
    if (
      (key.name === "backspace" || key.name === "left") &&
      scopedProject &&
      !query
    ) {
      key.preventDefault();
      leaveProject();
      return;
    }
    if (key.name === "right" && selected?.kind === "project" && !query) {
      key.preventDefault();
      activate(selected);
      return;
    }
    if (key.ctrl && key.name === "n") {
      key.preventDefault();
      startNewFrom(selected);
      return;
    }
    if (key.name === "return" && selected) {
      key.preventDefault();
      activate(selected);
    }
  });

  const marks: Record<ThreadState, ReactNode> = {
    "needs-you": g.waiting,
    working: <Spinner reduceMotion={Boolean(props.reduceMotion)} />,
    failed: g.error,
    new: g.unread,
    ready: g.idle,
  };

  const now = Date.now();
  const title = scopedProject
    ? ` ${scopedProject.name} `
    : " Switch thread or project ";

  return (
    <Backdrop zIndex={20}>
      <box
        width={boxWidth}
        border
        borderStyle="rounded"
        customBorderChars={g.borderChars}
        borderColor={theme.border.focused}
        backgroundColor={theme.bg.overlay}
        flexDirection="column"
        paddingLeft={2}
        paddingRight={2}
        paddingTop={1}
        paddingBottom={1}
        title={title}
      >
        {/* Top bar: tabs (top-level) or back breadcrumb (inside a project) */}
        {scopedProject ? (
          <box flexDirection="row" flexShrink={0} marginBottom={1} gap={1}>
            <Clickable flexShrink={0} onClick={leaveProject}>
              <text fg={theme.text.accent}>← All</text>
            </Clickable>
            <text attributes={textStyle.muted} wrapMode="none" truncate>
              {`${g.sep} ${shortenMiddle(shortPath(scopedProject.path), innerWidth - 10)}`}
            </text>
          </box>
        ) : (
          <box flexDirection="row" flexShrink={0} marginBottom={1} gap={1}>
            {(
              [
                ["all", "All"],
                ["threads", `Threads ${threadTotal}`],
                ["projects", `Projects ${projectTotal}`],
              ] as const
            ).map(([id, label]) => (
              <Clickable
                key={id}
                flexShrink={0}
                onClick={() => (setTab(id), resetCursor())}
              >
                <text
                  fg={tab === id ? theme.text.accent : theme.text.muted}
                  attributes={tab === id ? textStyle.heading : 0}
                >
                  {tab === id ? `[${label}]` : ` ${label} `}
                </text>
              </Clickable>
            ))}
          </box>
        )}

        {/* Search input */}
        <box
          flexDirection="row"
          flexShrink={0}
          border={["bottom"]}
          borderStyle="single"
          borderColor={theme.border.default}
        >
          <text fg={theme.text.accent}>{"/ "}</text>
          <input
            flexGrow={1}
            focused
            placeholder={
              scopedProject
                ? `Filter threads in ${scopedProject.name}…`
                : tab === "projects"
                  ? "Search projects by name or path…"
                  : "Search threads, projects, branches…"
            }
            value={query}
            onInput={(v) => (setQuery(v), resetCursor())}
          />
        </box>

        {/* Results list */}
        <box
          flexDirection="column"
          flexShrink={0}
          marginTop={1}
          onMouseScroll={(e) => {
            if (e.scroll) move(e.scroll.direction === "up" ? -1 : 1);
          }}
        >
          {shown.map((row) => {
            if (row.kind === "heading") {
              return (
                <text
                  key={row.id}
                  attributes={textStyle.heading}
                  fg={theme.text.muted}
                  flexShrink={0}
                  wrapMode="none"
                  truncate
                >
                  {row.label}
                </text>
              );
            }
            const on = selected?.id === row.id;
            const bg = on ? theme.bg.surface : undefined;
            const lead = on ? g.cursor : " ";

            if (row.kind === "thread") {
              const color = stateColor(row.state, theme);
              const rightText =
                row.state === "working" && row.thread.turnStartedAt
                  ? `${row.stateWord} ${runTime(now - row.thread.turnStartedAt)}`
                  : row.state !== "ready"
                    ? row.stateWord
                    : row.updatedAt !== undefined
                      ? dayOrTime(row.updatedAt, now)
                      : "";
              const childBadge =
                row.childCount > 0 ? ` ${g.task}${row.childCount}` : "";
              const metaParts = [
                !scopedProject ? row.projectName : "",
                row.branch,
              ].filter(Boolean);
              const meta = metaParts.length
                ? ` ${g.sep} ${metaParts.join(` ${g.sep} `)}`
                : "";
              const nowTag = row.active ? " (now)" : "";
              const rightLen = rightText.length + childBadge.length + 2;
              const leftRoom = Math.max(12, innerWidth - rightLen - 4);
              const titleRoom = Math.max(
                10,
                leftRoom -
                  Math.min(meta.length, Math.floor(leftRoom * 0.45)) -
                  nowTag.length,
              );
              const titleText = shortenMiddle(
                row.thread.title,
                titleRoom,
                g.ellipsis,
              );
              const metaText = meta
                ? shortenMiddle(
                    meta,
                    Math.max(0, leftRoom - titleText.length - nowTag.length),
                    g.ellipsis,
                  )
                : "";
              return (
                <Clickable
                  key={row.id}
                  flexDirection="row"
                  flexShrink={0}
                  backgroundColor={bg}
                  onClick={() => activate(row)}
                >
                  <text flexGrow={1} wrapMode="none" truncate>
                    <span fg={on ? theme.text.accent : theme.text.muted}>
                      {lead}{" "}
                    </span>
                    <span fg={color}>{marks[row.state]}</span>{" "}
                    <span
                      fg={
                        on || row.active
                          ? theme.text.accent
                          : theme.text.primary
                      }
                      attributes={on || row.active ? textStyle.heading : 0}
                    >
                      {titleText}
                    </span>
                    {nowTag && (
                      <span attributes={textStyle.muted}>{nowTag}</span>
                    )}
                    {metaText && (
                      <span attributes={textStyle.muted}>{metaText}</span>
                    )}
                  </text>
                  {(childBadge || rightText) && (
                    <text flexShrink={0} wrapMode="none">
                      {"  "}
                      {childBadge && (
                        <span
                          fg={
                            row.childWaiting
                              ? theme.status.warning
                              : theme.text.accent
                          }
                        >
                          {childBadge}
                        </span>
                      )}
                      {childBadge && rightText ? " " : ""}
                      {rightText && (
                        <span
                          fg={row.state === "ready" ? theme.text.muted : color}
                        >
                          {rightText}
                        </span>
                      )}
                    </text>
                  )}
                </Clickable>
              );
            }

            if (row.kind === "project") {
              const countLabel = `${row.threadCount} thread${row.threadCount === 1 ? "" : "s"}`;
              const liveParts = [
                row.waiting ? `${g.waiting}${row.waiting}` : "",
                row.running ? `${g.running}${row.running}` : "",
              ].filter(Boolean);
              const liveText = liveParts.join(" ");
              const rightLen =
                countLabel.length + (liveText ? liveText.length + 2 : 0) + 2;
              const leftRoom = Math.max(12, innerWidth - rightLen - 4);
              const nameText = shortenMiddle(
                row.project.name,
                Math.max(10, Math.floor(leftRoom * 0.5)),
                g.ellipsis,
              );
              const pathRoom = Math.max(0, leftRoom - nameText.length - 2);
              const pathText =
                pathRoom >= 6
                  ? `  ${shortenMiddle(row.shortPath, pathRoom, g.ellipsis)}`
                  : "";
              return (
                <Clickable
                  key={row.id}
                  flexDirection="row"
                  flexShrink={0}
                  backgroundColor={bg}
                  onClick={() => activate(row)}
                >
                  <text flexGrow={1} wrapMode="none" truncate>
                    <span fg={on ? theme.text.accent : theme.text.muted}>
                      {lead}{" "}
                    </span>
                    <span
                      fg={on ? theme.text.accent : theme.text.primary}
                      attributes={textStyle.heading}
                    >
                      {nameText}
                    </span>
                    {pathText && (
                      <span attributes={textStyle.muted}>{pathText}</span>
                    )}
                  </text>
                  <text flexShrink={0} wrapMode="none">
                    {"  "}
                    {liveText && (
                      <span
                        fg={
                          row.waiting ? theme.status.warning : theme.text.accent
                        }
                      >
                        {`${liveText}  `}
                      </span>
                    )}
                    <span attributes={textStyle.muted}>{countLabel}</span>
                  </text>
                </Clickable>
              );
            }

            if (row.kind === "all-threads") {
              return (
                <Clickable
                  key={row.id}
                  flexShrink={0}
                  backgroundColor={bg}
                  onClick={() => activate(row)}
                >
                  <text
                    fg={on ? theme.text.accent : theme.text.muted}
                    wrapMode="none"
                  >
                    {`${lead} → Show all ${row.total} threads`}
                    <span
                      attributes={textStyle.muted}
                    >{` (${row.hidden} more)`}</span>
                  </text>
                </Clickable>
              );
            }

            if (row.kind === "new-in-project") {
              return (
                <Clickable
                  key={row.id}
                  flexShrink={0}
                  backgroundColor={bg}
                  onClick={() => activate(row)}
                >
                  <text
                    fg={on ? theme.text.accent : theme.text.primary}
                    attributes={on ? textStyle.heading : 0}
                    wrapMode="none"
                  >
                    {`${lead} + New thread in ${row.project.name}`}
                  </text>
                </Clickable>
              );
            }

            return (
              <Clickable
                key={row.id}
                flexShrink={0}
                backgroundColor={bg}
                onClick={() => activate(row)}
              >
                <text
                  fg={on ? theme.text.accent : theme.text.muted}
                  wrapMode="none"
                >
                  {`${lead} + Open another folder…`}
                </text>
              </Clickable>
            );
          })}

          {selectable.length === 0 && (
            <text attributes={textStyle.muted}>
              {query.trim()
                ? "Nothing matches."
                : scopedProject
                  ? "No threads in this project yet."
                  : "No threads or projects yet."}
            </text>
          )}
        </box>

        <text
          marginTop={1}
          flexShrink={0}
          attributes={textStyle.muted}
          wrapMode="none"
          truncate
        >
          {scopedProject
            ? "↑↓ choose · Enter open · ^N new here · Esc back to all"
            : "↑↓ choose · Enter open · ^N new in project · Tab filter · Esc close"}
        </text>
      </box>
    </Backdrop>
  );
}
