import type { AgentEvent } from "./types";

/** Collects events and hands them over in batches. Neighbouring text (or thought) deltas are merged into one event. */
export function bufferEvents(
  flush: (events: AgentEvent[]) => void,
  ms = 30,
): { push: (event: AgentEvent) => void; stop: () => void } {
  let batch: AgentEvent[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;

  const send = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (batch.length === 0) return;
    const events = batch;
    batch = [];
    flush(events);
  };

  const push = (event: AgentEvent) => {
    const last = batch.at(-1);
    if ((event.type === "text" || event.type === "thought") && (last?.type === "text" || last?.type === "thought") && last.type === event.type)
      batch[batch.length - 1] = { type: event.type, delta: last.delta + event.delta };
    else batch.push(event);
    // The end of a turn and a question to the user never wait for the timer.
    if (event.type === "approval-request" || event.type === "done" || event.type === "error") return send();
    timer ??= setTimeout(send, ms);
  };

  return { push, stop: send };
}
