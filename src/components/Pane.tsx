import type { ReactNode } from "react";
import { useTheme } from "../hooks/useTheme";

/** A bordered box with a title. The focused pane gets a heavy border and ▸, so focus never relies on colour alone. */
export function Pane(props: {
  title: string;
  focused?: boolean;
  width?: number;
  height?: number;
  flexGrow?: number;
  children: ReactNode;
}) {
  const theme = useTheme();
  const { title, focused = false, children, ...size } = props;

  return (
    <box
      {...size}
      flexShrink={size.width || size.height ? 0 : 1}
      border
      borderStyle={focused ? "heavy" : "rounded"}
      borderColor={focused ? theme.border.focused : theme.border.default}
      title={focused ? `▸ ${title}` : title}
    >
      {children}
    </box>
  );
}
