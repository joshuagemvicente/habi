import { RAINBOW, type ThemeMode } from "../theme";

/** A part of a text in its own colours. */
export type ColorSpan = {
  start: number;
  end: number;
  colors: { fg: string; bg?: string };
};

/**
 * The letters of "ultrathink" and "ultracode", which Claude Code acts on when they are typed in a prompt, each in its
 * colour. taken: parts that have other colours already, such as a /command.
 */
export const rainbowSpans = (
  text: string,
  mode: ThemeMode,
  taken: { start: number; end: number }[] = [],
): ColorSpan[] =>
  [...text.matchAll(/\b(?:ultrathink|ultracode)\b/gi)]
    .filter((m) => {
      const end = m.index + m[0].length;
      return !taken.some((t) => t.start < end && m.index < t.end);
    })
    .flatMap((m) =>
      [...m[0]].map((_, i) => ({
        start: m.index + i,
        end: m.index + i + 1,
        colors: { fg: RAINBOW[mode][i % RAINBOW[mode].length]! },
      })),
    );
