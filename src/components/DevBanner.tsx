import { useTerminalDimensions } from "@opentui/react";
import { createContext, useContext, type ReactNode } from "react";
import { useTheme } from "../hooks/useTheme";
import { textStyle } from "../theme";

const BannerRows = createContext(0);
/** The rows above the app: what is placed by the terminal's own rows takes them off. */
export const useBannerRows = () => useContext(BannerRows);
/** The rows the app can draw in. */
export const useAppHeight = () =>
  useTerminalDimensions().height - useBannerRows();

/** `bun dev` shows on every screen, above dialogs too, that this is not the installed habi. */
export function DevBanner(props: { children: ReactNode }) {
  const theme = useTheme();
  return (
    <box flexDirection="column" width="100%" height="100%">
      <box
        height={1}
        flexShrink={0}
        alignItems="center"
        backgroundColor={theme.status.warning}
      >
        <text
          fg={theme.bg.base}
          attributes={textStyle.heading}
          selectable={false}
        >
          DEVELOPMENT BUILD
        </text>
      </box>
      <BannerRows.Provider value={1}>
        <box flexGrow={1} flexShrink={1} minHeight={0}>
          {props.children}
        </box>
      </BannerRows.Provider>
    </box>
  );
}
