// Rows, buttons and focus for the screens made of steps. The chosen row is highlighted: no marker in front of it.
import { useKeyboard } from "@opentui/react";
import { useRef, useState, type ReactNode } from "react";
import { useTheme } from "../hooks/useTheme";
import { textStyle } from "../theme";
import { Clickable } from "./Clickable";
import { useAppHeight } from "./DevBanner";

/** Tab, Shift+Tab and (without a list) ↑↓ go through the fields that are shown. */
export function useFields(
  fields: string[],
  options: { active: boolean; first?: string; arrows?: boolean },
): [string, (field: string) => void] {
  const [chosen, setChosen] = useState(options.first ?? fields[0]!);
  const at = fields.includes(chosen) ? chosen : (fields[0] ?? "");
  useKeyboard((key) => {
    if (!options.active || !fields.length) return;
    const step =
      key.name === "tab"
        ? key.shift
          ? -1
          : 1
        : options.arrows && key.name === "down"
          ? 1
          : options.arrows && key.name === "up"
            ? -1
            : 0;
    if (!step) return;
    key.preventDefault();
    // From the newest value: two keys can come before one render.
    setChosen((c) => {
      const from = Math.max(0, fields.indexOf(c));
      return fields[(from + step + fields.length) % fields.length]!;
    });
  });
  return [at, setChosen];
}

export type PickRow = {
  id: string;
  label: string;
  note?: string;
  group?: string; // a heading over the rows next to each other that share it
  off?: string; // why it cannot be used: shown, and the row is dim
};

/** A list with one highlighted row. The first click highlights, a click on the highlighted one picks, as Enter does. */
export function PickList(props: {
  rows: PickRow[];
  at: string | undefined;
  onMove: (id: string) => void;
  onPick: (row: PickRow) => void;
  focused: boolean;
  room: number; // lines it may take
  empty?: string;
}) {
  const theme = useTheme();
  const { rows, focused, room } = props;
  const found = rows.findIndex((r) => r.id === props.at);
  const at = Math.max(0, found);
  useKeyboard((key) => {
    if (!focused || !rows.length) return;
    if (key.name === "return")
      return (key.preventDefault(), props.onPick(rows[at]!));
    const step =
      { down: 1, up: -1, pagedown: room - 1, pageup: 1 - room }[
        key.name as string
      ] ?? 0;
    if (!step) return;
    key.preventDefault();
    const to = found < 0 && step > 0 ? 0 : at + step;
    props.onMove(rows[Math.min(rows.length - 1, Math.max(0, to))]!.id);
  });
  const lines = rows.flatMap((r, i): (string | number)[] =>
    r.group && r.group !== rows[i - 1]?.group ? [r.group, i] : [i],
  );
  const start = Math.max(
    0,
    Math.min(lines.indexOf(at) - Math.floor(room / 2), lines.length - room),
  );
  if (!rows.length)
    return (
      <text attributes={textStyle.muted}>{props.empty ?? "Nothing here."}</text>
    );
  return (
    <box
      flexDirection="column"
      flexShrink={0}
      onMouseScroll={(e) => {
        const step = { up: -1, down: 1 }[e.scroll?.direction as string] ?? 0;
        if (step)
          props.onMove(
            rows[
              Math.min(rows.length - 1, Math.max(0, found < 0 ? 0 : at + step))
            ]!.id,
          );
      }}
    >
      {lines.slice(start, start + room).map((line) => {
        if (typeof line === "string")
          return (
            <text
              key={`group ${line}`}
              attributes={textStyle.heading}
              flexShrink={0}
              wrapMode="none"
              truncate
            >
              {line}
            </text>
          );
        const row = rows[line]!;
        const on = line === found;
        const lit = on && focused;
        return (
          <Clickable
            key={row.id}
            flexShrink={0}
            backgroundColor={
              lit ? theme.text.accent : on ? theme.bg.overlay : undefined
            }
            onClick={() => (on ? props.onPick(row) : props.onMove(row.id))}
          >
            <text wrapMode="none" truncate fg={lit ? theme.bg.base : undefined}>
              <span
                attributes={
                  row.off && !lit
                    ? textStyle.muted
                    : on
                      ? textStyle.heading
                      : textStyle.body
                }
              >{` ${row.label}`}</span>
              {(row.off || row.note) && (
                <span
                  fg={lit ? theme.bg.base : theme.text.muted}
                >{`  ${row.off ?? row.note}`}</span>
              )}
            </text>
          </Clickable>
        );
      })}
    </box>
  );
}

const HELD_MS = 250; // a key held down repeats faster than this

/** A button or a value to change; Enter and a click do the same. */
export function Button(props: {
  label: string;
  /** Not for an Enter held down since the step before, or pressed twice: what is above it is there to be read. */
  steady?: boolean;
  focused: boolean;
  off?: boolean;
  onPress: () => void;
  onFocus: () => void;
}) {
  const theme = useTheme();
  const { focused, off } = props;
  const last = useRef(Date.now()); // the last Enter, whatever it was for
  useKeyboard((key) => {
    if (key.name !== "return") return;
    const now = Date.now();
    const held = key.repeated || now - last.current < HELD_MS;
    last.current = now;
    if (!focused) return;
    key.preventDefault();
    if (!off && !(props.steady && held)) props.onPress();
  });
  return (
    <Clickable
      flexShrink={0}
      backgroundColor={focused ? theme.text.accent : undefined}
      onClick={() => (focused && !off ? props.onPress() : props.onFocus())}
    >
      <text
        wrapMode="none"
        fg={focused ? theme.bg.base : undefined}
        attributes={off ? textStyle.muted : focused ? textStyle.heading : 0}
      >{`[ ${props.label} ]`}</text>
    </Clickable>
  );
}

/** A label and what belongs to it, on one row. */
export function Row(props: { label: string; children: ReactNode }) {
  const theme = useTheme();
  return (
    <box flexDirection="row" flexShrink={0}>
      <text width={14} flexShrink={0} fg={theme.text.muted}>
        {props.label}
      </text>
      {typeof props.children === "string" ? (
        <text wrapMode="none" truncate flexGrow={1}>
          {props.children}
        </text>
      ) : (
        props.children
      )}
    </box>
  );
}

/** One line of text to edit in a form row. */
export function TextField(props: {
  value: string;
  focused: boolean;
  placeholder?: string;
  onChange: (value: string) => void;
  onEnter: (value: string) => void;
  onFocus: () => void;
}) {
  const theme = useTheme();
  return (
    <box
      flexGrow={1}
      height={1}
      backgroundColor={props.focused ? theme.bg.overlay : theme.bg.surface}
      onMouseDown={props.onFocus}
    >
      <input
        value={props.value}
        placeholder={props.placeholder}
        focused={props.focused}
        onInput={props.onChange}
        // NOTE: OpenTUI's types give an event here too; the value is what comes.
        onSubmit={(value) => props.onEnter(String(value))}
      />
    </box>
  );
}

/** The rows a step's list may use at this terminal size, besides `used` other lines. */
export const useRoom = (used: number) =>
  Math.max(3, useAppHeight() - 2 - 3 - used); // border, error and hints
