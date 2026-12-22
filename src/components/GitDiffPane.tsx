import { type ScrollBoxRenderable } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import { useEffect, useRef, useState } from "react";
import { useSyntaxStyle } from "../hooks/useSyntaxStyle";
import { useGlyphs, useTheme } from "../hooks/useTheme";
import { changeRows, type GitFileDiff } from "../workspace/gitdiff";
import { textStyle } from "../theme";
import { Pane } from "./Pane";

export type GitDiffLoader = (
  cwd: string,
) => Promise<GitFileDiff[] | "not-repo">;

/**
 * Ctrl+G (SPEC-phase2 step 27): the project's working-tree diff at the right side, each changed file whole.
 * [ ] pick the file, n p jump to the next or previous change, r reads git again, ↑↓ scroll.
 * refresh: a value that changes when a turn ends or an edit is approved, so git is read again.
 */
export function GitDiffPane(props: {
  cwd: string;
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
  const [pick, setPick] = useState(0);
  const [reads, setReads] = useState(0); // r adds one
  const scroll = useRef<ScrollBoxRenderable>(null);
  const list = useRef<ScrollBoxRenderable>(null);
  const { cwd, load, refresh } = props;
  useEffect(() => {
    let live = true;
    load(cwd).then(
      (next) => live && setFiles(next),
      (e: unknown) =>
        live && setFiles(e instanceof Error ? e.message : String(e)),
    );
    return () => void (live = false);
  }, [cwd, load, refresh, reads]);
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

  const message =
    files === null
      ? "Reading git…"
      : files === "not-repo"
        ? "Not a git repository"
        : typeof files === "string"
          ? `git failed: ${files}`
          : !files.length
            ? "No changes"
            : null;
  return (
    <Pane
      title={`Git diff${shown.length ? ` · ${shown.length} file${shown.length === 1 ? "" : "s"}` : ""}`}
      width={props.width}
      focused={props.focused}
      onFocus={props.onFocus}
    >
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
            {file && (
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
