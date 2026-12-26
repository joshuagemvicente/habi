// What a thread's first queued prompt waits for, in words. No React.
import { agentCatalog } from "../agents/catalog";
import type { Thread } from "./types";

/** now: the user chose Send now on it. Null: it just waits for its turn in the queue. */
export function sendingText(at: {
  thread: Thread;
  threads: Thread[];
  now: boolean;
}): string | null {
  const { thread, threads, now } = at;
  if (thread.waitingCheckout) {
    // One turn at a time edits in a folder; the service starts this one after it.
    const other = threads.find(
      (t) =>
        t.id !== thread.id &&
        t.workspaceId === thread.workspaceId &&
        !t.plan &&
        t.task?.mode !== "review" &&
        (t.status === "running" || t.status === "waiting"),
    );
    return other
      ? `Waiting for "${other.title}" to finish in this folder`
      : "Waiting for this folder to be free";
  }
  if (!now || (thread.status !== "running" && thread.status !== "waiting"))
    return null;
  const agent =
    agentCatalog.find((a) => a.id === thread.agentId)?.label ?? thread.agentId;
  return `Sending now · stopping ${agent}…`;
}
