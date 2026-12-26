import { textStyle } from "../theme";
import {
  SyntaxStyle,
  type KeyBinding,
  type PasteEvent,
  type TextareaRenderable,
} from "@opentui/core";
import { useKeyboard, useRenderer } from "@opentui/react";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  clipboardImage,
  pastedImagePaths,
  readImage,
} from "../workspace/images";
import {
  attachmentName,
  isPastedText,
  type AgentImage,
  type Attachment,
  type SlashCommand,
} from "../agents/types";
import { useGlyphs, useTheme } from "../hooks/useTheme";
import { useKeymap } from "../hooks/useKeymap";
import {
  matchPulls,
  pullReference,
  type PullRequest,
} from "../workspace/pulls";
import { matchFiles } from "../workspace/files";
import {
  COMMAND_COLORS,
  commandSpans,
  shownName as showAs,
} from "../workspace/skills";
import { Clickable } from "./Clickable";
import { Pane } from "./Pane";
import type { ContextPreview } from "../state/usage";
import type { Message } from "../state/types";
import type { Unsent } from "../core/service-client";
import { UnsentList } from "./UnsentList";

/** What app.tsx needs for Esc Esc and Ctrl+C (SPEC-composer-keys step 36). */
export type PromptControl = {
  filled: () => boolean;
  clear: () => void;
  paste: (event: PasteEvent) => void; // one that arrived while another pane had the focus
};
export type Entry = { text: string; images?: Attachment[] };
/** What a composer leaves when its thread is not shown. earlier: cleared or replaced prompts, for ↑. */
export type Draft = Entry & { earlier?: Entry[] };

/**
 * The thread's earlier prompts, oldest first, for ↑↓ and Ctrl+R: no empty ones, no adjacent repeats.
 * A child thread's first message is the task its parent agent wrote, so it is left out.
 */
