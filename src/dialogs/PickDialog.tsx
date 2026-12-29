import { useKeyboard } from "@opentui/react";
import { useState } from "react";
import { Backdrop } from "../components/Backdrop";
import { Clickable } from "../components/Clickable";
import { rows } from "../components/Composer";
import { useAppHeight } from "../components/DevBanner";
import { Pane } from "../components/Pane";
import { useGlyphs, useTheme } from "../hooks/useTheme";
import { textStyle } from "../theme";

type Choice = {
  id: string | null;
  name: string;
  group?: string; // a heading over the choices next to each other that share it
  also?: string; // other words the search finds it by, e.g. an agent's program
  shortcut?: boolean; // a copy of a later choice (a recent model): left out while searching
};

/** A list to pick one row from: the group of a thread (m), the model of a thread (Ctrl+L). With dialogWidth: over the current view, as ProviderDialog. */
export function PickDialog(props: {
  title: string;
  verb: string; // the hint's "Enter <verb>"
  choices: Choice[];
  current: string | null;
  onPick: (id: string | null) => void;
  dialogWidth?: number; // the terminal's width: show as a dialog
  description?: string;
  highlightOnly?: boolean;
  empty?: string; // shown when there is no choice
  search?: string; // the placeholder of a search field; without it, j and k move too
}) {
  const theme = useTheme();
  const g = useGlyphs();
  const height = useAppHeight();
  const [query, setQuery] = useState("");
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const choices = words.length
    ? props.choices.filter((c) => {
        const text = `${c.group ?? ""} ${c.name} ${c.also ?? ""}`.toLowerCase();
        return !c.shortcut && words.every((w) => text.includes(w));
      })
    : props.choices;

  // The cursor stays on its choice when others arrive above it (models that load), so Enter never takes another one.
  const keyOf = (c?: Choice) =>
    c && `${c.shortcut ? "shortcut" : "choice"} ${c.id}`;
  const rowOf = (c: { key?: string; at: number }) => {
    const same = choices.findIndex((x) => keyOf(x) === c.key);
    return same >= 0 ? same : Math.max(0, Math.min(c.at, choices.length - 1));
  };
  const [cursor, setCursor] = useState<{ key?: string; at: number }>(() => {
    const now = choices.findIndex((c) => c.id === props.current);
    return { key: keyOf(choices[now]), at: Math.max(0, now) };
  });
  const last = Math.max(0, choices.length - 1);
  const at = rowOf(cursor);
  // From the newest value: a held key sends more than one step per frame.
  const move = (step: number) =>
    setCursor((c) => {
      const next = Math.min(last, Math.max(0, rowOf(c) + step));
      return { key: keyOf(choices[next]), at: next };
    });

  // The screen's rows: the choices with their headings.
  const lines = choices.flatMap((c, i): (string | number)[] =>
    c.group && c.group !== choices[i - 1]?.group ? [c.group, i] : [i],
  );
  const width = props.dialogWidth ? Math.min(64, props.dialogWidth - 4) : 0;
  const room = Math.max(
    3,
    height -
      8 - // border, padding, hint, gap and a free row at each end
      (props.search ? 2 : 0) -
      (props.description && width ? rows(props.description, width - 7) + 1 : 0),
  );
  // The chosen row stays in the middle, so what is around it shows.
  const start = Math.max(
    0,
    Math.min(lines.indexOf(at) - Math.floor(room / 2), lines.length - room),
  );
  const shown = lines.slice(start, start + room);
  // The first row's heading scrolled away: show it in that row's place.
  if (typeof shown[0] === "number" && shown[0] !== at)
    shown[0] = choices[shown[0]]!.group ?? shown[0];

  useKeyboard((key) => {
    const letters = !props.search;
    if (key.name === "down" || (letters && key.name === "j")) return move(1);
    if (key.name === "up" || (letters && key.name === "k")) return move(-1);
    if (key.name === "pagedown") return move(room - 1);
    if (key.name === "pageup") return move(1 - room);
    if (key.name === "return" && choices[at]) props.onPick(choices[at].id);
  });

  const hint = (
    <text attributes={textStyle.muted} flexShrink={0}>
      {props.choices.length
        ? `↑↓ choose · Enter ${props.verb} · Esc back`
        : `${props.empty ?? "Nothing to pick."} Press Esc.`}
    </text>
  );
  // NOTE: own rows, not <select>: select ignores the mouse.
  const list = (
    <box flexDirection="column" flexShrink={0} marginTop={1}>
      {props.description && (
        <text attributes={textStyle.muted} marginBottom={1} flexShrink={0}>
          {props.description}
        </text>
      )}
      {props.search && (
        <box flexDirection="row" flexShrink={0} marginBottom={1}>
          <text fg={theme.text.accent}>{"/ "}</text>
          <input
            flexGrow={1}
            focused
            placeholder={props.search}
            value={query}
            onInput={(v) => (setQuery(v), setCursor({ at: 0 }))}
          />
        </box>
      )}
      <box
        flexDirection="column"
        flexShrink={0}
        onMouseScroll={(e) => {
          if (e.scroll) move(e.scroll.direction === "up" ? -1 : 1);
        }}
      >
        {shown.map((line) => {
          if (typeof line === "string")
            return (
              <text
                key={`heading ${line}`}
                attributes={textStyle.heading}
                flexShrink={0}
                wrapMode="none"
                truncate
              >
                {line}
              </text>
            );
          const c = choices[line]!;
          const on = line === at;
          return (
            <Clickable
              key={line}
              flexShrink={0}
              backgroundColor={
                on
                  ? props.highlightOnly
                    ? theme.text.accent
                    : theme.bg.overlay
                  : undefined
              }
              onClick={() => props.onPick(c.id)}
            >
              <text
                fg={
                  on
                    ? props.highlightOnly
                      ? theme.bg.overlay
                      : theme.text.accent
                    : undefined
                }
                wrapMode="none"
                truncate
              >
                {props.highlightOnly
                  ? ` ${c.name}`
                  : `${on ? g.cursor : " "} ${c.name}`}
                <span attributes={textStyle.muted}>
                  {c.id === props.current ? "  (now)" : ""}
                </span>
              </text>
            </Clickable>
          );
        })}
        {words.length > 0 && !choices.length && (
          <text attributes={textStyle.muted}>Nothing matches.</text>
        )}
      </box>
    </box>
  );
  if (props.dialogWidth)
    return (
      <Backdrop zIndex={20}>
        <box
          width={width}
          border
          borderStyle="rounded"
          borderColor={theme.border.focused}
          backgroundColor={theme.bg.overlay}
          flexDirection="column"
          paddingLeft={2}
          paddingRight={2}
          paddingTop={1}
          paddingBottom={1}
          title={` ${props.title} `}
        >
          {hint}
          {list}
        </box>
      </Backdrop>
    );
  return (
    <Pane title={props.title} flexGrow={1} focused>
      {hint}
      {list}
    </Pane>
  );
}
