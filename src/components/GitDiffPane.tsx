import { type ScrollBoxRenderable } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSyntaxStyle } from "../hooks/useSyntaxStyle";
import { useGlyphs, useTheme } from "../hooks/useTheme";
import {
  changeRows,
  gitViews,
  threadFiles,
  type GitFileDiff,
  type GitReview,
  type GitView,
} from "../workspace/gitdiff";
import type { Thread } from "../state/types";
import { textStyle } from "../theme";
import { Pane } from "./Pane";

export type GitDiffLoader = (
  root: string,
  view?: GitView,
  compare?: string,
) => Promise<GitReview | "not-repo">;

type PaneView = GitView | "thread"; // "thread": of all changes, the files that this thread changed
const views: { id: PaneView; label: string }[] = [
  gitViews[0]!,
  { id: "thread", label: "This thread" },
  ...gitViews.slice(1),
];

/**
 * Ctrl+G (SPEC-phase2 step 27): the changes in the thread's whole checkout at the right side, each file whole.
 * v V pick the view, b what commits are compared with, [ ] pick the file, n p jump to the next or previous change,
 * r reads git again, ↑↓ scroll.
 * refresh: a value that changes when a turn ends or an edit is approved, so git is read again.
 */
export function GitDiffPane(props: {
  cwd: string; // the checkout's root
  agentCwd: string; // the thread's own folder in it, as its agent writes it
  thread: Thread;
  error?: string; // the checkout is not there: nothing else is read in its place
  compare?: string;
  onPickCompare?: () => void;
  load: GitDiffLoader;
  refresh: string;
  width: number;
  focused: boolean;
  onFocus: () => void;
}) {
  const theme = useTheme();
  const g = useGlyphs();
  const syntaxStyle = useSyntaxStyle();
  const [read, setRead] = useState<{
    of: string; // the checkout and the view that were read: another one's files are never shown
    files: GitFileDiff[] | "not-repo" | string; // string: why git failed
    note?: string;
  } | null>(null);
  const [view, setView] = useState<PaneView>("all");
  const [pick, setPick] = useState(0);
  const [reads, setReads] = useState(0); // r adds one
  const scroll = useRef<ScrollBoxRenderable>(null);
  const list = useRef<ScrollBoxRenderable>(null);
  const { cwd, agentCwd, thread, load, refresh, compare, error } = props;
  const wanted = view === "thread" ? "all" : view;
  const against = view === "committed" ? compare : undefined;
  const of = `${wanted} ${cwd}`;
  useEffect(() => {
    if (error) return;
    let live = true;
    load(cwd, wanted, against).then(
      (next) =>
        live &&
        setRead({ of, ...(next === "not-repo" ? { files: next } : next) }),
      (e: unknown) =>
        live &&
        setRead({ of, files: e instanceof Error ? e.message : String(e) }),
    );
    return () => void (live = false);
  }, [cwd, load, refresh, reads, wanted, against, error]);
  const files = read?.of === of ? read.files : null;
  // Not on every message: git is read again when a tool call or a turn ends, and that is when the files can differ.
  const shown = useMemo(
    () =>
      !Array.isArray(files)
        ? []
        : view === "thread"
          ? threadFiles(files, thread, cwd, agentCwd)
          : files,
    [files, view, thread.id, cwd, agentCwd],
  );
  const cut =
    view === "thread" && Array.isArray(files) && files.some((f) => f.more);
  const at = Math.min(pick, Math.max(0, shown.length - 1));
  const file = shown[at];
  useEffect(() => list.current?.scrollChildIntoView(`git-file-${at}`), [at]);
  useEffect(
    () => void (scroll.current && (scroll.current.scrollTop = 0)),
    [file?.path],
  );

  useKeyboard((key) => {
    if (!props.focused) return;
    const jump = (dir: 1 | -1) => {
      const box = scroll.current;
      if (!box || !file) return;
      const rows = changeRows(file.diff).map((r) => Math.max(0, r - 2)); // two rows of context above the change
      const next =
        dir === 1
          ? rows.find((r) => r > box.scrollTop)
          : rows.findLast((r) => r < box.scrollTop);
      if (next !== undefined) box.scrollTop = next;
    };
    if (key.name === "v") {
      key.preventDefault();
      const step = key.shift ? views.length - 1 : 1;
      const from = views.findIndex((v) => v.id === view);
      setPick(0);
      return setView(views[(from + step) % views.length]!.id);
    }
    if (key.name === "b" && props.onPickCompare)
      return (key.preventDefault(), props.onPickCompare());
    if (key.name === "r") return (key.preventDefault(), setReads((n) => n + 1));
    if (key.name === "]")
      return (
        key.preventDefault(),
        setPick(Math.min(at + 1, shown.length - 1))
      );
    if (key.name === "[")
      return (key.preventDefault(), setPick(Math.max(at - 1, 0)));
    if (key.name === "n") return (key.preventDefault(), jump(1));
    if (key.name === "p") return (key.preventDefault(), jump(-1));
  });

  const message = error
    ? error
    : files === null
      ? "Reading git…"
      : files === "not-repo"
        ? "Not a git repository"
        : typeof files === "string"
          ? `git failed: ${files}`
          : !shown.length
            ? view === "all"
              ? "No changes"
              : view === "thread"
                ? "No uncommitted changes from this thread"
                : `Nothing ${views.find((v) => v.id === view)!.label.toLowerCase()}`
            : null;
  return (
    <Pane
      title={`Git diff${shown.length ? ` · ${shown.length} file${shown.length === 1 ? "" : "s"}` : ""}`}
      width={props.width}
      focused={props.focused}
      onFocus={props.onFocus}
    >
      <text
        flexShrink={0}
        wrapMode="none"
        truncate
        attributes={textStyle.muted}
      >
        {[
          `${views.find((v) => v.id === view)!.label} (v)`,
          view === "committed" ? read?.of === of && read.note : undefined,
          view === "thread" ? "not committed" : undefined,
        ]
          .filter(Boolean)
          .join(" · ")}
      </text>
      {view === "thread" && shown.length > 0 && (
        <text flexShrink={0} attributes={textStyle.muted}>
          May include changes from others.
        </text>
      )}
      {cut && (
        <text flexShrink={0} attributes={textStyle.muted}>
          Some untracked files were left out.
        </text>
      )}
      {message ? (
        <text attributes={textStyle.muted}>{message}</text>
      ) : (
        <>
          <scrollbox
            ref={list}
            height={Math.min(shown.length, 6)}
            flexShrink={0}
          >
            {shown.map((f, i) => (
              <text
                key={f.path}
                id={`git-file-${i}`}
                fg={i === at ? theme.text.accent : undefined}
                attributes={i === at ? textStyle.heading : 0}
                onMouseDown={() => setPick(i)}
              >
                {`${i === at ? g.focus : " "} ${f.path}  `}
                <span attributes={textStyle.muted}>{f.stat}</span>
              </text>
            ))}
          </scrollbox>
          {/* NOTE: no wrap, so one diff line is one row: the box height and the n p rows stay right; a long line is cut. */}
          <scrollbox ref={scroll} flexGrow={1} focused={props.focused}>
            {file?.note && (
              <text attributes={textStyle.muted}>{file.note}</text>
            )}
            {file && !file.note && (
              <box height={file.rows} flexShrink={0}>
                <diff
                  key={file.path}
                  diff={file.diff}
                  view="unified"
                  wrapMode="none"
                  showLineNumbers
                  filetype={file.path.split(".").pop()}
                  syntaxStyle={syntaxStyle}
                />
              </box>
            )}
          </scrollbox>
        </>
      )}
    </Pane>
  );
}
