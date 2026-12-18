import type { KeyBinding, TextareaRenderable } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { useTheme } from "../hooks/useTheme";
import { Pane } from "./Pane";

// The textarea's own default is Enter = new line; these put submit on Enter (spec section 5).
const KEYS: KeyBinding[] = [
  { name: "return", action: "submit" },
  { name: "return", shift: true, action: "newline" },
  { name: "return", meta: true, action: "newline" },
  { name: "j", ctrl: true, action: "newline" },
];

/**
 * The prompt box: grows from 1 to 6 lines. Uncontrolled; the parent keys it by thread id,
 * so each thread gets a fresh textarea that starts from its saved draft.
 */
export function Composer(props: {
  initialDraft: string;
  busy: string | null; // while the thread runs: what Enter and Cmd/Ctrl+Enter do, for the title (the parent's onSubmit decides)
  inputRef?: RefObject<TextareaRenderable | null>; // lets the parent put text in, e.g. a queued prompt to edit
  focused: boolean;
  onFocus: () => void;
  onSubmit: (text: string, other: boolean) => boolean; // other: Cmd+Enter or Ctrl+Enter; false when the prompt was not sent
  onDraftChange: (text: string) => void; // called on unmount, saves the draft
}) {
  const theme = useTheme();
  const own = useRef<TextareaRenderable>(null);
  const ref = props.inputRef ?? own;
  const draft = useRef(props.initialDraft);
  const [lines, setLines] = useState(rows(props.initialDraft, 80)); // wrapped lines, so the box grows with the text
  const save = useRef(props.onDraftChange);
  save.current = props.onDraftChange;
  // NOTE: the renderable may be gone by cleanup time, so the latest text is kept in a ref.
  useEffect(() => () => save.current(draft.current), []);

  const submit = (other: boolean) => {
    const text = ref.current?.plainText ?? "";
    if (!text.trim() || !props.onSubmit(text, other)) return;
    ref.current?.clear();
    draft.current = "";
    setLines(1);
  };
  // Cmd+Enter (super) or Ctrl+Enter: only with the kitty keyboard protocol; other terminals send a plain Enter.
  useKeyboard((key) => {
    if (!props.focused || key.name !== "return" || !(key.super || key.ctrl)) return;
    key.preventDefault();
    submit(true);
  });

  return (
    <Pane title={props.busy ? `Prompt · agent is working · ${props.busy} · Esc cancel` : "Prompt"} height={Math.min(6, Math.max(1, lines)) + 2} focused={props.focused} onFocus={props.onFocus}>
      <textarea
        ref={ref}
        initialValue={props.initialDraft}
        placeholder="Ask the agent…  (Shift+Enter new line)"
        placeholderColor={theme.text.muted}
        wrapMode="word"
        keyBindings={KEYS}
        focused={props.focused}
        onContentChange={() => {
          draft.current = ref.current?.plainText ?? "";
          setLines(rows(draft.current, ref.current?.width ?? 80));
        }}
        onSubmit={() => submit(false)}
      />
    </Pane>
  );
}

/**
 * Rows the text takes at this width. NOTE: not virtualLineCount, which stays within the box's current height.
 * shortcut: counts characters, not word wraps, so a wrapped line can be one row short; fine for sizing the box.
 */
export function rows(text: string, width: number) {
  return text.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil(line.length / Math.max(1, width))), 0);
}
