import { TextAttributes } from "@opentui/core";
import { Pane } from "../components/Pane";
import { useTheme } from "../hooks/useTheme";
import { keyHelp } from "../keys";

// F1: every key, grouped by where it works. Two columns when wide; ↑↓ scroll when it does not fit.
const scopes = [...new Set(keyHelp.map((k) => k.scope))];
const KEYS_WIDTH = 22; // "  " + longest keys ("Shift+Enter, Ctrl+J") + gap

export function HelpScreen(props: { width: number }) {
  const theme = useTheme();
  const wide = props.width >= 110;
  // Balanced two-column split: Global + Prompt on left, Threads + Transcript + Approval on right.
  const columns = wide ? [["Global", "Prompt"], scopes.filter((s) => !["Global", "Prompt"].includes(s))] : [scopes];

  return (
    <box flexDirection="column" flexGrow={1}>
      <Pane title="Help · keys" flexGrow={1} focused>
        <scrollbox flexGrow={1} focused>
          <box flexDirection="row" gap={2} flexShrink={0}>
            {columns.map((column) => (
              <box key={column[0]} flexDirection="column" flexGrow={1} flexBasis={0}>
                {column.map((scope, i) => (
                  <box key={scope} flexDirection="column" flexShrink={0} marginTop={i ? 1 : 0}>
                    <text fg={theme.text.accent} attributes={TextAttributes.BOLD}>{scope}</text>
                    {keyHelp
                      .filter((k) => k.scope === scope)
                      .map((k) => (
                        <box key={k.keys} flexDirection="row" flexShrink={0}>
                          <text width={KEYS_WIDTH} flexShrink={0}>{`  ${k.keys}`}</text>
                          <text flexGrow={1} attributes={TextAttributes.DIM}>{k.label}</text>
                        </box>
                      ))}
                  </box>
                ))}
              </box>
            ))}
          </box>
        </scrollbox>
      </Pane>
      <box height={1} flexShrink={0} backgroundColor={theme.bg.surface} paddingLeft={1} paddingRight={1}>
        <text>
          <span fg={theme.text.accent} attributes={TextAttributes.BOLD}>likha</span>
          <span attributes={TextAttributes.DIM}>{" │ ↑↓ scroll · F1 or Esc close"}</span>
        </text>
      </box>
    </box>
  );
}
