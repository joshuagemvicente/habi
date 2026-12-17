import { TextAttributes } from "@opentui/core";
import { Pane } from "../components/Pane";
import { useTheme } from "../hooks/useTheme";
import { keyHelp } from "../keys";

// F1: every key, grouped by where it works. Two columns when wide; ↑↓ scroll when narrow.
const scopes = [...new Set(keyHelp.map((k) => k.scope))];
const KEYS_WIDTH = 21; // the longest keys, "Shift+Enter, Ctrl+J", and a gap

export function HelpScreen(props: { width: number }) {
  const theme = useTheme();
  const wide = props.width >= 110;
  const columns = wide ? [["Global", "Prompt", "Approval"], scopes.filter((s) => !["Global", "Prompt", "Approval"].includes(s))] : [scopes];

  return (
    <box flexDirection="column" flexGrow={1}>
      <Pane title="Help · keys" flexGrow={1} focused>
        <scrollbox flexGrow={1} focused>
          <box flexDirection="row" gap={4} flexShrink={0}>
            {columns.map((column) => (
              <box key={column[0]} flexDirection="column" flexGrow={1} flexBasis={0}>
                {column.map((scope, i) => (
                  <box key={scope} flexDirection="column" flexShrink={0} marginTop={i ? 1 : 0}>
                    <text fg={theme.text.accent} attributes={TextAttributes.BOLD}>{scope}</text>
                    {keyHelp
                      .filter((k) => k.scope === scope)
                      .map((k) => (
                        <text key={k.keys}>
                          {`  ${k.keys.padEnd(KEYS_WIDTH)}`}
                          <span attributes={TextAttributes.DIM}>{k.label}</span>
                        </text>
                      ))}
                  </box>
                ))}
              </box>
            ))}
          </box>
        </scrollbox>
      </Pane>
      <text attributes={TextAttributes.DIM} flexShrink={0}>
        {` likha │ ${wide ? "" : "↑↓ scroll · "}F1 or Esc close`}
      </text>
    </box>
  );
}
