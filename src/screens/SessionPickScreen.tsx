import { useEffect, useState } from "react";
import { sessionTitle, type SavedSession } from "../agents/types";
import { PickScreen } from "./PickScreen";

/** /resume: the agent's earlier sessions of the thread's folder, also ones started outside likha (SPEC-phase2 step 13). */
export function SessionPickScreen(props: { load: () => Promise<SavedSession[]>; onPick: (session: SavedSession) => void }) {
  const [found, setFound] = useState<SavedSession[] | null>(null);
  useEffect(() => {
    let live = true;
    void props.load().then((sessions) => live && setFound(sessions));
    return () => void (live = false);
  }, []);
  if (!found) return <text>Looking for earlier sessions…</text>;
  if (!found.length) return <text>The agent lists no earlier sessions for this folder. Press Esc.</text>;
  return (
    <PickScreen
      title="Earlier sessions of this folder"
      verb="open"
      choices={found.map((s) => ({ id: s.sessionId, name: `${sessionTitle(s)}${s.updatedAt ? ` · ${s.updatedAt.slice(0, 16).replace("T", " ")}` : ""}` }))}
      current={null}
      onPick={(id) => {
        const session = found.find((s) => s.sessionId === id);
        if (session) props.onPick(session);
      }}
    />
  );
}
