import { useTheme } from "../hooks/useTheme";
import { Clickable } from "./Clickable";

/**
 * The thread's queued prompts, above the composer (SPEC-v1 step 12). One row each: the first line, then
 * Steer (step 13, only when given), Send now, Edit and Delete. TODO: [phase 1] reach the rows from the keyboard too; today they take clicks only.
 */
export function QueueList(props: {
  items: string[];
  width: number; // columns for the row
  onSteer?: (index: number) => void; // the agent can steer the running turn
  onSendNow: (index: number) => void;
  onEdit: (index: number) => void;
  onDelete: (index: number) => void;
}) {
  const theme = useTheme();
  const room = Math.max(10, props.width - (props.onSteer ? 37 : 30)); // "Steer  Send now  Edit  Delete" and the margins take the rest
  return (
    <box flexDirection="column" flexShrink={0} paddingLeft={1} paddingRight={1}>
      {props.items.map((text, i) => {
        const line = text.split("\n")[0]!;
        const shown = line.length > room || text.includes("\n") ? `${line.slice(0, room - 1)}…` : line;
        return (
          <box key={i} flexDirection="row">
            <text flexGrow={1} fg={theme.text.muted}>
              {`queued ${i + 1}  ${shown}`}
            </text>
            {props.onSteer && (
              <Clickable onClick={() => props.onSteer!(i)}>
                <text fg={theme.text.accent}> Steer </text>
              </Clickable>
            )}
            <Clickable onClick={() => props.onSendNow(i)}>
              <text fg={theme.text.accent}> Send now </text>
            </Clickable>
            <Clickable onClick={() => props.onEdit(i)}>
              <text> Edit </text>
            </Clickable>
            <Clickable onClick={() => props.onDelete(i)}>
              <text> Delete </text>
            </Clickable>
          </box>
        );
      })}
    </box>
  );
}
