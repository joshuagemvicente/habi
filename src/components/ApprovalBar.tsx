import type { BoxRenderable, ScrollBoxRenderable } from "@opentui/core";
import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import { useRef, useState } from "react";
import type { ApprovalRequest, FormAnswer, FormField } from "../agents/types";
import { useGlyphs, useTheme } from "../hooks/useTheme";
import { useKeymap } from "../hooks/useKeymap";
import { textStyle } from "../theme";
import { Clickable } from "./Clickable";
import { rows } from "./Composer";
import { Pane } from "./Pane";

/** Shown in place of the composer while the thread waits for an approval (spec section 3). */
export function ApprovalBar(props: {
  request: ApprovalRequest;
  summary: string; // e.g. "+12 −3", from the tool call
  from?: string; // a child's request in its parent: 'Codex · "Run the tests"'
  more?: number; // approvals waiting after this one
  width: number; // of the main column
  focused: boolean;
  onFocus: () => void;
  onRespond: (optionId: string, answer?: FormAnswer) => void;
}) {
  if (props.request.form)
    return <QuestionForm {...props} form={props.request.form} />;
  return <Approval {...props} />;
}

function Approval(props: Parameters<typeof ApprovalBar>[0]) {
  const theme = useTheme();
  const g = useGlyphs();
  const keymap = useKeymap();
  const { request, focused, onRespond } = props;
  const [cursor, setCursor] = useState(0);
  const scroll = useRef<ScrollBoxRenderable>(null);
  const hint = props.summary ? "Ctrl+D diff · Esc reject" : "Esc reject";
  const title =
    request.title.trimEnd() + (props.summary && `  ${props.summary}`);
  // The whole command can be read before it is allowed; a long one scrolls, so the options always have their rows.
  const textWidth = Math.max(1, props.width - hint.length - 7); // 7: paddings, border, gap
  // An estimate for the first frame, then the text's real height: wide characters and tabs wrap in their own ways.
  const [lines, setLines] = useState(() => rows(title, textWidth - 1));
  const room = Math.max(1, Math.floor(useTerminalDimensions().height / 3));
  const shown = Math.min(lines, room);
  const hidden = lines > shown;
  useKeyboard((key) => {
    if (!focused) return;
    if (hidden && (key.name === "pageup" || key.name === "pagedown"))
      return scroll.current?.scrollBy(key.name === "pageup" ? -shown : shown);
    const step = keymap.matches(key, "approval-down")
      ? 1
      : keymap.matches(key, "approval-up")
        ? -1
        : 0;
    if (step)
      return setCursor((c) =>
        Math.min(request.options.length - 1, Math.max(0, c + step)),
      );
    if (keymap.matches(key, "approval-accept"))
      return onRespond(request.options[cursor]!.id);
    const reject = request.options.find((o) => o.kind === "reject");
    if (keymap.matches(key, "approval-reject") && reject) onRespond(reject.id);
  });
  return (
    <box paddingLeft={1} paddingRight={1} flexShrink={0}>
      <Pane
        title={`${g.waiting} Approval needed${props.from ? ` ${g.sep} ${props.from}` : ""}${props.more ? ` ${g.sep} ${props.more} more waiting` : ""}`}
        borderColor={theme.status.warning}
        height={request.options.length + shown + (hidden ? 1 : 0) + 2}
        focused={props.focused}
        onFocus={props.onFocus}
      >
        <box flexDirection="row" justifyContent="space-between" flexShrink={0}>
          <scrollbox ref={scroll} width={textWidth} height={shown}>
            {/* 1: the scrollbar, there or not, so the height does not depend on it. NOTE: a box, as <text> gives no size event. */}
            <box
              width={Math.max(1, textWidth - 1)}
              flexShrink={0}
              onSizeChange={function (this: BoxRenderable) {
                setLines(this.height);
              }}
            >
              <text fg={theme.status.warning} wrapMode="char">
                {title}
              </text>
            </box>
          </scrollbox>
          <text flexShrink={0} attributes={textStyle.muted}>
            {hint}
          </text>
        </box>
        {hidden && (
          <text flexShrink={0} attributes={textStyle.muted}>
            {`${lines} lines · PgUp/PgDn or scroll to read all`}
          </text>
        )}
        {/* NOTE: own rows, not <select>: select ignores the mouse. A click chooses at once. */}
        {request.options.map((o, i) => {
          const on = i === cursor;
          return (
            <Clickable
              key={o.id}
              flexShrink={0}
              backgroundColor={on && focused ? theme.bg.overlay : undefined}
              onClick={() => onRespond(o.id)}
            >
              <text fg={on ? theme.text.accent : undefined}>
                {on ? `${g.cursor} ` : "  "}
                {o.label}
              </text>
            </Clickable>
          );
        })}
      </Pane>
    </box>
  );
}

// SPEC-phase2 step 14: an agent's questionnaire (Claude's AskUserQuestion). Rows: each question's header, then its
// options or a text input; a Send row last. Enter picks (a single pick then goes to the next question) or toggles.
type Item = { field: FormField; option?: number } | { send: true };

