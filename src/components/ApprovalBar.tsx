import type {
  BoxRenderable,
  InputRenderable,
  ScrollBoxRenderable,
} from "@opentui/core";
import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import { useEffect, useRef, useState } from "react";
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
// options or a text input; a Send row last. Enter or a click picks (a single pick then goes to the next question) or toggles.
// The questions scroll in at most half the screen; the Send row stays below them.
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
  const scroll = useRef<ScrollBoxRenderable>(null);
  const [lines, setLines] = useState(form.length + items.length); // for the first frame, then the real height: rows wrap
  const room = Math.max(3, Math.floor(useTerminalDimensions().height / 2) - 3); // 3: border, Send row
  const shown = Math.min(lines, room);
  const hidden = lines > shown;
  const input = useRef<InputRenderable>(null); // the text row that has the cursor
  const showRow = () => {
    if (!("field" in at)) return;
    scroll.current?.scrollChildIntoView(`head-${at.field.key}`);
    scroll.current?.scrollChildIntoView(`item-${cursor}`);
  };
  const moved = useRef(cursor);
  useEffect(() => {
    if (moved.current === cursor) return; // not on the first frame: the question's own text shows first
    moved.current = cursor;
    showRow();
  }, [cursor]);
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
  /** The first row of the next question; the question's own "Other" text row is skipped, ↓ still reaches it. */
  const next = (from: number) => {
    const { field } = items[from] as { field: FormField };
    setCursor(
      items.findIndex(
        (it, i) =>
          i > from &&
          ("send" in it ||
            (it.field !== field && it.field.key !== `${field.key}_custom`)),
      ),
    );
  };
  /** Enter or a click on a row. */
  const choose = (index: number) => {
    const item = items[index]!;
    if ("send" in item) return send();
    const { field, option } = item;
    if (option === undefined) return next(index); // a text row: Enter goes on
    const value = field.options[option]!.value;
    if (field.kind === "single") {
      setAnswer((a) => ({ ...a, [field.key]: value }));
      return next(index);
    }
    setCursor(index);
    setAnswer((a) => {
      const old = (a[field.key] as string[] | undefined) ?? [];
      return {
        ...a,
        [field.key]: old.includes(value)
          ? old.filter((v) => v !== value)
          : [...old, value],
      };
    });
  };
  useKeyboard((key) => {
    if (!focused) return;
    if (key.name === "escape") return onRespond("decline");
    if (hidden && (key.name === "pageup" || key.name === "pagedown"))
      return scroll.current?.scrollBy(key.name === "pageup" ? -shown : shown);
    if (key.name === "down" || key.name === "up")
      return setCursor((c) =>
        Math.min(
          items.length - 1,
          Math.max(0, c + (key.name === "down" ? 1 : -1)),
        ),
      );
    if (key.name === "return") choose(cursor);
  });
  return (
    <box paddingLeft={1} paddingRight={1} flexShrink={0}>
      <Pane
        title={`${g.waiting} Question${props.from ? ` ${g.sep} ${props.from}` : ""}${props.more ? ` ${g.sep} ${props.more} more waiting` : ""}`}
        borderColor={theme.status.warning}
        height={shown + 3}
        focused={focused}
        onFocus={props.onFocus}
      >
        <scrollbox ref={scroll} height={shown} flexShrink={0}>
          <box
            width={Math.max(1, props.width - 7)} // 7: paddings, border, scrollbar; there or not, so the height does not depend on it
            flexShrink={0}
            onSizeChange={function (this: BoxRenderable) {
              setLines(this.height);
            }}
            // The terminal's cursor is not clipped: hide it while its row is scrolled out of the box.
            renderBefore={() => {
              const view = scroll.current?.viewport;
              if (!input.current || !view) return;
              const row = input.current.y - view.y;
              input.current.showCursor = row >= 0 && row < view.height;
            }}
          >
            <text fg={theme.status.warning}>{props.request.title}</text>
            {form.map((field) => (
              <box key={field.key} flexShrink={0}>
                <text id={`head-${field.key}`} attributes={textStyle.muted}>
                  {[field.title, field.description].filter(Boolean).join(" · ")}
                </text>
                {field.kind === "text" ? (
                  <box
                    id={`item-${items.findIndex((it) => "field" in it && it.field === field)}`}
                    flexDirection="row"
                    onMouseDown={() =>
                      setCursor(
                        items.findIndex(
                          (it) => "field" in it && it.field === field,
                        ),
                      )
                    }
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
                      {"field" in at && at.field === field
                        ? `${g.cursor} `
                        : "  "}
                    </text>
                    <input
                      ref={"field" in at && at.field === field ? input : null}
                      flexGrow={1}
                      focused={focused && "field" in at && at.field === field}
                      value={(answer[field.key] as string) ?? ""}
                      onInput={(v) => {
                        setAnswer((a) => ({ ...a, [field.key]: v }));
                        showRow();
                      }}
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
                        id={`item-${index}`}
                        flexShrink={0}
                        backgroundColor={
                          on && focused ? theme.bg.overlay : undefined
                        }
                        onClick={() => choose(index)}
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
          </box>
        </scrollbox>
        <Clickable
          flexDirection="row"
          gap={2}
          flexShrink={0}
          backgroundColor={
            "send" in at && focused ? theme.bg.overlay : undefined
          }
          onClick={send}
        >
          <text
            flexGrow={1}
            flexShrink={0}
            fg={"send" in at ? theme.text.accent : undefined}
          >
            {"send" in at ? `${g.cursor} ` : "  "}Send
          </text>
          <text attributes={textStyle.muted} wrapMode="none" truncate>
            {`${hidden ? "PgUp/PgDn scroll · " : ""}Enter pick · Esc skip`}
          </text>
        </Clickable>
      </Pane>
    </box>
  );
}
