// How a thread's messages become transcript blocks (docs/DESIGN-transcript.md). No React.
import { FILE_HEADERS_ONLY, formatPatch, parsePatch } from "diff";
import type { ToolCall } from "../agents/types";
import type { Message } from "./types";

/** One block of the transcript. index: the first message's index, a stable key for folding. */
export type Block =
  | { kind: "message"; index: number; message: Message }
  | { kind: "run"; index: number; calls: ToolCall[] }; // 2 or more tool calls in a row, shown as one live row

/** Groups consecutive tool messages into runs; everything else is one block per message. */
export function transcriptBlocks(messages: Message[]): Block[] {
  const blocks: Block[] = [];
  messages.forEach((message, index) => {
    const last = blocks.at(-1);
    if (message.role !== "tool") return blocks.push({ kind: "message", index, message });
    if (last?.kind === "run") return last.calls.push(message.call);
    if (last?.kind === "message" && last.message.role === "tool") {
      blocks[blocks.length - 1] = { kind: "run", index: last.index, calls: [last.message.call, message.call] };
      return;
    }
    blocks.push({ kind: "message", index, message });
  });
  return blocks;
}

/** Blocks that fold: thinking, runs, and a tool call with output or a diff. */
export function isFoldable(block: Block): boolean {
  if (block.kind === "run") return true;
  const m = block.message;
  return m.role === "thought" || (m.role === "tool" && Boolean(m.call.output || m.call.diff));
}

/** Every foldable block starts folded: thinking as one line, runs as the newest call, output as its tail. */
export const foldedByDefault = isFoldable;

/** Duration as m:ss, or h:mm:ss from an hour. */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const mmss = `${Math.floor((s % 3600) / 60)}:${String(s % 60).padStart(2, "0")}`;
  return s >= 3600 ? `${Math.floor(s / 3600)}:${mmss.padStart(5, "0")}` : mmss;
}

/** Local time of day as HH:MM. */
export function timeOfDay(at: number): string {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** The last n lines of a text and how many came before them. */
export function tail(text: string, n: number): { lines: string[]; hidden: number } {
  const all = text.replace(/\n$/, "").split("\n");
  return { lines: all.slice(-n), hidden: Math.max(0, all.length - n) };
}

/** Shortens text to max columns by cutting its middle: src/…/page.tsx. */
export function shortenMiddle(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max < 5) return text.slice(0, max);
  const keep = max - 1;
  // The end (the file name) gets the extra column.
  return `${text.slice(0, Math.floor(keep / 2))}…${text.slice(text.length - Math.ceil(keep / 2))}`;
}

/** "+12 −3" from a unified diff. */
/** The patches of a diff; a diff that does not parse (an old or broken one from the database) has none. */
export function patchesOf(diff: string) {
  try {
    return parsePatch(diff);
  } catch {
    return [];
  }
}

/** One diff per file, as OpenTUI's `diff` draws only a patch's first file. rows: its height in the unified view. */
export function fileDiffs(diff: string): { path: string; diff: string; rows: number }[] {
  return patchesOf(diff).map((p) => ({
    path: (p.newFileName ?? p.oldFileName ?? "").replace(/^b\//, ""),
    diff: formatPatch(p, FILE_HEADERS_ONLY).replace(/\n$/, ""),
    rows: p.hunks.reduce((n, h) => n + 1 + h.lines.length, 0),
  }));
}

export function diffStat(diff: string): string {
  // Parsed, so a removed "-- x" line (shown as "--- x") still counts, and headers never do.
  const lines = patchesOf(diff).flatMap((p) => p.hunks.flatMap((h) => h.lines));
  const add = lines.filter((l) => l[0] === "+").length;
  const del = lines.filter((l) => l[0] === "-").length;
  return `+${add} −${del}`;
}

/** The first change of a unified diff with its new-file line numbers, at most max rows. */
export function diffPreview(diff: string, max: number) {
  const rows: { n: number; sign: " " | "+" | "-"; text: string }[] = [];
  let oldLine = 0;
  let newLine = 0;
  for (const hunk of patchesOf(diff).flatMap((p) => p.hunks)) {
    [oldLine, newLine] = [hunk.oldStart, hunk.newStart];
    for (const line of hunk.lines) {
      if (line[0] === "+") rows.push({ n: newLine++, sign: "+", text: line.slice(1) });
      else if (line[0] === "-") rows.push({ n: oldLine++, sign: "-", text: line.slice(1) });
      else if (line[0] === " ") rows.push({ n: (oldLine++, newLine++), sign: " ", text: line.slice(1) });
      // "\ No newline at end of file" is no row
    }
  }
  const first = Math.max(0, rows.findIndex((r) => r.sign !== " "));
  const start = max > 1 ? Math.max(0, first - 1) : first;
  const shown = rows.slice(start, start + max);
  return { rows: shown, hidden: rows.length - shown.length };
}
