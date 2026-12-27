// How a thread's messages become transcript blocks (docs/DESIGN-transcript.md). No React.
import { FILE_HEADERS_ONLY, formatPatch, parsePatch } from "diff";
import { isPastedText, type AgentImage, type ToolCall } from "../agents/types";
import type { Message, Thread } from "./types";

/** One block of the transcript. index: the first message's place in the thread, a stable key for folding. */
export type Block =
  | { kind: "message"; index: number; message: Message; nested?: ToolCall[] } // nested: a subagent's calls, under its Task call
  | { kind: "run"; index: number; calls: ToolCall[] }; // 2 or more tool calls in a row, no edits, shown as one summary

/**
 * Groups consecutive tool messages into runs; everything else is one block per message. An edit is never in a run,
 * so what changed always shows. A call whose parentId
 * names a call of the thread (Claude's own subagent, PLAN-inline-subagents phase 3) is no block: it nests under
 * that call, which keeps a block of its own, so parallel subagents each keep their row.
 * earlier: how many messages of the thread come before these (a terminal that has only the thread's end).
 */
export function transcriptBlocks(messages: Message[], earlier = 0): Block[] {
  const blocks: Block[] = [];
  const calls = toolCalls(messages);
  const ids = new Set(calls.map((c) => c.id));
  const nested = new Map<string, ToolCall[]>();
  for (const c of calls)
    if (c.parentId && ids.has(c.parentId))
      nested.set(c.parentId, [...(nested.get(c.parentId) ?? []), c]);
  const hasNested = (block: Block | undefined) =>
    block?.kind === "message" && Boolean(block.nested);
  messages.forEach((message, at) => {
    const index = earlier + at;
    const last = blocks.at(-1);
    if (message.role !== "tool")
      return blocks.push({ kind: "message", index, message });
    if (message.call.parentId && ids.has(message.call.parentId)) return; // under its subagent's call
    const own = nested.get(message.call.id);
    if (own)
      return blocks.push({ kind: "message", index, message, nested: own });
    if (message.call.kind === "edit")
      return blocks.push({ kind: "message", index, message });
    if (last?.kind === "run") return last.calls.push(message.call);
    if (
      last?.kind === "message" &&
      last.message.role === "tool" &&
      last.message.call.kind !== "edit" &&
      !hasNested(last)
    ) {
      blocks[blocks.length - 1] = {
        kind: "run",
        index: last.index,
        calls: [last.message.call, message.call],
      };
      return;
    }
    blocks.push({ kind: "message", index, message });
  });
  return blocks;
}

/** The images a block shows: an image message's, or those in its tool calls' results (nested calls too). */
export const blockImages = (block: Block): AgentImage[] =>
  block.kind === "run"
    ? block.calls.flatMap((c) => c.images ?? [])
    : block.message.role === "image"
      ? [block.message.image]
      : block.message.role === "tool"
        ? [...(block.nested ?? []), block.message.call].flatMap(
            (c) => c.images ?? [],
          )
        : block.message.role === "user"
          ? (block.message.images ?? []).filter(
              (a): a is AgentImage => !isPastedText(a),
            )
          : [];

