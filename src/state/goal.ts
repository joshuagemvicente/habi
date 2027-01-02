// A goal that the user set with the agent's own /goal command. Habi reads it from the prompts: the agents do not tell it.
import type { Message } from "./types";

const CLEAR = ["clear", "stop", "off", "reset", "none", "cancel"]; // Claude Code's words; Codex has "clear"
const CONTROL = ["", "pause", "resume"]; // these ask about the goal or hold it, and set none

/** What a prompt does with the goal: its text, null = clears it, undefined = nothing. */
export function goalIn(prompt: string): string | null | undefined {
  const match = /^\/goal(?:\s+([\s\S]*))?$/.exec(prompt.trim());
  if (!match) return undefined;
  const text = (match[1] ?? "").trim();
  const word = text.toLowerCase();
  if (CLEAR.includes(word)) return null;
  return CONTROL.includes(word) ? undefined : text;
}

/**
 * The goal that is not finished yet. The agent keeps the turn going until it is, so a turn that ends by itself ends the
 * goal too. One that was stopped or failed leaves it: the next prompt goes on with it.
 */
export function openGoal(
  messages: Message[],
): { text: string; at: number } | undefined {
  let goal: { text: string; at: number } | undefined;
  let control = false; // the last prompt only asked about the goal
  for (const m of messages) {
    if (m.role === "user") {
      const set = goalIn(m.text);
      control = set === undefined && m.text.trim().startsWith("/goal");
      if (set === null) goal = undefined;
      else if (set) goal = { text: set, at: m.at };
    } else if (m.role === "turn-end" && m.reason === "end" && !control)
      goal = undefined;
  }
  return goal;
}
