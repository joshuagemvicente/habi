import { textStyle } from "../theme";
import { type KeyEvent } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import { useState } from "react";
import { Pane } from "../components/Pane";
import { useSyntaxStyle } from "../hooks/useSyntaxStyle";
import { useTheme } from "../hooks/useTheme";
import type { ToolCall } from "../agents/types";
import { diffStat, fileDiffs } from "../state/transcript";

// F3: one tool call's full diff, one OpenTUI `diff` per file. ←→ or Tab: Unified or Split; ↑↓ scroll (SPEC-phase1 5.1).
const views = ["unified", "split"] as const;

export function DiffScreen(props: { call: ToolCall | undefined }) {
  const theme = useTheme();
  const syntaxStyle = useSyntaxStyle();
  const [view, setView] = useState<(typeof views)[number]>("unified");
  useKeyboard((key: KeyEvent) => {
    if (key.name === "left" || key.name === "right" || key.name === "tab")
      setView((v) => (v === "unified" ? "split" : "unified"));
  });
  const files = props.call?.diff ? fileDiffs(props.call.diff) : [];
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
        <scrollbox flexGrow={1} focused>
          {files.length === 0 && (
            <text attributes={textStyle.muted}>
              This tool call has no diff (or its thread was deleted).
            </text>
          )}
          {files.map((f) => (
            <box key={f.path} flexDirection="column" flexShrink={0}>
              <text fg={theme.text.accent}>{f.path}</text>
              {/* NOTE: wrapMode "none": a wrapped line makes the diff taller than this box, and the file's end is cut. */}
              <box height={view === "unified" ? f.rows : f.splitRows}>
                <diff
                  diff={f.diff}
                  view={view}
                  wrapMode="none"
                  showLineNumbers
                  filetype={f.path.split(".").pop()}
                  syntaxStyle={syntaxStyle}
                />
              </box>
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
            {" │ ←→ unified or split · ↑↓ scroll · Ctrl+D or Esc close"}
          </span>
        </text>
      </box>
    </box>
  );
}
