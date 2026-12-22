import { textStyle } from "../theme";
import { Backdrop } from "../components/Backdrop";
import { Pane } from "../components/Pane";
import { useTheme } from "../hooks/useTheme";

/** Name a new group, or rename a group or a thread. Enter saves; Esc (in app.tsx) goes back. */
export function NameDialog(props: {
  title: string;
  label: string;
  initialName: string;
  placeholder: string;
  onSave: (name: string) => void;
  dialogWidth?: number;
}) {
  const theme = useTheme();
  const body = (
    <>
      <text attributes={textStyle.muted}>
        {props.label}, then Enter. Esc cancels.
      </text>
      <box flexDirection="row" flexShrink={0} marginTop={1}>
        <text fg={theme.text.muted}>{"Name  "}</text>
        {/* The input's own value on submit: a paste then Enter can arrive before the next render. */}
        <input
          flexGrow={1}
          value={props.initialName}
          placeholder={props.placeholder}
          focused
          onSubmit={props.onSave}
        />
      </box>
    </>
  );
  if (props.dialogWidth) {
    return (
      <Backdrop zIndex={20}>
        <box
          width={Math.min(58, props.dialogWidth - 4)}
          border
          borderStyle="rounded"
          borderColor={theme.border.focused}
          backgroundColor={theme.bg.overlay}
          flexDirection="column"
          paddingLeft={2}
          paddingRight={2}
          paddingTop={1}
          paddingBottom={1}
          title={` ${props.title} `}
        >
          {body}
        </box>
      </Backdrop>
    );
  }
  return (
    <Pane title={props.title} flexGrow={1} focused>
      {body}
    </Pane>
  );
}
