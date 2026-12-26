import { textStyle } from "../theme";
import { useGlyphs, useTheme } from "../hooks/useTheme";
import { isPastedText } from "../agents/types";
import { promptBody } from "../state/tasks";
import { queuedImages, queuedText, type Queued } from "../state/types";
import { Clickable } from "./Clickable";

/**
 * Above the composer: first the steers that wait to be read (step 13), then the thread's queued prompts
 * (SPEC-v1 step 12). One queued row each: the first line, then
 * Steer (step 13, only when given), Send now, Edit and Delete. ↑ from an empty prompt picks a row (MainScreen).
 */
export function QueueList(props: {
  steers?: string[]; // steered prompts the agent has not read yet
  tasks?: string[]; // a task's prompts that its agent has not got: a queued run's, or one that habi's stop kept
  items: Queued[];
  sending?: string | null; // what the first item waits for after Send now, e.g. "stopping Claude…"
  picked?: number | null; // the row the keys act on
  width: number; // columns for the row
  onSteer?: (index: number) => void; // the agent can steer the running turn
  onSendNow: (index: number) => void;
  onEdit: (index: number) => void;
  onDelete: (index: number) => void;
}) {
  const theme = useTheme();
  const g = useGlyphs();
  if (!props.steers?.length && !props.tasks?.length && !props.items.length)
    return null;
  const room = Math.max(10, props.width - (props.onSteer ? 39 : 32));
  const cut = (text: string, limit: number) => {
    const line = text.split("\n")[0]!;
    return line.length > limit || text.includes("\n")
      ? `${line.slice(0, limit - 1)}…`
      : line;
  };
  return (
    <box flexDirection="column" flexShrink={0} paddingLeft={2} paddingRight={2}>
      {props.steers?.map((text, i) => (
        <text key={`steer-${i}`} fg={theme.text.muted} wrapMode="none" truncate>
          {`Steer · waiting to be read  ${cut(text, Math.max(10, props.width - 32))}`}
        </text>
      ))}
      {props.tasks?.map((text, i) => (
        <text key={`task-${i}`} fg={theme.text.muted} wrapMode="none" truncate>
          {`Task · not sent yet  ${cut(promptBody(text), Math.max(10, props.width - 26))}`}
        </text>
      ))}
      {props.items.map((prompt, i) => {
        // An image is in the text as "[Image #1]"; a long pasted text has only its name.
        const pastes = (queuedImages(prompt) ?? []).filter(isPastedText);
        const shown = [
          cut(queuedText(prompt), room),
          ...pastes.map((p) => `${g.paste} ${p.name}`),
        ].join(" ");
        const picked = i === props.picked;
        const sending = i === 0 ? props.sending : null;
        return (
          <box
            key={i}
            flexDirection="row"
            backgroundColor={picked ? theme.bg.overlay : undefined}
          >
            <text
              flexGrow={1}
              fg={
                sending
                  ? theme.text.accent
                  : picked
                    ? theme.text.primary
                    : theme.text.muted
              }
              wrapMode="none"
              truncate
            >
              {sending
                ? `${sending} ${g.sep} ${shown}`
                : `queued ${i + 1}  ${shown}`}
            </text>
            {props.onSteer && !sending && !queuedImages(prompt) && (
              <Clickable onClick={() => props.onSteer!(i)}>
                <text
                  fg={picked ? theme.text.accent : undefined}
                  attributes={picked ? 0 : textStyle.muted}
                >
                  {" "}
                  Steer{" "}
                </text>
              </Clickable>
            )}
            {!sending && (
              <Clickable onClick={() => props.onSendNow(i)}>
                <text
                  fg={picked ? theme.text.accent : undefined}
                  attributes={picked ? 0 : textStyle.muted}
                >
                  {" "}
                  Send now{" "}
                </text>
              </Clickable>
            )}
            <Clickable onClick={() => props.onEdit(i)}>
              <text attributes={picked ? 0 : textStyle.muted}> Edit </text>
            </Clickable>
            <Clickable onClick={() => props.onDelete(i)}>
              <text attributes={picked ? 0 : textStyle.muted}> Delete </text>
            </Clickable>
          </box>
        );
      })}
    </box>
  );
}
