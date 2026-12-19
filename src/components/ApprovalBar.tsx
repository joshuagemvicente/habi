import { TextAttributes } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import { useState } from "react";
import type { ApprovalRequest } from "../agents/types";
import { useTheme } from "../hooks/useTheme";
import { glyph } from "../theme";
import { Clickable } from "./Clickable";
import { Pane } from "./Pane";

/** Shown in place of the composer while the thread waits for an approval (spec section 3). */
export function ApprovalBar(props: {
  request: ApprovalRequest;
  summary: string; // e.g. "+12 −3", from the tool call
  from?: string; // a child's request in its parent: 'Codex · "Run the tests"'
  more?: number; // approvals waiting after this one
  focused: boolean;
  onFocus: () => void;
  onRespond: (optionId: string) => void;
}) {
  const theme = useTheme();
  const { request, focused, onRespond } = props;
  const [cursor, setCursor] = useState(0);
  useKeyboard((key) => {
    if (!focused) return;
    const step = key.name === "down" || key.name === "j" ? 1 : key.name === "up" || key.name === "k" ? -1 : 0;
    if (step) return setCursor((c) => Math.min(request.options.length - 1, Math.max(0, c + step)));
    if (key.name === "return") return onRespond(request.options[cursor]!.id);
    const reject = request.options.find((o) => o.kind === "reject");
    if (key.name === "escape" && reject) onRespond(reject.id);
  });
  return (
    <Pane title={`${glyph.waiting} Approval needed${props.from ? ` · ${props.from}` : ""}${props.more ? ` · ${props.more} more waiting` : ""}`} height={request.options.length + 3} focused={props.focused} onFocus={props.onFocus}>
      <box flexDirection="row" flexShrink={0}>
        <text flexGrow={1} fg={theme.status.warning}>
          {request.title}
          {props.summary && `  ${props.summary}`}
        </text>
        <text attributes={TextAttributes.DIM}>F3 view diff · Esc reject</text>
      </box>
      {/* NOTE: own rows, not <select>: select ignores the mouse. A click chooses at once. */}
      {request.options.map((o, i) => {
        const on = i === cursor;
        return (
          <Clickable key={o.id} flexShrink={0} backgroundColor={on && focused ? theme.bg.overlay : undefined} onClick={() => onRespond(o.id)}>
            <text fg={on ? theme.text.accent : undefined}>
              {on ? `${glyph.cursor} ` : "  "}
              {o.label}
            </text>
          </Clickable>
        );
      })}
    </Pane>
  );
}
