import { textStyle } from "../theme";
import type { KeyEvent, ScrollBoxRenderable } from "@opentui/core";
import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import { useEffect, useRef, useState } from "react";
import { useAppHeight } from "../components/DevBanner";
import { Pane } from "../components/Pane";
import { useSyntaxStyle } from "../hooks/useSyntaxStyle";
import { useGlyphs, useTheme } from "../hooks/useTheme";
import type { ToolCall } from "../agents/types";
import { diffStat, fileDiffs, shortenMiddle } from "../state/transcript";

// F3: one tool call's diff, one file at a time (docs/specs/2-better-diff-review.md). [ ] or a click: the file;
// ←→ or Tab: Unified or Split; ↑↓ scroll.
const views = ["unified", "split"] as const;
const LIST_WIDTH = 32; // the file list beside the diff, from 100 columns

export function DiffScreen(props: { call: ToolCall | undefined }) {
  const theme = useTheme();
  const g = useGlyphs();
  const { width } = useTerminalDimensions();
  const height = useAppHeight();
  const syntaxStyle = useSyntaxStyle();
  const [view, setView] = useState<(typeof views)[number]>("unified");
  const [pick, setPick] = useState(0);
  const list = useRef<ScrollBoxRenderable>(null);
  // A diff that does not parse gives one file with no name and no rows; a patch without file headers has only rows.
  const files = fileDiffs(props.call?.diff ?? "")
    .filter((f) => f.path || f.rows)
    .map((f) => ({ ...f, path: f.path || "Unnamed file" }));
  const at = Math.min(pick, Math.max(0, files.length - 1));
  const file = files[at];
  const beside = width >= 100;
  // Above the diff the list gets at most 4 rows, and fewer when that leaves the diff under 8.
  const listRows = Math.min(files.length, 4, Math.max(1, height - 13));
  useEffect(
    () => list.current?.scrollChildIntoView(`diff-file-${at}`),
    [at, listRows, beside],
  );
  useKeyboard((key: KeyEvent) => {
    if (key.name === "left" || key.name === "right" || key.name === "tab")
      setView((v) => (v === "unified" ? "split" : "unified"));
    if (key.name === "]") setPick(Math.min(at + 1, files.length - 1));
    if (key.name === "[") setPick(Math.max(at - 1, 0));
  });
  const title = props.call
    ? `Diff · ${props.call.title} · ${diffStat(props.call.diff ?? "")}`
    : "Diff";

  return (
    <box flexDirection="column" flexGrow={1}>
      <Pane title={title} flexGrow={1} focused>
        <text flexShrink={0}>
          {views.map((v) => (
            <span
              key={v}
              fg={v === view ? theme.text.accent : undefined}
              attributes={v === view ? textStyle.heading : textStyle.muted}
            >
              {v === view
                ? `[${v === "unified" ? "Unified" : "Split"}]`
                : ` ${v === "unified" ? "Unified" : "Split"} `}
              {"  "}
            </span>
          ))}
        </text>
        <box flexDirection={beside ? "row" : "column"} flexGrow={1}>
          {files.length > 1 && (
            <scrollbox
              ref={list}
              focusable={false} // a click picks a file; ↑↓ stay with the diff
              flexShrink={0}
              {...(beside
                ? { width: LIST_WIDTH, marginRight: 1 }
                : { height: listRows })}
            >
              {files.map((f, i) => {
                const stat = diffStat(f.diff);
                // Borders, padding, the scrollbar, the mark and the gaps take the other columns.
                const room = (beside ? LIST_WIDTH - 1 : width - 5) - 4;
                return (
                  <text
                    key={i}
                    id={`diff-file-${i}`}
                    wrapMode="none"
                    fg={i === at ? theme.text.accent : undefined}
                    attributes={i === at ? textStyle.heading : 0}
                    onMouseDown={() => setPick(i)}
                  >
                    {`${i === at ? g.focus : " "} ${shortenMiddle(f.path, room - stat.length)}  `}
                    <span attributes={textStyle.muted}>{stat}</span>
                  </text>
                );
              })}
            </scrollbox>
          )}
          {/* The key: another file starts at its top. */}
          <scrollbox key={at} flexGrow={1} focused>
            {!file && (
              <text attributes={textStyle.muted}>
                This tool call has no diff (or its thread was deleted).
              </text>
            )}
            {file && <text fg={theme.text.accent}>{file.path}</text>}
            {file && !file.rows && (
              <text attributes={textStyle.muted}>
                No text changes to display.
              </text>
            )}
            {file && file.rows > 0 && (
              // NOTE: wrapMode "none": a wrapped line makes the diff taller than this box, and the file's end is cut.
              <box
                height={view === "unified" ? file.rows : file.splitRows}
                flexShrink={0}
              >
                <diff
                  diff={file.diff}
                  view={view}
                  wrapMode="none"
                  showLineNumbers
                  filetype={file.path.split(".").pop()}
                  syntaxStyle={syntaxStyle}
                />
              </box>
            )}
          </scrollbox>
        </box>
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
            {` │ ${files.length > 1 ? "[ ] file · " : ""}←→ unified or split · ↑↓ scroll · Ctrl+D or Esc close`}
          </span>
        </text>
      </box>
    </box>
  );
}
