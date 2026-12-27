// What habi knows of a thread without its messages: they load when it is opened. No React.
import type { Message, Thread, ThreadSummary } from "./types";

const lastAt = (messages: Message[]) => {
  const last = messages.findLast((m) => "at" in m);
  return last && "at" in last ? last.at : undefined;
};
const lastPromptAt = (messages: Message[]) =>
  messages.findLast((m) => m.role === "user")?.at;
const lastTurnMs = (messages: Message[]) =>
  messages.findLast((m) => m.role === "turn-end")?.ms;

function turnsIn(messages: Message[]): ThreadSummary["turns"] {
  const turns: ThreadSummary["turns"] = [];
  let from: number | undefined;
  for (const m of messages) {
    if (m.role === "user" && !m.steer) from = m.at;
    if (m.role !== "turn-end" || from === undefined) continue;
    turns.push([from, from + m.ms]);
    from = undefined;
  }
  return turns;
}

/** undefined: no messages, so nothing to load. */
export const summaryOf = (messages: Message[]): ThreadSummary | undefined =>
  messages.length
    ? {
        at: lastAt(messages),
        promptAt: lastPromptAt(messages),
        turnMs: lastTurnMs(messages),
        turns: turnsIn(messages),
      }
    : undefined;

/** The thread as the lists need it: its messages stay behind. */
export const withoutMessages = (t: Thread): Thread => ({
  ...t,
  messages: [],
  summary: t.summary ?? summaryOf(t.messages),
});

export const isEmpty = (t: Thread) => !t.messages.length && !t.summary;

// What came since goes before the summary.
/** When something last happened in a thread: the time of its last message that has one. */
export const lastActivity = (t: Thread) => lastAt(t.messages) ?? t.summary?.at;
export const lastPrompt = (t: Thread) =>
  lastPromptAt(t.messages) ?? t.summary?.promptAt;
export const lastTurn = (t: Thread) =>
  lastTurnMs(t.messages) ?? t.summary?.turnMs;
export const turnsOf = (t: Thread) => [
  ...(t.summary?.turns ?? []),
  ...turnsIn(t.messages),
];
