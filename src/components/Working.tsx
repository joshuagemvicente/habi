import { useEffect, useState } from "react";
import { useGlyphs, useTheme } from "../hooks/useTheme";
import { clock } from "../state/transcript";

// A live "working" row: a turning glyph, a shimmer over the label, and the time (SPEC-phase2 step 30a, 30d).
// It ticks on its own, so only this row redraws 10 times a second, not the transcript.

const FRAMES = ["·", "✢", "✳", "✶", "✻", "✽", "✻", "✶", "✳", "✢"];
const PAUSE = 6; // frames with no bright character between two sweeps

export const spinnerFrame = (frame: number) => FRAMES[frame % FRAMES.length]!;
/** The index of the bright character of the shimmer over n characters; n or more: none, between sweeps. */
export const shimmerAt = (frame: number, n: number) => frame % (n + PAUSE);

/** Only the turning glyph, for a <text>; it redraws alone. With Reduce motion it stands still. */
export function Spinner(props: { reduceMotion: boolean }) {
  const g = useGlyphs();
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    if (props.reduceMotion) return;
    const timer = setInterval(() => setFrame((f) => f + 1), 100);
    return () => clearInterval(timer);
  }, [props.reduceMotion]);
  return props.reduceMotion ? g.running : g.spinner[frame % g.spinner.length]!;
}

export function Working(props: {
  label: string;
  since: number;
  sep?: string;
  indent?: string;
  reduceMotion: boolean;
}) {
  const theme = useTheme();
  const g = useGlyphs();
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    const timer = setInterval(
      () => setFrame((f) => f + 1),
      props.reduceMotion ? 1000 : 100,
    ); // 1 s: only the clock moves
    return () => clearInterval(timer);
  }, [props.reduceMotion]);
  const bright = props.reduceMotion ? -1 : shimmerAt(frame, props.label.length);
  const spin = g.borderChars
    ? g.spinner[frame % g.spinner.length]!
    : spinnerFrame(frame);
  return (
    <text>
      {props.indent}
      <span fg={theme.text.accent}>
        {props.reduceMotion ? g.running : spin}
      </span>{" "}
      {[...props.label].map((c, i) => (
        <span key={i} fg={i === bright ? theme.text.primary : theme.text.muted}>
          {c}
        </span>
      ))}
      <span
        fg={theme.text.muted}
      >{`${props.sep ?? " "}${clock(Date.now() - props.since)}`}</span>
    </text>
  );
}
