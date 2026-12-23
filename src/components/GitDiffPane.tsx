import { type ScrollBoxRenderable } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import { useEffect, useRef, useState } from "react";
import { useSyntaxStyle } from "../hooks/useSyntaxStyle";
import { useGlyphs, useTheme } from "../hooks/useTheme";
import {
  changeRows,
  gitViews,
  type GitFileDiff,
  type GitReview,
  type GitView,
} from "../workspace/gitdiff";
import { textStyle } from "../theme";
import { Pane } from "./Pane";

export type GitDiffLoader = (
  root: string,
  view?: GitView,
  compare?: string,
) => Promise<GitReview | "not-repo">;

/**
 * Ctrl+G (SPEC-phase2 step 27): the changes in the thread's whole checkout at the right side, each file whole.
 * v V pick the view, b what commits are compared with, [ ] pick the file, n p jump to the next or previous change,
 * r reads git again, ↑↓ scroll.
 * refresh: a value that changes when a turn ends or an edit is approved, so git is read again.
 */
export function GitDiffPane(props: {
  cwd: string; // the checkout's root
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
  const [files, setFiles] = useState<
    GitFileDiff[] | "not-repo" | string | null
  >(null); // string: why git failed
  const [note, setNote] = useState<string | undefined>();
  const [view, setView] = useState<GitView>("all");
  const [pick, setPick] = useState(0);
  const [reads, setReads] = useState(0); // r adds one
  const scroll = useRef<ScrollBoxRenderable>(null);
  const list = useRef<ScrollBoxRenderable>(null);
  const { cwd, load, refresh, compare, error } = props;
  const against = view === "committed" ? compare : undefined;
  useEffect(() => {
    if (error) return;
    let live = true;
    load(cwd, view, against).then(
      (next) => {
        if (!live) return;
        setFiles(next === "not-repo" ? next : next.files);
        setNote(next === "not-repo" ? undefined : next.note);
      },
      (e: unknown) =>
        live && setFiles(e instanceof Error ? e.message : String(e)),
    );
    return () => void (live = false);
  }, [cwd, load, refresh, reads, view, against, error]);
  const shown = Array.isArray(files) ? files : [];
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
      const step = key.shift ? gitViews.length - 1 : 1;
      const from = gitViews.findIndex((v) => v.id === view);
      setFiles(null);
      setPick(0);
      return setView(gitViews[(from + step) % gitViews.length]!.id);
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
          : !files.length
            ? view === "all"
              ? "No changes"
              : `Nothing ${gitViews.find((v) => v.id === view)!.label.toLowerCase()}`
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
          `${gitViews.find((v) => v.id === view)!.label} (v)`,
          view === "committed" ? note : undefined,
        ]
          .filter(Boolean)
          .join(" · ")}
      </text>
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
