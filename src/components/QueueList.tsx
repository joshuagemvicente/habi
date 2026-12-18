import { useTheme } from "../hooks/useTheme";
import { Clickable } from "./Clickable";

/**
 * Above the composer: first the steers that wait to be read (step 13), then the thread's queued prompts
 * (SPEC-v1 step 12). One queued row each: the first line, then
 * Steer (step 13, only when given), Send now, Edit and Delete. ↑ from an empty prompt picks a row (MainScreen).
 */
export function QueueList(props: {
  steers?: string[]; // steered prompts the agent has not read yet
  items: string[];
  picked?: number | null; // the row the keys act on
  width: number; // columns for the row
  onSteer?: (index: number) => void; // the agent can steer the running turn
  onSendNow: (index: number) => void;
  onEdit: (index: number) => void;
  onDelete: (index: number) => void;
}) {
  const theme = useTheme();
  const room = Math.max(10, props.width - (props.onSteer ? 37 : 30)); // "Steer  Send now  Edit  Delete" and the margins take the rest
  const cut = (text: string, room: number) => {
    const line = text.split("\n")[0]!;
    return line.length > room || text.includes("\n") ? `${line.slice(0, room - 1)}…` : line;
  };
  return (
    <box flexDirection="column" flexShrink={0} paddingLeft={1} paddingRight={1}>
      {props.steers?.map((text, i) => (
        <text key={`steer-${i}`} fg={theme.text.muted}>
          {`Steer · waiting to be read  ${cut(text, Math.max(10, props.width - 30))}`}
        </text>
      ))}
      {props.items.map((text, i) => {
        const shown = cut(text, room);
        return (
          <box key={i} flexDirection="row" backgroundColor={i === props.picked ? theme.bg.overlay : undefined}>
            <text flexGrow={1} fg={i === props.picked ? undefined : theme.text.muted}>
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
