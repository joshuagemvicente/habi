import type { Agent, AgentEvent, PromptRequest } from "../../src/agents/types";
import { createFakeAgent } from "./fake-agent";

export type Turn = PromptRequest & {
  emit: (e: AgentEvent) => void;
  end: (reply?: string) => Promise<void>;
  fail: (message: string) => Promise<void>;
};

/** What end, fail and cancel wait for: a test sets it to its engine's settled. */
export const after = { turn: async () => {} };

/** An agent whose turns end only when the test says so. */
export function manual(
  id: string,
  over: Partial<Agent> = {},
  turns: Turn[] = [],
) {
  const live = new Map<string, () => Promise<void>>();
  const agent: Agent = {
    ...createFakeAgent({ id, label: id }),
    canSteer: false,
    prompt: (request, emit) =>
      new Promise((resolve) => {
        const finish = async (...events: AgentEvent[]) => {
          if (!live.delete(request.threadId)) return;
          events.forEach(emit);
          resolve();
          await Bun.sleep(0);
          await after.turn();
        };
        live.set(request.threadId, () =>
          finish({ type: "done", reason: "cancelled" }),
        );
        turns.push({
          ...request,
          emit,
          end: (reply = "ok") =>
            finish(
              { type: "text", delta: reply },
              { type: "done", reason: "end" },
            ),
          fail: (message) => finish({ type: "error", message, kind: "other" }),
        });
      }),
    cancel: (threadId) => void live.get(threadId)?.(),
    dispose() {},
    ...over,
  };
  return { agent, turns };
}