/** Blocks that fold: thinking, runs, and a tool call with output, a diff or a long command. */
export function isFoldable(block: Block): boolean {
  if (block.kind === "run") return true;
  const m = block.message;
  return (
    m.role === "thought" ||
    (m.role === "tool" &&
      (Boolean(m.call.output || m.call.diff || block.nested) ||
        (m.call.kind === "execute" && /\n|.{60}/.test(m.call.title))))
  );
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
export function tail(
  text: string,
  n: number,
): { lines: string[]; hidden: number } {
  const all = text.replace(/\n$/, "").split("\n");
  return { lines: all.slice(-n), hidden: Math.max(0, all.length - n) };
}

/** Shortens text to max columns by cutting its middle: src/…/page.tsx. */
export function shortenMiddle(text: string, max: number, dots = "…"): string {
  if (text.length <= max) return text;
  if (max < 4 + dots.length) return text.slice(0, max);
  const keep = max - dots.length;
  // The end (the file name) gets the extra column.
  return `${text.slice(0, Math.floor(keep / 2))}${dots}${text.slice(text.length - Math.ceil(keep / 2))}`;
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

/** One diff per file, as OpenTUI's `diff` draws only a patch's first file. rows, splitRows: its height in each view. */
export function fileDiffs(
  diff: string,
): { path: string; diff: string; rows: number; splitRows: number }[] {
  return patchesOf(diff).map((p) => ({
    path: (p.newFileName && p.newFileName !== "/dev/null"
      ? p.newFileName
      : (p.oldFileName ?? "")
    ).replace(/^[ab]\//, ""), // a deleted file: its old name
    diff: formatPatch(p, FILE_HEADERS_ONLY).replace(/\n$/, ""),
    rows: p.hunks.reduce((n, h) => n + 1 + h.lines.length, 0),
    // Split puts a change's removed and added lines side by side: a run of them takes the longer side's rows.
    splitRows: p.hunks.reduce((n, h) => {
      let rows = 1;
      let [del, add] = [0, 0];
      for (const line of [...h.lines, " "]) {
        if (line[0] === "-") del++;
        else if (line[0] === "+") add++;
        else if (line[0] === " ")
          ((rows += Math.max(del, add) + 1), ([del, add] = [0, 0]));
      }
      return n + rows - 1; // the " " sentinel is no row
    }, 0),
  }));
}

/** The tool calls of a thread, in order. */
export const toolCalls = (messages: Message[]) =>
  messages.flatMap((m) => (m.role === "tool" ? [m.call] : []));

/** F3's edit: the one at the block cursor, else the one the approval bar shows (also a child's), else the thread's latest. */
export function diffTarget(
  thread: Thread,
  children: Thread[],
  cursor: string | undefined,
): { threadId: string; toolCallId: string } | undefined {
  if (cursor) return { threadId: thread.id, toolCallId: cursor };
  for (const t of [thread, ...children]) {
    const asked =
      t.approval && diffCallId(toolCalls(t.messages), t.approval.toolCallId);
    if (asked) return { threadId: t.id, toolCallId: asked };
  }
  const latest = diffCallId(toolCalls(thread.messages));
  return latest ? { threadId: thread.id, toolCallId: latest } : undefined;
}

/** For F3: the id of the call named, if it has a diff; with no name, the latest call with a diff. */
export function diffCallId(calls: ToolCall[], id?: string): string | undefined {
  const withDiff = calls.filter((c) => c.diff);
  return (
    id === undefined ? withDiff.at(-1) : withDiff.find((c) => c.id === id)
  )?.id;
}

export function diffStat(diff: string): string {
  // Parsed, so a removed "-- x" line (shown as "--- x") still counts, and headers never do.
  const lines = patchesOf(diff).flatMap((p) => p.hunks.flatMap((h) => h.lines));
  const add = lines.filter((l) => l[0] === "+").length;
  const del = lines.filter((l) => l[0] === "-").length;
  return `+${add} −${del}`;
}

/** The first change of a diff's first file with its line numbers, at most max rows; hidden counts every other row. */
export function diffPreview(diff: string, max: number) {
  const rows: { n: number; sign: " " | "+" | "-"; text: string }[] = [];
  let oldLine = 0;
  let newLine = 0;
  const [file, ...others] = patchesOf(diff);
  for (const hunk of file?.hunks ?? []) {
    [oldLine, newLine] = [hunk.oldStart, hunk.newStart];
    for (const line of hunk.lines) {
      if (line[0] === "+")
        rows.push({ n: newLine++, sign: "+", text: line.slice(1) });
      else if (line[0] === "-")
        rows.push({ n: oldLine++, sign: "-", text: line.slice(1) });
      else if (line[0] === " ")
        rows.push({
          n: (oldLine++, newLine++),
          sign: " ",
          text: line.slice(1),
        });
      // "\ No newline at end of file" is no row
    }
  }
  const first = Math.max(
    0,
    rows.findIndex((r) => r.sign !== " "),
  );
  const start = max > 1 ? Math.max(0, first - 1) : first;
  const shown = rows.slice(start, start + max);
  const otherRows = others.reduce(
    (n, p) =>
      n +
      p.hunks.reduce(
        (m, h) => m + h.lines.filter((l) => l[0] !== "\\").length,
        0,
      ),
    0,
  );
  return { rows: shown, hidden: rows.length - shown.length + otherRows };
}
