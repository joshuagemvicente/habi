import { textStyle } from "../theme";
import { useKeyboard } from "@opentui/react";
import { useEffect, useState } from "react";
import { sessionTitle, type SavedSession } from "../agents/types";
import { Backdrop } from "../components/Backdrop";
import { useTheme } from "../hooks/useTheme";
import { PickDialog } from "./PickDialog";

/** /resume: the agent's earlier sessions of the thread's folder, also ones started outside habi (SPEC-phase2 step 13). */
export function SessionPickDialog(props: {
  /** Rejects with why the agent could not list them. */
  load: () => Promise<SavedSession[]>;
  /** Resolves with why the session did not open. */
  onPick: (session: SavedSession) => Promise<string | undefined>;
  dialogWidth: number;
}) {
  const theme = useTheme();
  const [found, setFound] = useState<SavedSession[] | null>(null);
  const [error, setError] = useState("");
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let live = true;
    setFound(null);
    setError("");
    props.load().then(
      (sessions) => live && setFound(sessions),
      (e: Error) => live && setError(e.message),
    );
    return () => void (live = false);
  }, [tries]);
  useKeyboard((key) => {
    if (error && key.name === "r") setTries((n) => n + 1);
  });
  if (!found || error)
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
          {error ? (
            <>
              <text fg={theme.status.error}>{error}</text>
              <text marginTop={1} attributes={textStyle.muted}>
                r try again · Esc back
              </text>
            </>
          ) : (
            <text attributes={textStyle.muted}>
              Looking for earlier sessions…
            </text>
          )}
        </box>
      </Backdrop>
    );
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
        if (session)
          void props.onPick(session).then((why) => setError(why ?? ""));
      }}
    />
  );
}
