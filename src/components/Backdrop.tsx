import type { ReactNode } from "react";

/** A dialog's layer: the whole screen, dimmed (black at 70%, blended over what is below), with the dialog in the middle. */
export function Backdrop(props: { zIndex: number; children: ReactNode }) {
  return (
    <box
      position="absolute"
      zIndex={props.zIndex}
      left={0}
      top={0}
      width="100%"
      height="100%"
      backgroundColor="#000000b3"
      justifyContent="center"
      alignItems="center"
    >
      {props.children}
    </box>
  );
}
