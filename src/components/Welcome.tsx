import { TextAttributes } from "@opentui/core";
import { useTheme } from "../hooks/useTheme";

/** A calm, centred block: a title, a dim line, label/value rows, and key tips. Used in a new thread and on a first start. */
export function Welcome(props: { title: string; subtitle: string; rows: [string, string][]; tips: [string, string][] }) {
  const theme = useTheme();
  const pad = Math.max(...[...props.rows, ...props.tips].map(([k]) => k.length)) + 2; // one column for both lists
  return (
    <box flexGrow={1} justifyContent="center" alignItems="center">
      <box flexDirection="column">
        <text fg={theme.text.accent} attributes={TextAttributes.BOLD}>
          {props.title}
        </text>
        <text attributes={TextAttributes.DIM}>{props.subtitle}</text>
        <box marginTop={1} flexDirection="column">
          {props.rows.map(([label, value]) => (
            <text key={label}>
              <span attributes={TextAttributes.DIM}>{label.padEnd(pad)}</span>
              {value}
            </text>
          ))}
        </box>
        <box marginTop={1} flexDirection="column">
          {props.tips.map(([key, what]) => (
            <text key={key}>
              <span fg={theme.text.accent}>{key.padEnd(pad)}</span>
              <span attributes={TextAttributes.DIM}>{what}</span>
            </text>
          ))}
        </box>
      </box>
    </box>
  );
}
