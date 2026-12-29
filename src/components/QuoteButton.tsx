import {
  MarkdownRenderable,
  type Renderable,
  type Selection,
} from "@opentui/core";
import { useTerminalDimensions } from "@opentui/react";
import { useKeymap } from "../hooks/useKeymap";
import { useTheme } from "../hooks/useTheme";
import { textStyle } from "../theme";
import { Clickable } from "./Clickable";
import { useBannerRows } from "./DevBanner";

const inReply = (r: Renderable | null): boolean =>
  r !== null && (r instanceof MarkdownRenderable || inReply(r.parent));

/** The highlighted text when all of it is in the agent's replies (only they are markdown); undefined otherwise. */
export function replyText(selection: Selection | null) {
  const parts = selection?.selectedRenderables ?? [];
  if (!parts.length || !parts.every(inReply)) return undefined;
  return selection!.getSelectedText().trim() || undefined;
}

/** Beside the place where a highlight of a reply ended: puts it in the prompt as a quote. */
export function QuoteButton(props: {
  x: number;
  y: number;
  onClick: () => void;
}) {
  const theme = useTheme();
  const { width } = useTerminalDimensions();
  const y = props.y - useBannerRows(); // the mouse counts from the terminal's top
  const label = " Quote ";
  const shown = useKeymap().displayKeys("quote"); // empty when the user gave its key to another action
  const keys = shown && `${shown} `;
  return (
    <Clickable
      position="absolute"
      zIndex={15}
      left={Math.max(0, Math.min(props.x, width - label.length - keys.length))}
      top={y > 0 ? y - 1 : 1}
      backgroundColor={theme.bg.overlay}
      onClick={props.onClick}
    >
      <text wrapMode="none" selectable={false}>
        <span fg={theme.text.accent}>{label}</span>
        <span attributes={textStyle.muted}>{keys}</span>
      </text>
    </Clickable>
  );
}
