import type { BoxProps } from "@opentui/react";
import type { MouseEvent } from "@opentui/core";
import { useRef, useState } from "react";
import { useTheme } from "../hooks/useTheme";

/**
 * A box that shows a hover background and runs onClick on mouse-up.
 * NOTE: not on mouse-down, and not after a drag, so dragging to select text never clicks.
 */
export function Clickable({ onClick, backgroundColor, ...box }: BoxProps & { onClick?: (e: MouseEvent) => void }) {
  const theme = useTheme();
  const [hover, setHover] = useState(false);
  const dragged = useRef(false);
  return (
    <box
      {...box}
      backgroundColor={hover && onClick ? theme.bg.surface : backgroundColor}
      onMouseOver={() => setHover(true)}
      onMouseOut={() => setHover(false)}
      onMouseDown={() => (dragged.current = false)}
      onMouseDrag={() => (dragged.current = true)}
      onMouseUp={(e) => {
        if (!onClick || dragged.current) return; // NOTE: not e.isDragging: a press on text starts a selection, so even a plain click has it
        e.stopPropagation();
        onClick(e);
      }}
    />
  );
}
