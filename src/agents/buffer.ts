import type { AgentEvent } from "./types";

/**
 * Collects events and hands them over in batches. Neighbouring text (or thought) deltas are merged into one event.
 * SPEC-phase2 10c: reply text comes out at an even rate: each tick gives at most an eighth of the text that waits
 * (8 characters at least), so a burst (Claude sends about 220 characters in 8 ms) shows over about 8 ticks and a
 * long backlog never lags more than that. Events after waiting text wait too, so the order stays.
 */
export function bufferEvents(
  flush: (events: AgentEvent[]) => void,
  ms = 30,
): { push: (event: AgentEvent) => void; stop: () => void } {
  let batch: AgentEvent[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;

  const send = (all = true) => {
    if (timer) clearTimeout(timer);
    timer = null;
    let budget = all
      ? Infinity
      : Math.max(
          8,
          Math.ceil(
            batch.reduce(
              (n, e) => n + (e.type === "text" ? e.delta.length : 0),
              0,
            ) / 8,
          ),
        );
    const out: AgentEvent[] = [];
    while (batch.length) {
      const e = batch[0]!;
      if (e.type === "text" && e.delta.length > budget) {
        out.push({ type: "text", delta: e.delta.slice(0, budget) });
        batch[0] = { type: "text", delta: e.delta.slice(budget) };
        break;
      }
      if (e.type === "text") budget -= e.delta.length;
      out.push(batch.shift()!);
    }
    if (batch.length) timer = setTimeout(() => send(false), ms);
    if (out.length) flush(out);
  };

  const push = (event: AgentEvent) => {
    const last = batch.at(-1);
    if (
      (event.type === "text" || event.type === "thought") &&
      (last?.type === "text" || last?.type === "thought") &&
      last.type === event.type
    )
      batch[batch.length - 1] = {
        type: event.type,
        delta: last.delta + event.delta,
      };
    else batch.push(event);
    // The end of a turn and a question to the user never wait for the timer.
    if (
      event.type === "approval-request" ||
      event.type === "done" ||
      event.type === "error"
    )
      return send();
    timer ??= setTimeout(() => send(false), ms);
  };

  return { push, stop: () => send() };
}
