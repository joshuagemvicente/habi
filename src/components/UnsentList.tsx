import { useEffect, useState } from "react";
import { attachmentName, isPastedText } from "../agents/types";
import type { Unsent } from "../core/service-client";
import { useGlyphs, useTheme } from "../hooks/useTheme";
import { textStyle } from "../theme";
import { Clickable } from "./Clickable";

/** Above the composer: why the prompt in it was not sent, and each sent prompt that is not known to be accepted. */
export function UnsentList(props: {
  items: readonly Unsent[];
  notice: string;
  onPutBack: (item: Unsent) => void;
  onDismiss: (id: string) => void;
}) {
  const theme = useTheme();
  if (!props.items.length && !props.notice) return null;
  return (
    <box flexDirection="column" flexShrink={0} paddingLeft={2} paddingRight={2}>
      {props.notice && <text fg={theme.status.warning}>{props.notice}</text>}
      {props.items.map((item) => (
        <Row key={item.id} {...props} item={item} />
      ))}
    </box>
  );
}

function Row(props: {
  item: Unsent;
  onPutBack: (item: Unsent) => void;
  onDismiss: (id: string) => void;
}) {
  const theme = useTheme();
  const g = useGlyphs();
  const { item } = props;
  const waiting = item.state === "sending" || item.state === "checking";
  // An answer normally comes at once: only a slow one is worth a row.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 1000);
    return () => clearTimeout(timer);
  }, []);
  if (item.state === "taken" || (item.state === "sending" && !slow))
    return null; // taken: on its way into the composer
  const files = (item.images ?? []).map(
    (a) => `${isPastedText(a) ? g.paste : g.image} ${attachmentName(a)}`,
  );
  const what = [item.text.split("\n")[0], ...files].filter(Boolean).join("  ");
  return (
    <>
      {!waiting && <text fg={theme.status.warning}>{item.note}</text>}
      <box flexDirection="row">
        <text
          flexGrow={1}
          attributes={textStyle.muted}
          wrapMode="none"
          truncate
        >
          {item.state === "sending"
            ? `Sending${g.ellipsis}  ${what}`
            : item.state === "checking"
              ? `Checking if it was sent${g.ellipsis}  ${what}`
              : what}
        </text>
        {!waiting && (
          <>
            <Clickable onClick={() => props.onPutBack(item)}>
              <text fg={theme.text.accent}> ↑ Put back </text>
            </Clickable>
            <Clickable onClick={() => props.onDismiss(item.id)}>
              <text attributes={textStyle.muted}> Dismiss </text>
            </Clickable>
          </>
        )}
      </box>
    </>
  );
}
