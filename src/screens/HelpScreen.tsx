import { textStyle } from "../theme";
import { Pane } from "../components/Pane";
import { useKeymap } from "../hooks/useKeymap";
import { useTheme } from "../hooks/useTheme";

// F1: every key, grouped by where it works. Two columns when wide; ↑↓ scroll when it does not fit.
const KEYS_WIDTH = 22; // "  " + longest keys ("Shift+Enter, Ctrl+J") + gap

export function HelpScreen(props: {
  width: number;
  warnings?: readonly string[];
}) {
  const theme = useTheme();
  const keymap = useKeymap();
  const scopes = [...new Set(keymap.help.map((k) => k.scope))];
  const wide = props.width >= 110;
  // Balanced two-column split: Global + Prompt on left, Threads + Transcript + Approval on right.
  const columns = wide
    ? [
        ["Global", "Prompt"],
        scopes.filter((s) => !["Global", "Prompt"].includes(s)),
      ]
    : [scopes];
  const notices = [...keymap.errors, ...(props.warnings ?? [])];

  return (
    <box flexDirection="column" flexGrow={1}>
      <Pane title="Help · keys" flexGrow={1} focused>
        <scrollbox flexGrow={1} focused>
          {notices.length > 0 && (
            <box flexDirection="column" flexShrink={0} marginBottom={1}>
              {notices.map((msg, i) => (
                <text key={i} fg={theme.status.warning}>{`! ${msg}`}</text>
              ))}
            </box>
          )}
          <box flexDirection="row" gap={2} flexShrink={0}>
            {columns.map((column) => (
              <box
                key={column[0]}
                flexDirection="column"
                flexGrow={1}
                flexBasis={0}
              >
                {column.map((scope, i) => (
                  <box
                    key={scope}
                    flexDirection="column"
                    flexShrink={0}
                    marginTop={i ? 1 : 0}
                  >
                    <text fg={theme.text.accent} attributes={textStyle.heading}>
                      {scope}
                    </text>
                    {keymap.help
                      .filter((k) => k.scope === scope)
                      .map((k, idx) => (
                        <box
                          key={`${k.id ?? k.keys}-${idx}`}
                          flexDirection="row"
                          flexShrink={0}
                        >
                          <text
                            width={KEYS_WIDTH}
                            flexShrink={0}
                          >{`  ${k.keys}`}</text>
                          <text flexGrow={1} attributes={textStyle.muted}>
                            {k.label}
                          </text>
                        </box>
                      ))}
                  </box>
                ))}
              </box>
            ))}
          </box>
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
            {" │ ↑↓ scroll · ? or Esc close"}
          </span>
        </text>
      </box>
    </box>
  );
}
