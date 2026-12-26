// What /catchup says about a thread, from its saved messages only (docs/specs/4-catch-up.md). No React, no git.
import type { PlanEntry } from "../agents/types";
import { activitySummary } from "./activity";
import { queueText } from "./tasks";
import { toolCalls } from "./transcript";
import type { Message, Thread } from "./types";

export type CatchUpSummary = {
  stage: string;
  goal?: string; // the first prompt
  lastAsk?: string; // the latest one, when it is another
  did?: string;
  lastReply?: string;
  plan?: PlanEntry[];
  lastMessageAt?: number;
};

/** The prompt that started the latest turn, that turn's footer if it has one, and the turn's messages. */
function latestTurn(messages: Message[]) {
  const asked = messages.findLastIndex((m) => m.role === "user" && !m.steer);
  const end = messages.findLastIndex((m) => m.role === "turn-end");
  const footer = messages[end];
  const ended = end > asked && footer?.role === "turn-end" ? footer : undefined;
  // A turn can have no prompt of its own: then it began after the footer before it.
  const before = messages.findLastIndex(
    (m, i) => m.role === "turn-end" && (!ended || i < end),
  );
  return {
    ended,
    asked: asked >= 0,
    messages: messages.slice(Math.max(asked, before) + 1),
  };
}

function stageOf(thread: Thread, queued: number): string {
  const { status, approval, task } = thread;
  if (status === "waiting")
    return `Waiting for approval${approval ? ` · ${approval.title}` : ""}`;
  if (status === "running") return "Working";
  if (thread.waitingCheckout && queued) return "Queued · waiting for checkout";
  if (task?.status === "queued")
    return `Queued${task.waitingFor ? ` · ${queueText[task.waitingFor]}` : ""}`;
  const turn = latestTurn(thread.messages);
  if (status === "error" || turn.ended?.reason === "error") {
    const error = turn.messages.findLast((m) => m.role === "error");
    return `Error${error ? ` · ${error.text}` : ""}`;
  }
  if (turn.ended?.reason === "cancelled") return "Cancelled";
  if (turn.ended) {
    const plan = turn.messages.findLast((m) => m.role === "plan")?.entries;
    return plan?.length && plan.every((e) => e.status === "pending")
      ? "Plan proposed"
      : "Finished last turn";
  }
  return turn.asked
    ? "Idle · no turn outcome recorded"
    : "Idle · no prompt sent";
}

export function catchUp(
  thread: Thread,
  root: string,
  queued: number, // prompts that wait
): CatchUpSummary {
  const { messages } = thread;
  const asks = messages.filter((m) => m.role === "user");
  const textOf = (m: (typeof asks)[number] | undefined) =>
    m &&
    (m.text.trim() || "Attachment-only prompt") +
      (m.steer === "unread" ? " (unread steer)" : "");
  // Edits are not in it: the files are listed on their own.
  const calls = toolCalls(messages).filter(
    (c) => c.status === "done" && c.kind !== "edit",
  );
  const times = messages.flatMap((m) => ("at" in m && m.at ? [m.at] : []));
  return {
    stage: [
      stageOf(thread, queued),
      thread.plan && "plan mode",
      queued > 0 && `${queued} queued prompt${queued === 1 ? "" : "s"}`,
    ]
      .filter(Boolean)
      .join(" · "),
    goal: textOf(asks[0]),
    lastAsk: asks.length > 1 ? textOf(asks.at(-1)) : undefined,
    did: calls.length ? activitySummary(calls, root, false) : undefined,
    lastReply: messages
      .flatMap((m) => (m.role === "agent" ? [m.text.trim()] : []))
      .findLast(Boolean),
    plan: messages
      .flatMap((m) => (m.role === "plan" ? [m.entries] : []))
      .findLast((entries) => entries.length > 0),
    lastMessageAt: times.length
      ? times.reduce((a, b) => Math.max(a, b))
      : undefined,
  };
}
