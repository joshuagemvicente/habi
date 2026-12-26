import type { BoxProps } from "@opentui/react";
import { MouseButton, type MouseEvent } from "@opentui/core";
import { useRef, useState } from "react";
import { useTheme } from "../hooks/useTheme";

/**
 * A box that shows a hover background and runs onClick (left button) or onRightClick on mouse-up.
 * NOTE: not on mouse-down, and not after a drag, so dragging to select text never clicks. A hand moves a little during a
 * click, so one cell is not a drag.
 */
export function Clickable({
  onClick,
  onRightClick,
  quiet,
  backgroundColor,
  ...box
}: BoxProps & {
  onClick?: (e: MouseEvent) => void;
  onRightClick?: (e: MouseEvent) => void;
  quiet?: boolean; // no hover background: only a part of it is a button
}) {
  const theme = useTheme();
  const [hover, setHover] = useState(false);
  const dragged = useRef(false);
  const from = useRef({ x: 0, y: 0 });
  const button = useRef<number>(MouseButton.LEFT); // NOTE: from mouse-down: a terminal without SGR mouse reports no button on release
  return (
    <box
      {...box}
      backgroundColor={
        hover && onClick && !quiet ? theme.bg.surface : backgroundColor
      }
      onMouseOver={() => setHover(true)}
      onMouseOut={() => setHover(false)}
      onMouseDown={(e) => (
        (dragged.current = false),
        (from.current = { x: e.x, y: e.y }),
        (button.current = e.button)
      )}
      onMouseDrag={(e) => {
        if (
          Math.abs(e.x - from.current.x) > 1 ||
          Math.abs(e.y - from.current.y) > 1
        )
          dragged.current = true;
      }}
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
