import { textStyle } from "../theme";
import { useEffect, useState } from "react";
import { sessionTitle, type SavedSession } from "../agents/types";
import { Backdrop } from "../components/Backdrop";
import { useTheme } from "../hooks/useTheme";
import { PickDialog } from "./PickDialog";

/** /resume: the agent's earlier sessions of the thread's folder, also ones started outside habi (SPEC-phase2 step 13). */
export function SessionPickDialog(props: {
  load: () => Promise<SavedSession[]>;
  onPick: (session: SavedSession) => void;
  dialogWidth?: number;
}) {
  const theme = useTheme();
  const [found, setFound] = useState<SavedSession[] | null>(null);
  useEffect(() => {
    let live = true;
    void props.load().then((sessions) => live && setFound(sessions));
    return () => void (live = false);
  }, []);
  if (!found) {
    if (props.dialogWidth) {
      return (
        <Backdrop zIndex={20}>
          <box
            width={Math.min(56, props.dialogWidth - 4)}
            border
            borderStyle="rounded"
            borderColor={theme.border.focused}
            backgroundColor={theme.bg.overlay}
            paddingLeft={2}
            paddingRight={2}
            paddingTop={1}
            paddingBottom={1}
            title=" Earlier sessions "
          >
            <text attributes={textStyle.muted}>
              Looking for earlier sessions…
            </text>
          </box>
        </Backdrop>
      );
    }
    return <text>Looking for earlier sessions…</text>;
  }
  return (
    <PickDialog
      dialogWidth={props.dialogWidth}
      title="Earlier sessions of this folder"
      verb="open"
      empty="The agent lists no earlier sessions for this folder."
      choices={found.map((s) => ({
        id: s.sessionId,
        name: `${sessionTitle(s)}${s.updatedAt ? ` · ${s.updatedAt.slice(0, 16).replace("T", " ")}` : ""}`,
      }))}
      current={null}
      onPick={(id) => {
        const session = found.find((s) => s.sessionId === id);
        if (session) props.onPick(session);
      }}
    />
  );
}
