import { useEffect, useState } from "react";
import { useGlyphs, useTheme } from "../hooks/useTheme";
import { Clickable } from "./Clickable";

/** A message at the top right, below the dialogs, wrapped so all of it shows. A click or `ms` closes it; a new key shows it again. */
export function Toast(props: { text: string; ms?: number }) {
  const theme = useTheme();
  const g = useGlyphs();
  const [open, setOpen] = useState(true);
  const ms = props.ms ?? 10_000;
  useEffect(() => {
    const timer = setTimeout(() => setOpen(false), ms);
    return () => clearTimeout(timer);
  }, [ms]);
  if (!open) return null;
  return (
    <Clickable
      position="absolute"
      zIndex={15}
      top={1}
      right={1}
      width={48}
      border
      borderStyle="rounded"
      customBorderChars={g.borderChars}
      borderColor={theme.status.warning}
      backgroundColor={theme.bg.overlay}
      paddingLeft={1}
      paddingRight={1}
      onClick={() => setOpen(false)}
    >
      <text fg={theme.text.primary} wrapMode="word" selectable={false}>
        {props.text}
      </text>
    </Clickable>
  );
}
