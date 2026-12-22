import type { BoxProps } from "@opentui/react";
import { MouseButton, type MouseEvent } from "@opentui/core";
import { useRef, useState } from "react";
import { useTheme } from "../hooks/useTheme";

/**
 * A box that shows a hover background and runs onClick (left button) or onRightClick on mouse-up.
 * NOTE: not on mouse-down, and not after a drag, so dragging to select text never clicks.
 */
export function Clickable({
  onClick,
  onRightClick,
  backgroundColor,
  ...box
}: BoxProps & {
  onClick?: (e: MouseEvent) => void;
  onRightClick?: (e: MouseEvent) => void;
}) {
  const theme = useTheme();
  const [hover, setHover] = useState(false);
  const dragged = useRef(false);
  const button = useRef<number>(MouseButton.LEFT); // NOTE: from mouse-down: a terminal without SGR mouse reports no button on release
  return (
    <box
      {...box}
      backgroundColor={hover && onClick ? theme.bg.surface : backgroundColor}
      onMouseOver={() => setHover(true)}
      onMouseOut={() => setHover(false)}
      onMouseDown={(e) => (
        (dragged.current = false),
        (button.current = e.button)
      )}
      onMouseDrag={() => (dragged.current = true)}
      onMouseUp={(e) => {
        const run =
          button.current === MouseButton.LEFT
            ? onClick
            : button.current === MouseButton.RIGHT
              ? onRightClick
              : undefined;
        if (!run || dragged.current) return; // NOTE: not e.isDragging: a press on text starts a selection, so even a plain click has it
        e.stopPropagation();
        run(e);
      }}
    />
  );
}
