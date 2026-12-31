import {
  MouseButton,
  type BoxRenderable,
  type MouseEvent,
} from "@opentui/core";
import { useRenderer } from "@opentui/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useGlyphs, useTheme } from "../hooks/useTheme";
import { textStyle } from "../theme";

/** A panel at a side of the screen: a header, and one border, at the conversation. Dragging that border changes the width. */
export function SidePanel(props: {
  side: "left" | "right";
  title: string;
  focused: boolean;
  onFocus: () => void;
  width?: number; // none: it fills the screen, without a border
  onResize?: (columns: number) => void; // its border is dragged there
  onResized?: (columns: number) => void; // and released
  action?: ReactNode; // at the end of the header
  paddingX?: number; // of what is under the header
  children: ReactNode;
}) {
  const { side, focused, width } = props;
  const theme = useTheme();
  const g = useGlyphs();
  const outer = useRef<BoxRenderable>(null);
  const drag = useRef<"down" | number | null>(null); // a number: the width it was dragged to
  const [edge, setEdge] = useState(false);
  const renderer = useRenderer();
  /** The width that puts the border under the mouse. */
  const columnsTo = (e: MouseEvent) =>
    side === "left"
      ? e.x - outer.current!.x + 1
      : outer.current!.x + outer.current!.width - e.x;
  const onEdge = (e: MouseEvent) =>
    width !== undefined && columnsTo(e) === outer.current!.width;
  useEffect(() => {
    if (!edge) return;
    renderer.setMousePointer("col-resize");
    return () => renderer.setMousePointer("default");
  }, [edge, renderer]);

  return (
    <box
      width={width}
      flexGrow={width ? undefined : 1}
      flexShrink={width ? 0 : 1}
      flexDirection="column"
      border={width ? [side === "left" ? "right" : "left"] : false}
      borderStyle={focused ? "heavy" : "single"}
      customBorderChars={g.borderChars}
      borderColor={
        focused || edge ? theme.border.focused : theme.border.default
      }
      ref={outer}
      onMouseDown={(e) => {
        if (e.button === MouseButton.LEFT && onEdge(e)) drag.current = "down";
        else props.onFocus();
      }}
      onMouseDrag={(e) => {
        if (!drag.current) return;
        drag.current = Math.max(1, columnsTo(e));
        props.onResize?.(drag.current);
      }}
      onMouseUp={() => {
        if (typeof drag.current === "number") props.onResized?.(drag.current);
        drag.current = null;
        setEdge(false);
      }}
      onMouseMove={(e) => setEdge(onEdge(e))}
      onMouseOut={() => drag.current || setEdge(false)}
    >
      {/* Header row with bottom rule matching the transcript header */}
      <box
        flexDirection="row"
        flexShrink={0}
        paddingLeft={1}
        paddingRight={1}
        border={["bottom"]}
        borderStyle={focused ? "heavy" : "single"}
        customBorderChars={g.borderChars}
        borderColor={focused ? theme.border.focused : theme.border.default}
      >
        <text
          fg={focused ? theme.text.accent : theme.text.primary}
          attributes={textStyle.heading}
          flexGrow={1}
        >
          {focused ? `${g.focus} ${props.title}` : props.title}
        </text>
        {props.action}
      </box>
      <box
        flexDirection="column"
        flexGrow={1}
        paddingLeft={props.paddingX}
        paddingRight={props.paddingX}
      >
        {props.children}
      </box>
    </box>
  );
}
