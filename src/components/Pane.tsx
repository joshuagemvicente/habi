import type { ReactNode } from "react";
import { useGlyphs, useTheme } from "../hooks/useTheme";

/** A bordered box with a title. The focused pane gets a heavy border and focus glyph, so focus never relies on colour alone. */
export function Pane(props: {
  title: string;
  bottomTitle?: string;
  bottomTitleAlignment?: "left" | "center" | "right";
  borderColor?: string;
  titleColor?: string;
  focused?: boolean;
  onFocus?: () => void; // a click anywhere in the pane focuses it
  paddingX?: number;
  width?: number;
  height?: number;
  flexGrow?: number;
  children: ReactNode;
}) {
  const theme = useTheme();
  const g = useGlyphs();
  const {
    title,
    bottomTitle,
    bottomTitleAlignment,
    borderColor,
    titleColor,
    focused = false,
    onFocus,
    paddingX = 1,
    children,
    ...size
  } = props;

  return (
    <box
      {...size}
      flexShrink={size.width || size.height ? 0 : 1}
      border
      borderStyle={focused ? "heavy" : "rounded"}
      customBorderChars={g.borderChars}
      borderColor={
        borderColor ?? (focused ? theme.border.focused : theme.border.default)
      }
      title={focused ? ` ${g.focus} ${title} ` : ` ${title} `}
      titleColor={titleColor}
      bottomTitle={bottomTitle ? ` ${bottomTitle} ` : undefined}
      bottomTitleAlignment={bottomTitleAlignment}
      paddingLeft={paddingX}
      paddingRight={paddingX}
      onMouseDown={onFocus}
    >
      {children}
    </box>
  );
}