export function promptHistory(messages: Message[], child: boolean) {
  const out: string[] = [];
  let first = child;
  for (const m of messages) {
    if (m.role !== "user") continue;
    if (first) {
      first = false;
      continue;
    }
    if (m.text.trim() && m.text !== out.at(-1)) out.push(m.text);
  }
  return out;
}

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
  initialDraft: Draft;
  busy: string | null; // while the thread runs: what Enter and Cmd/Ctrl+Enter do, for the title (the parent's onSubmit decides)
  inputRef?: RefObject<TextareaRenderable | null>; // lets the parent put text in, e.g. a queued prompt to edit
  focused: boolean;
  onFocus: () => void;
  onSubmit: (
    text: string,
    other: boolean,
    images: Attachment[],
  ) => boolean | string; // other: Cmd+Enter or Ctrl+Enter; false or why, when the prompt was not sent
  onDraftChange: (draft: Draft) => void; // called on unmount, saves the draft
  unsent?: readonly Unsent[]; // prompts that left the composer and are not known to be accepted
  onDismissUnsent?: (id: string) => void;
  commands?: SlashCommand[]; // the agent's / commands + habi's built-in / commands (SPEC-phase2 step 11)
  agentCommandsPending?: boolean; // true while the agent itself has not sent its / commands yet
  agentLabel?: string;
  onSlashOpen?: (open: boolean) => void; // while true, the popup owns Tab and Esc (app.tsx skips them)
  loadPulls?: () => Promise<PullRequest[]>; // the # popup: the project's open pull requests
  loadFiles?: () => Promise<string[]>; // the @ popup: the project's files (SPEC-phase2 step 17)
  skills?: Set<string>; // skill names (state/skills.ts): the popup shows these as /skill:name, a plugin's as /plugin:p:name
  context?: ContextPreview | null; // context window preview for the bottom border (SPEC-phase2 step 28)
  history?: string[]; // promptHistory: the thread's earlier prompts for ↑↓ and Ctrl+R
  queued?: boolean; // the thread has queued prompts: ↑ in an empty prompt picks one (MainScreen), not history
  picking?: boolean; // a queued prompt is picked: MainScreen has ↑↓
  control?: RefObject<PromptControl | null>; // app.tsx clears the prompt and pastes into it
  readClipboardImage?: () => Promise<AgentImage | undefined>; // tests pass a fake
}) {
  const theme = useTheme();
  const g = useGlyphs();
  const keymap = useKeymap();
  const own = useRef<TextareaRenderable>(null);
  const ref = props.inputRef ?? own;
  const draft = useRef(props.initialDraft.text);
  const [lines, setLines] = useState(rows(props.initialDraft.text, 80)); // wrapped lines, so the box grows with the text
  const save = useRef(props.onDraftChange);
  save.current = props.onDraftChange;
  // NOTE: the renderable may be gone by cleanup time, so the latest text is kept in a ref.
  useEffect(
    () => () =>
      save.current({
        ...(searchRef.current ?? {
          text: draft.current,
          images: imagesRef.current,
        }),
        earlier: saved.current,
      }),
    [],
  );
  // SPEC-phase2 step 29: skill names purple, plugin commands blue, each a virtual extmark (one block, as OpenCode).
  const renderer = useRenderer();
  const colors = useMemo(
    () => SyntaxStyle.fromStyles(COMMAND_COLORS, renderer.nativeScene!),
    [renderer],
  );
  useEffect(() => () => colors.destroy(), [colors]);
  const names = useMemo(
    () => (props.commands ?? []).map((c) => c.name),
    [props.commands],
  );
  const markCommands = () => {
    const ta = ref.current;
    if (!ta) return;
    const { extmarks, editBuffer } = ta;
    const type =
      extmarks.getTypeId("habi-command") ??
      extmarks.registerType("habi-command");
    const text = ta.plainText;
    const key = (s: { start: number; end: number }) => `${s.start}:${s.end}`;
    // A mark stays while its text is still a whole known name (also at the end, after its space is deleted).
    const valid = new Set(
      commandSpans(text, props.skills, names, true).map(key),
    );
    const kept = new Set<string>();
    for (const m of extmarks.getAllForTypeId(type)) {
      const at = key({
        start: editBuffer.cellOffsetToStringIndex(m.start),
        end: editBuffer.cellOffsetToStringIndex(m.end),
      });
      if (valid.has(at)) kept.add(at);
      else extmarks.delete(m.id);
    }
    // A new mark only once a space or new line follows the name, so a name still being typed is not a block yet.
    for (const s of commandSpans(text, props.skills, names, false))
      if (!kept.has(key(s)))
        extmarks.create({
          start: editBuffer.stringIndexToCellOffset(s.start),
          end: editBuffer.stringIndexToCellOffset(s.end),
          virtual: true,
          styleId: colors.getStyleId(s.kind)!,
          typeId: type,
        });
  };
  useEffect(markCommands, [props.skills, names, colors]); // a restored draft, and the agent's list that comes later

  // The / popup: while the last word is "/word" (so a prompt can name several commands or skills), the agent's
  // commands that hold the word, those that start with it first.
  const [text, setText] = useState(props.initialDraft.text);
  const [sel, setSel] = useState(0);
  const [closed, setClosed] = useState(false); // Esc closed it; typing opens it again
  // ↑↓ history: cleared prompts (Esc Esc, Ctrl+C) are the newest entries.
  const saved = useRef<Entry[]>(props.initialDraft.earlier ?? []);
  const nav = useRef<{ at: number | null; draft: Entry; unsent?: string }>({
    at: null,
    draft: { text: "" },
  }); // at: null = not browsing; unsent: the id of the unsent prompt now in the box
  // Prompts the service did not accept, and queued ones taken out to edit: the newest entries for ↑.
  const { onDismissUnsent } = props;
  const back = (props.unsent ?? []).filter(
    (u) => u.state !== "sending" && u.state !== "checking",
  );
  const [notice, setNotice] = useState(""); // why the prompt in the box was not sent
  const entries: (Entry & { id?: string })[] = [
    ...(props.history ?? []).map((text) => ({ text })),
    ...saved.current,
    ...back,
  ];
  // Ctrl+R: the composer's text is the query; search holds the draft it replaced (null: not searching).
  const [search, setSearch] = useState<Entry | null>(null);
  // The key handler reads the ref: keys typed faster than a render must not see the state from before Ctrl+R.
  const searchRef = useRef<Entry | null>(null);
  const setSearching = (entry: Entry | null) =>
    setSearch((searchRef.current = entry));
  // Newest first, one per text, each at its newest use: the newest copy wins, so a cleared prompt keeps its attachments.
  const earlier = (query: string) => {
    const seen = new Set<string>();
    return [...entries]
      .reverse()
      .filter((e) => !seen.has(e.text) && (seen.add(e.text), true))
      .filter((e) => e.text.toLowerCase().includes(query.toLowerCase()));
  };
  const query = /(?:^|\s)\/(\S*)$/.exec(text)?.[1]?.toLowerCase();
  // A skill shows as /skill:name, a plugin's command as /plugin:p:name, and typing "skill" or "plugin" finds them;
  // a pick still puts the command's own name in the prompt.
  const shownName = (c: SlashCommand) => showAs(props.skills, c.name);
  const commands = props.commands ?? [];
  const named = commands.map((c) => ({ c, name: shownName(c).toLowerCase() }));
  const slash =
    query === undefined
      ? []
      : named
          .filter((n) => n.name.includes(query))
          .sort(
            (a, b) =>
              Number(!a.name.startsWith(query)) -
              Number(!b.name.startsWith(query)),
          )
          .map((n) => n.c);

  // The # popup: while the last word is "#word", the open pull requests that match it. Loaded each time a # word starts.
  const hash = /(?:^|\s)#(\S*)$/.exec(text)?.[1];
  const [pulls, setPulls] = useState<PullRequest[] | string>(); // a string: why they could not load
  const { loadPulls } = props;
  const hashing = hash !== undefined && Boolean(loadPulls) && !search;
  useEffect(() => {
    if (!hashing) return setPulls(undefined);
    let live = true;
    loadPulls!().then(
      (prs) => live && setPulls(prs),
      (e: Error) => live && setPulls(e.message),
    );
    return () => void (live = false);
  }, [hashing, loadPulls]);
  // The @ popup (SPEC-phase2 step 17): while the last word is "@word", the project's files that match it.
  const mention = /(?:^|\s)@(\S*)$/.exec(text)?.[1];
  const [files, setFiles] = useState<string[] | string>(); // a string: why they could not load
  const { loadFiles } = props;
  const mentioning = mention !== undefined && Boolean(loadFiles) && !search;
  useEffect(() => {
    if (!mentioning) return setFiles(undefined);
    let live = true;
    loadFiles!().then(
      (list) => live && setFiles(list),
      (e: Error) => live && setFiles(e.message),
    );
    return () => void (live = false);
  }, [mentioning, loadFiles]);
  type Item = {
    key: string;
    label: string;
    hint?: string;
    description: string;
    text: string;
  };
  const matches: Item[] = search
    ? earlier(text).map(({ text: t }, i) => ({
        key: `h${i}`,
        label: t.split("\n")[0]!,
        description: t.includes("\n") ? "…" : "",
        text: t,
      }))
    : hashing
      ? Array.isArray(pulls)
        ? matchPulls(pulls, hash!).map((pr) => ({
            key: `#${pr.number}`,
            label: `#${pr.number}`,
            description: pr.title,
            text: text.replace(/#\S*$/, `${pullReference(pr)} `),
          }))
        : []
      : mentioning
        ? Array.isArray(files)
          ? matchFiles(files, mention!).map((f) => ({
              key: f,
              label: `@${f}`,
              description: "",
              text: text.replace(/@\S*$/, `@${f} `),
            }))
          : []
        : slash.map((c) => ({
            key: c.name,
            label: `/${shownName(c)}`,
            hint: c.hint,
            description: c.description,
            text: text.replace(/\/\S*$/, `/${c.name} `),
          })); // the next Enter sends it, with any arguments typed after it
  const open =
    props.focused && (!closed || search !== null) && matches.length > 0;
  const at = Math.min(sel, matches.length - 1);
  const { onSlashOpen } = props;
  // A search with no match still owns Tab and Esc.
  const owning = open || (props.focused && search !== null);
  useEffect(() => onSlashOpen?.(owning), [owning, onSlashOpen]);
  const pick = (item: Item) => {
    ref.current?.clear();
    ref.current?.insertText(item.text);
    setText((draft.current = item.text));
  };
  // Puts an entry in the prompt; a recalled "/word" must not open the popup, which would take the next ↑.
  const put = (entry: Entry, cursor: "start" | "end") => {
    const ta = ref.current;
    if (!ta) return;
    ta.replaceText(entry.text);
    setImages(() => entry.images ?? []); // a recalled prompt does not take the draft's attachments along
    if (cursor === "start") ta.cursorOffset = 0;
    else ta.gotoBufferEnd();
    setClosed(true);
  };

  // Pasted images (a dropped image file's path, or Ctrl+V on macOS) wait here and go with the next prompt.
  const [images, showImages] = useState(props.initialDraft.images ?? []);
  // Enter can follow a paste before the next render, so what is attached is read from the ref.
  const imagesRef = useRef(images);
  const setImages = (next: (now: Attachment[]) => Attachment[]) =>
    showImages((imagesRef.current = next(imagesRef.current)));
  const attach = (added: Attachment[]) =>
    added.length && setImages((now) => [...now, ...added]);
  const { readClipboardImage = clipboardImage } = props;
  const attachClipboard = () =>
    void readClipboardImage().then((image) => image && attach([image]));
  /** Takes what is not text: the textarea inserts the rest. */
  const paste = (event: PasteEvent) => {
    // ⌘V with only an image in the clipboard: the terminal has no text to send, so the paste is empty.
    if (!event.bytes.length) return (event.preventDefault(), attachClipboard());
    const text = new TextDecoder().decode(event.bytes);
    const paths = pastedImagePaths(text);
    // SPEC-phase2 step 19, as T3 Code: a paste of 32 KiB or more is an attachment, not prompt text.
    if (!paths.length && event.bytes.length >= 32 * 1024) {
      event.preventDefault();
      return void attach([
        {
          name: `pasted text ${images.filter(isPastedText).length + 1}`,
          text,
        },
      ]);
    }
    if (!paths.length) return;
    event.preventDefault();
    void Promise.all(paths.map(readImage)).then(attach);
  };
  const reset = () => {
    if (nav.current.unsent) onDismissUnsent?.(nav.current.unsent); // the user has dealt with it
    nav.current.unsent = undefined;
    setNotice("");
    setImages(() => []);
    ref.current?.clear();
    draft.current = "";
    setText("");
    setLines(1);
    nav.current.at = null;
    setSearching(null);
  };
  const submit = (other: boolean) => {
    const text = ref.current?.plainText ?? "";
    if (!text.trim() && !imagesRef.current.length) return;
    const sent = props.onSubmit(text, other, imagesRef.current);
    if (sent === true) return reset();
    if (sent) setNotice(sent);
  };
  // A newer draft in the box is not lost and not mixed in: it becomes the entry that ↑ brings back.
  const putBack = (u: Unsent) => {
    const kept = keep();
    put(u, "end");
    nav.current.at = null;
    setNotice(
      [u.note, kept && "Your other draft is one ↑ away."]
        .filter(Boolean)
        .join(" "),
    );
    onDismissUnsent?.(u.id);
  };
  // A taken prompt was asked for; one that was not sent comes back by itself only into an empty box.
  useEffect(() => {
    if (!ref.current || searchRef.current) return;
    const empty = !ref.current.plainText && !imagesRef.current.length;
    const own = back.find(
      (u) => u.state === "taken" || (u.state === "not-sent" && empty),
    );
    if (own) putBack(own);
  }, [props.unsent, search]);
  // While a Ctrl+R search is active, the prompt's real contents are the draft the search replaced, not the query.
  const contents = () =>
    (searchRef.current ? searchRef.current.text : ref.current?.plainText) ?? "";
  /** Saves what is in the box for ↑. False: it was empty. */
  const keep = () => {
    const entry = { text: contents(), images: imagesRef.current };
    const filled = Boolean(entry.text.trim()) || entry.images.length > 0;
    if (filled) saved.current.push(entry);
    return filled;
  };
  if (props.control)
    props.control.current = {
      filled: () =>
        searchRef.current !== null ||
        Boolean(contents()) ||
        imagesRef.current.length > 0, // Ctrl+C ends a search first
      clear: () => {
        keep();
        reset();
      },
      paste: (event) => {
        paste(event);
        if (!event.defaultPrevented) ref.current?.handlePaste(event);
        event.preventDefault();
      },
    };
  const { control } = props;
  useEffect(() => () => void (control && (control.current = null)), [control]);
  // ↑ from the first row recalls the next older prompt, ↓ from the last row the next newer, then the draft.
  const recall = (dir: -1 | 1) => {
    const h = nav.current;
    if (h.at === null && dir === 1) return;
    const next = (h.at ?? entries.length) + dir;
    if (next < 0) return;
    if (h.at === null)
      h.draft = {
        text: ref.current?.plainText ?? "",
        images: imagesRef.current,
      };
    h.at = next < entries.length ? next : null;
    h.unsent = h.at === null ? undefined : entries[next]!.id;
    put(h.at === null ? h.draft : entries[next]!, dir === -1 ? "start" : "end");
  };
  // Cmd+Enter (super) or Ctrl+Enter: only with the kitty keyboard protocol; other terminals send a plain Enter.
  useKeyboard((key) => {
    const plain = !key.shift && !key.super && !key.ctrl && !key.meta;
    const searching = searchRef.current;
    if (props.focused && searching) {
      const take = (run: () => void) => (key.preventDefault(), run());
      const found = earlier(ref.current?.plainText ?? "");
      const n = found.length;
      const i = Math.min(sel, n - 1);
      if (key.name === "up") return take(() => n && setSel((i - 1 + n) % n));
      if (key.name === "down" || keymap.matches(key, "prompt-history"))
        return take(() => n && setSel((i + 1) % n));
      if ((key.name === "tab" || key.name === "return") && plain)
        return take(() => {
          const item = found[i];
          if (!item) return; // no match: Enter does not send the query
          setSearching(null);
          put(item, "end");
        });
      if (key.name === "escape")
        return take(() => (setSearching(null), put(searching, "end")));
      return;
    }
    if (props.focused && keymap.matches(key, "prompt-history")) {
      key.preventDefault();
      setSearching({
        text: ref.current?.plainText ?? "",
        images: imagesRef.current,
      });
      ref.current?.clear();
      return;
    }
    if (open) {
      // preventDefault keeps the key from the textarea; app.tsx skips Tab and Esc while onSlashOpen said open.
      const take = (run: () => void) => (key.preventDefault(), run());
      if (key.name === "up")
        return take(() => setSel((at - 1 + matches.length) % matches.length));
      if (key.name === "down")
        return take(() => setSel((at + 1) % matches.length));
      if (
        (key.name === "tab" || key.name === "return") &&
        !key.shift &&
        !key.super &&
        !key.ctrl
      )
        return take(() => pick(matches[at]!));
      if (key.name === "escape") return take(() => setClosed(true));
    }
    const vertical = key.name === "up" || key.name === "down";
    if (
      props.focused &&
      plain &&
      vertical &&
      !props.picking &&
      !(
        key.name === "up" &&
        !ref.current?.plainText &&
        props.queued &&
        !back.length
      )
    ) {
      const ta = ref.current;
      if (!ta) return;
      key.preventDefault();
      const before = ta.cursorOffset;
      if (key.name === "up") ta.moveCursorUp();
      else ta.moveCursorDown();
      if (ta.cursorOffset === before) recall(key.name === "up" ? -1 : 1); // the cursor was on the first or last row
      return;
    }
    if (props.focused && keymap.matches(key, "attach-image"))
      return attachClipboard();
    // Backspace in an empty prompt takes the last image off.
    if (
      props.focused &&
      key.name === "backspace" &&
      !ref.current?.plainText &&
      images.length
    )
      return setImages((now) => now.slice(0, -1));
    if (!props.focused || !keymap.matches(key, "prompt-other")) return;
    key.preventDefault();
    submit(true);
  });

  const start = Math.max(0, Math.min(at - 2, matches.length - 6)); // at most 6 rows, the chosen one in view
  const shown = matches.slice(start, start + 6);
  const ctxColor =
    props.context?.level === "error"
      ? theme.status.error
      : props.context?.level === "warning"
        ? theme.status.warning
        : undefined;
  return (
    <>
      <UnsentList
        items={props.unsent ?? []}
        notice={notice}
        onPutBack={putBack}
        onDismiss={(id) => onDismissUnsent?.(id)}
      />
      {open && (
        <box
          flexDirection="column"
          flexShrink={0}
          marginLeft={1}
          marginRight={1}
          backgroundColor={theme.bg.surface}
          border={["top", "left", "right"]}
          borderStyle="rounded"
          customBorderChars={g.borderChars}
          borderColor={theme.border.default}
          paddingLeft={1}
          paddingRight={1}
        >
          {shown.map((c) => (
            <Clickable
              key={c.key}
              onClick={() => pick(c)}
              backgroundColor={c === matches[at] ? theme.bg.overlay : undefined}
            >
              <text wrapMode="none" truncate>
                <span fg={theme.text.accent}>{c.label}</span>
                {c.hint ? ` ${c.hint}` : ""}
                <span attributes={textStyle.muted}>{`  ${c.description}`}</span>
              </text>
            </Clickable>
          ))}
          <text attributes={textStyle.muted}>
            {search
              ? `Earlier prompts · ↑↓ choose · Enter or Tab put in the prompt · Esc back · ${matches.length} of ${earlier("").length}`
              : `↑↓ choose · Tab or Enter pick · Esc close · ${matches.length} of ${hashing ? (pulls as PullRequest[]).length : mentioning ? (files as string[]).length : commands.length}`}
          </text>
          {!search && !hashing && !mentioning && props.agentCommandsPending && (
            <text attributes={textStyle.muted}>
              {`${props.agentLabel ?? "The agent"} lists its / commands after its first answer.`}
            </text>
          )}
        </box>
      )}
      {props.focused && search && !open && (
        <box flexShrink={0} paddingLeft={2}>
          <text attributes={textStyle.muted}>
            {entries.length
              ? `No earlier prompt matches "${text}". Esc back`
              : "No earlier prompts in this thread. Esc back"}
          </text>
        </box>
      )}
      {props.focused && !closed && !search && hashing && !open && (
        <box flexShrink={0} paddingLeft={2}>
          <text attributes={textStyle.muted}>
            {pulls === undefined
              ? "Loading open pull requests…"
              : typeof pulls === "string"
                ? `No pull requests: ${pulls}`
                : pulls.length
                  ? `No open pull request matches #${hash}.`
                  : "No open pull requests."}
          </text>
        </box>
      )}
      {props.focused && !closed && !search && mentioning && !open && (
        <box flexShrink={0} paddingLeft={2}>
          <text attributes={textStyle.muted}>
            {files === undefined
              ? "Loading files…"
              : typeof files === "string"
                ? `No files: ${files}`
                : `No file matches @${mention}.`}
          </text>
        </box>
      )}
      {props.focused &&
        !closed &&
        !search &&
        query !== undefined &&
        !open &&
        (commands.length === 0 || props.agentCommandsPending) && (
          <box flexShrink={0} paddingLeft={2}>
            <text
              attributes={textStyle.muted}
            >{`${props.agentLabel ?? "The agent"} lists its / commands after its first answer.`}</text>
          </box>
        )}
      <box paddingLeft={1} paddingRight={1} flexShrink={0}>
        <Pane
          title={
            props.busy
              ? `Prompt ${g.sep} ${props.busy} ${g.sep} Esc cancel`
              : "Prompt"
          }
          bottomTitle={props.context?.text}
          bottomTitleAlignment="right"
          borderColor={ctxColor && !props.focused ? ctxColor : undefined}
          titleColor={ctxColor}
          height={Math.min(6, Math.max(1, lines)) + 2 + (images.length ? 1 : 0)}
          focused={props.focused}
          onFocus={props.onFocus}
        >
          {images.length > 0 && (
            <box flexDirection="row" flexShrink={0} gap={2}>
              {images.map((image, i) => (
                <Clickable
                  key={i}
                  onClick={() =>
                    setImages((now) => now.filter((_, j) => j !== i))
                  }
                >
                  <text>
                    <span fg={theme.text.accent}>
                      {isPastedText(image) ? g.paste : g.image}
                    </span>{" "}
                    {attachmentName(image)}
                    <span attributes={textStyle.muted}>{` ${g.close}`}</span>
                  </text>
                </Clickable>
              ))}
              <text attributes={textStyle.muted}>
                {props.busy
                  ? "sent after this turn"
                  : `click ${g.close} or Backspace`}
              </text>
            </box>
          )}
          <box flexDirection="row" flexGrow={1}>
            <text
              flexShrink={0}
              fg={props.focused ? theme.text.accent : theme.text.muted}
            >{`${g.prompt} `}</text>
            <textarea
              ref={ref}
              flexGrow={1}
              initialValue={props.initialDraft.text}
              placeholder={`Ask the agent${g.ellipsis}`}
              placeholderColor={theme.text.muted}
              wrapMode="word"
              keyBindings={KEYS}
              focused={props.focused}
              syntaxStyle={colors}
              onContentChange={() => {
                markCommands();
                draft.current = ref.current?.plainText ?? "";
                setLines(rows(draft.current, ref.current?.width ?? 80));
                setText(draft.current);
                setClosed(false);
                setSel(0);
              }}
              onSubmit={() => submit(false)}
              onPaste={paste}
            />
          </box>
        </Pane>
      </box>
    </>
  );
}

/**
 * Rows the text takes at this width. NOTE: not virtualLineCount, which stays within the box's current height.
 * shortcut: counts characters, not word wraps, so a wrapped line can be one row short; fine for sizing the box.
 */
export function rows(text: string, width: number) {
  return text
    .split("\n")
    .reduce(
      (n, line) => n + Math.max(1, Math.ceil(line.length / Math.max(1, width))),
      0,
    );
}
