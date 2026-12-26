import {
  isPastedText,
  type AgentImage,
  type Attachment,
} from "../agents/types";

// An image sits in a prompt's text as "[Image #1]". AgentImage.at says where its block starts, so the same words typed
// by hand stay plain text.

export const blockText = (n: number) => `[Image #${n}]`;
export type ImageBlock = {
  start: number;
  end: number;
  n: number;
  image: AgentImage;
};

/** The image blocks of a prompt, in the order of the text. */
export function imageBlocks(
  text: string,
  images: readonly Attachment[] = [],
): ImageBlock[] {
  const out: ImageBlock[] = [];
  const placed = images
    .flatMap((a) => (isPastedText(a) || a.at === undefined ? [] : [a]))
    .sort((a, b) => a.at! - b.at!);
  for (const image of placed) {
    const start = image.at!;
    const found = /^\[Image #(\d+)\]/.exec(text.slice(start, start + 24));
    if (found && start >= (out.at(-1)?.end ?? 0))
      out.push({
        start,
        end: start + found[0].length,
        n: Number(found[1]),
        image,
      });
  }
  return out;
}

/** A prompt whose images all have a block: one without (a prompt from an older habi) gets it at the end. */
export function withBlocks<T extends { text: string; images?: Attachment[] }>(
  prompt: T,
): T {
  const images = prompt.images ?? [];
  const blocks = imageBlocks(prompt.text, images);
  const known = new Set<Attachment>(blocks.map((b) => b.image));
  let { text } = prompt;
  let n = Math.max(0, ...blocks.map((b) => b.n));
  const placed = images.map((a) => {
    if (isPastedText(a) || known.has(a)) return a;
    if (text && !/\s$/.test(text)) text += " ";
    const at = text.length;
    text += blockText(++n);
    return { ...a, at };
  });
  return n === 0 ? prompt : { ...prompt, text, images: placed };
}

/** The user's own words, without the blocks. */
export function withoutBlocks(text: string, images?: readonly Attachment[]) {
  const blocks = imageBlocks(text, images);
  if (!blocks.length) return text;
  return blocks
    .reduceRight((t, b) => t.slice(0, b.start) + t.slice(b.end), text)
    .replace(/ {2,}/g, " ")
    .trim();
}

/** Where a string index is in a text renderable's cells, with one cell per new line (its lineInfo counts so). */
export const cellOffset = (text: string, index: number) =>
  Bun.stringWidth(text.slice(0, index)) +
  text.slice(0, index).split("\n").length -
  1;