function QuestionForm(
  props: Parameters<typeof ApprovalBar>[0] & { form: FormField[] },
) {
  const theme = useTheme();
  const g = useGlyphs();
  const { form, focused, onRespond } = props;
  const items: Item[] = [
    ...form.flatMap((field): Item[] =>
      field.kind === "text"
        ? [{ field }]
        : field.options.map((_, option) => ({ field, option })),
    ),
    { send: true },
  ];
  const [cursor, setCursor] = useState(0);
  const [answer, setAnswer] = useState<FormAnswer>({});
  const at = items[cursor]!;
  const send = () => {
    const filled = Object.entries(answer).filter(([, v]) =>
      Array.isArray(v) ? v.length : String(v).trim(),
    );
    onRespond(
      "accept",
      Object.fromEntries(
        filled.map(([k, v]) => [k, Array.isArray(v) ? v : v.trim()]),
      ),
    );
  };
  const nextField = () => {
    const next = items.findIndex(
      (it, i) =>
        i > cursor &&
        ("send" in it || it.field !== (at as { field: FormField }).field),
    );
    setCursor(next);
  };
  useKeyboard((key) => {
    if (!focused) return;
    if (key.name === "escape") return onRespond("decline");
    if (key.name === "down" || key.name === "up")
      return setCursor((c) =>
        Math.min(
          items.length - 1,
          Math.max(0, c + (key.name === "down" ? 1 : -1)),
        ),
      );
    if (key.name !== "return") return;
    if ("send" in at) return send();
    const { field, option } = at;
    if (option === undefined) return nextField(); // a text row: Enter goes on
    const value = field.options[option]!.value;
    if (field.kind === "single")
      return (setAnswer((a) => ({ ...a, [field.key]: value })), nextField());
    setAnswer((a) => {
      const old = (a[field.key] as string[] | undefined) ?? [];
      return {
        ...a,
        [field.key]: old.includes(value)
          ? old.filter((v) => v !== value)
          : [...old, value],
      };
    });
  });
  const rows = form.length + items.length;
  return (
    <box paddingLeft={1} paddingRight={1} flexShrink={0}>
      <Pane
        title={`${g.waiting} Question${props.from ? ` ${g.sep} ${props.from}` : ""}${props.more ? ` ${g.sep} ${props.more} more waiting` : ""}`}
        borderColor={theme.status.warning}
        height={rows + 3}
        focused={focused}
        onFocus={props.onFocus}
      >
        <box flexDirection="row" flexShrink={0}>
          <text flexGrow={1} fg={theme.status.warning}>
            {props.request.title}
          </text>
          <text flexShrink={0} attributes={textStyle.muted}>
            Enter pick · Esc skip
          </text>
        </box>
        {form.map((field) => (
          <box key={field.key} flexShrink={0}>
            <text attributes={textStyle.muted}>
              {[field.title, field.description].filter(Boolean).join(" · ")}
            </text>
            {field.kind === "text" ? (
              <box
                flexDirection="row"
                backgroundColor={
                  at !== undefined &&
                  "field" in at &&
                  at.field === field &&
                  focused
                    ? theme.bg.overlay
                    : undefined
                }
              >
                <text>
                  {"field" in at && at.field === field ? `${g.cursor} ` : "  "}
                </text>
                <input
                  flexGrow={1}
                  focused={focused && "field" in at && at.field === field}
                  value={(answer[field.key] as string) ?? ""}
                  onInput={(v) => setAnswer((a) => ({ ...a, [field.key]: v }))}
                />
              </box>
            ) : (
              field.options.map((o, i) => {
                const index = items.findIndex(
                  (it) =>
                    "field" in it && it.field === field && it.option === i,
                );
                const on = index === cursor;
                const value = answer[field.key];
                const picked = Array.isArray(value)
                  ? value.includes(o.value)
                  : value === o.value;
                const mark =
                  field.kind === "multi"
                    ? picked
                      ? "[x]"
                      : "[ ]"
                    : picked
                      ? "(•)"
                      : "( )";
                return (
                  <Clickable
                    key={o.value}
                    flexShrink={0}
                    backgroundColor={
                      on && focused ? theme.bg.overlay : undefined
                    }
                    onClick={() => setCursor(index)}
                  >
                    <text fg={on ? theme.text.accent : undefined}>
                      {on ? `${g.cursor} ` : "  "}
                      {mark} {o.label}
                      {o.description ? `  ${o.description}` : ""}
                    </text>
                  </Clickable>
                );
              })
            )}
          </box>
        ))}
        <Clickable
          flexShrink={0}
          backgroundColor={
            "send" in at && focused ? theme.bg.overlay : undefined
          }
          onClick={send}
        >
          <text fg={"send" in at ? theme.text.accent : undefined}>
            {"send" in at ? `${g.cursor} ` : "  "}Send
          </text>
        </Clickable>
      </Pane>
    </box>
  );
}
