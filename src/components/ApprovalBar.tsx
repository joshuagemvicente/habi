import { TextAttributes } from "@opentui/core";
import type { ApprovalRequest } from "../agents/types";
import { useTheme } from "../hooks/useTheme";
import { glyph } from "../theme";
import { Pane } from "./Pane";

/** Shown in place of the composer while the thread waits for an approval (spec section 3). */
export function ApprovalBar(props: {
  request: ApprovalRequest;
  summary: string; // e.g. "+12 −3", from the tool call
  focused: boolean;
  onFocus: () => void;
  onRespond: (optionId: string) => void;
}) {
  const theme = useTheme();
  const { request } = props;
  return (
    <Pane title={`${glyph.waiting} Approval needed`} height={request.options.length + 3} focused={props.focused} onFocus={props.onFocus}>
      <box flexDirection="row" flexShrink={0}>
        <text flexGrow={1} fg={theme.status.warning}>
          {request.title}
          {props.summary && `  ${props.summary}`}
        </text>
        <text attributes={TextAttributes.DIM}>F3 view diff · Esc reject</text>
      </box>
      {/* FIX: select ignores clicks; make the options Clickable rows like the sidebar. */}
      <select
        flexGrow={1}
        options={request.options.map((o) => ({ name: o.label, description: "" }))}
        showDescription={false}
        focused={props.focused}
        onSelect={(index) => {
          const option = request.options[index];
          if (option) props.onRespond(option.id);
        }}
      />
    </Pane>
  );
}
