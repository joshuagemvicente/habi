import { useTerminalDimensions } from "@opentui/react";
import { useState } from "react";
import type { AgentImage } from "../agents/types";
import { useGlyphs, useTheme } from "../hooks/useTheme";
import { textStyle } from "../theme";
import { Clickable } from "./Clickable";

const MAX_COLS = 40;
const MAX_ROWS = 12; // both with the border

/** The cells a picture takes in this room, aspect kept: a cell is about twice as tall as wide. */
export function fitCells(
  size: { width: number; height: number },
  cols: number,
  rows: number,
) {
  const scale = Math.min(cols / size.width, (rows * 2) / size.height);
  return {
    cols: Math.max(1, Math.min(cols, Math.round(size.width * scale))),
    rows: Math.max(1, Math.min(rows, Math.round((size.height * scale) / 2))),
  };
}

/** A small picture over the conversation's bottom right corner; its parent is an empty row there. A click: full size. */
export function ImagePreview(props: {
  image: AgentImage;
  room: number; // the columns of the conversation
  mouseX?: number; // the mouse's column in it: the picture must not slide under the mouse, or it would blink
  inline?: boolean; // false: the terminal shows no pictures
  onOpen: (image: AgentImage) => void;
}) {
  const theme = useTheme();
  const g = useGlyphs();
  const { height } = useTerminalDimensions();
  const { image } = props;
  // A pasted file's size is known once it is read.
  const [read, setRead] = useState<{
    source: AgentImage["source"];
    width: number;
    height: number;
  } | null>(null);
  const size =
    image.width && image.height
      ? { width: image.width, height: image.height }
      : read?.source === image.source
        ? read
        : null;
  const right = props.room - (props.mouseX ?? 0) - 1;
  const left = props.mouseX ?? 0;
  const onRight = right >= MAX_COLS + 2 || right >= left;
  const cols = Math.min(MAX_COLS, (onRight ? right : left) - 2) - 2;
  const rows = Math.min(MAX_ROWS, Math.floor(height / 2)) - 2;
  if (cols < 8 || rows < 1) return null;
  const inline = props.inline !== false;
  const fit = size ? fitCells(size, cols, rows) : { cols, rows };
  const bytes =
    typeof image.source === "string"
      ? Bun.file(image.source).size
      : image.source.length;
  return (
    <Clickable
      position="absolute"
      {...(onRight ? { right: 1 } : { left: 1 })}
      bottom={0}
      width={(inline ? Math.max(fit.cols, 8) : cols) + 2}
      border
      borderStyle="rounded"
      customBorderChars={g.borderChars}
      borderColor={theme.border.focused}
      backgroundColor={theme.bg.overlay}
      alignItems="center"
      onClick={() => props.onOpen(image)}
    >
      {inline ? (
        <image
          source={image.source}
          fit="fit"
          width={fit.cols}
          height={fit.rows}
          onLoad={(i) =>
            setRead({ source: image.source, width: i.width, height: i.height })
          }
        />
      ) : (
        <>
          <text wrapMode="none" truncate>
            {image.name}
          </text>
          <text attributes={textStyle.muted} wrapMode="none" truncate>
            {size ? `${size.width}×${size.height} ${g.sep} ` : ""}
            {bytes < 1000 ? `${bytes} B` : `${Math.round(bytes / 1000)} KB`}
          </text>
        </>
      )}
    </Clickable>
  );
}
