import { textStyle } from "../theme";
import { useKeyboard } from "@opentui/react";
import type { AgentImage } from "../agents/types";
import { Pane } from "../components/Pane";
import { useOpenUrl } from "../hooks/useOpenUrl";

// One image as large as the terminal allows, aspect kept. Esc closes it (every route goes back on Esc).
export function ImageScreen(props: {
  image: AgentImage;
  width: number;
  height: number;
  inlineImages?: boolean;
}) {
  const { name, width, height, source } = props.image;
  const inline = props.inlineImages !== false;
  const openUrl = useOpenUrl();
  const filePath = typeof source === "string" ? source : null;

  useKeyboard((key) => {
    if (!inline && filePath && key.name === "o") {
      key.preventDefault();
      openUrl(filePath);
    }
  });

  return (
    <box flexDirection="column" flexGrow={1}>
      <Pane
        title={`${name}${width && height ? ` · ${width}×${height}` : ""}`}
        flexGrow={1}
        focused
      >
        {inline ? (
          <image
            source={source}
            fit="fit"
            width={props.width - 4}
            height={props.height - 3}
          />
        ) : (
          <box flexDirection="column" padding={1} gap={1}>
            <text>Inline images are not supported in this terminal.</text>
            {filePath && <text attributes={textStyle.muted}>{filePath}</text>}
            {filePath && (
              <text attributes={textStyle.muted}>
                Press o to open this image in your system viewer.
              </text>
            )}
          </box>
        )}
      </Pane>
      <text attributes={textStyle.muted} flexShrink={0}>
        {!inline && filePath
          ? " habi │ o open externally · Esc close"
          : " habi │ Esc close"}
      </text>
    </box>
  );
}
