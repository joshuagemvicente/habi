import { TextAttributes } from "@opentui/core";
import type { AgentImage } from "../agents/types";
import { Pane } from "../components/Pane";

// One image as large as the terminal allows, aspect kept. Esc closes it (every route goes back on Esc).
export function ImageScreen(props: { image: AgentImage; width: number; height: number }) {
  const { name, width, height } = props.image;
  return (
    <box flexDirection="column" flexGrow={1}>
      <Pane title={`${name}${width && height ? ` · ${width}×${height}` : ""}`} flexGrow={1} focused>
        <image source={props.image.source} fit="fit" width={props.width - 4} height={props.height - 3} />
      </Pane>
      <text attributes={TextAttributes.DIM} flexShrink={0}>
        {" likha │ Esc close"}
      </text>
    </box>
  );
}
