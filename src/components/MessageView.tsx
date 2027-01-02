import {
  BoxRenderable,
  MouseButton,
  TextRenderable,
  type MarkdownOptions,
  type MouseEvent,
  type SyntaxStyle,
} from "@opentui/core";
import { useRenderer } from "@opentui/react";
import { Clickable } from "./Clickable";
import { agentCatalog, agentLabel } from "../agents/catalog";
import {
  attachmentName,
  isPastedText,
  type AgentImage,
  type Attachment,
  type ToolCall,
} from "../agents/types";
import { cellOffset, imageBlocks, withBlocks } from "../state/image-blocks";
import { goalIn } from "../state/goal";
import { queueText } from "../state/tasks";
import type { Thread } from "../state/types";
import { useGlyphs, useTheme } from "../hooks/useTheme";
import { useCopy } from "../hooks/useCopy";
import { pathLike, useOpenUrl, whereTo } from "../hooks/useOpenUrl";
import { useCallback, useEffect, useRef, useState } from "react";
import type { MarkdownInlineSpan, MarkdownRenderable } from "@opentui/core";
import type { Density } from "../core/settings";
import {
  activity,
  activitySummary,
  thoughtHeading,
  thoughtText,
} from "../state/activity";
import {
  clock,
  diffPreview,
  diffStat,
  fileDiffs,
  shortenMiddle,
  tail,
  timeOfDay,
  type Block,
} from "../state/transcript";
import { type AppTheme, type GlyphSet, textStyle } from "../theme";
import type { ColorSpan } from "../state/rainbow";
import { Working } from "./Working";

/** The text with each span in its colours (SPEC-phase2 step 29). */
const colored = (text: string, spans: ColorSpan[]) =>
  spans.length
    ? spans
        .flatMap((s, i) => [
          text.slice(spans[i - 1]?.end ?? 0, s.start),
          <span key={i} {...s.colors}>
            {text.slice(s.start, s.end)}
          </span>,
        ])
        .concat(text.slice(spans.at(-1)!.end))
    : text;

// One transcript block (docs/DESIGN-transcript.md section 3). Every block but your prompt has a
// 2-column gutter, where the block cursor ▶ shows.

const DIM = textStyle.muted;

// As T3 Code's steer badge; a steer waiting to be read shows above the composer (QueueList), not here.
const steerLabel = { read: "Steer", unread: "Steer · not read" } as const;

export function MessageView(props: {
  block: Block;
  agentId: string;
  root: string; // the folder the thread works in: paths inside it show without it
  active?: boolean; // the last block of a running turn
  width: number; // inner width of the transcript; under 80 the short forms are used
  folded: boolean;
  selected: boolean;
  waitingToolId: string | null; // the tool call the thread's approval is about
  now: number; // for the live task-card timer
  reduceMotion?: boolean; // no spinner or shimmer on a streaming thought (SPEC-phase2 step 30d)
  density?: Density;
  syntaxStyle: SyntaxStyle;
  onToggle?: () => void; // set when the block folds
  task?: Thread; // a "task" block's child thread, live
  isTaskPrompt?: boolean; // the opening prompt of a delegated child thread
  onOpenTask?: () => void; // a click on a task card opens the child thread
  onOpenImage?: (image: AgentImage) => void; // a click on an image shows it at full size
  onPreviewImage?: (image: AgentImage | null, x?: number) => void; // the mouse is on a sent image's block, at column x
  inlineImages?: boolean; // false when terminal lacks Kitty graphics and Sixel (SPEC-phase3 step 19)
  spansOf?: (text: string) => ColorSpan[]; // a user message's skill and plugin names, and Claude's rainbow words
}) {
  const theme = useTheme();
  const g = useGlyphs();
  const compact = props.density === "compact";
  const { block, folded } = props;
  const wide = props.width >= 80;
  const row = { ...props, theme, g, wide };

  if (block.kind === "run") {
    const { calls } = block;
    const live = calls.some(
      (c) => c.status === "pending" || c.status === "running",
    );
    const failed = calls.filter((c) => c.status === "failed").length;
    const rejected = calls.filter((c) => c.status === "rejected").length;
    // Folded: the step that waits or runs, and between two steps of a live turn the last one, so the row does not jump.
    const current =
      calls.find((c) => c.id === props.waitingToolId) ??
      (live || props.active ? calls.at(-1) : undefined);
    const bad = [
      failed && ` ${g.sep} ${failed} failed`,
      rejected && ` ${g.sep} ${rejected} rejected`,
    ]
      .filter(Boolean)
      .join("");
    const all = activitySummary(calls, props.root, live || props.active);
    const room = Math.max(8, props.width - 5 - bad.length); // gutter, fold, right padding
    const text = all.length > room ? `${all.slice(0, room - 1)}…` : all;
    const verb = text.split(" ", 1)[0]!;
    return (
      <Gutter {...row}>
        <text wrapMode="none" truncate>
          {(folded ? g.folded : g.unfolded).padEnd(2)}
          {verb}
          <span fg={theme.text.muted}>{text.slice(verb.length)}</span>
          <span fg={theme.status.error}>{bad}</span>
        </text>
        {folded
          ? current && <ToolRow {...row} call={current} fold="" extra="" />
          : calls.map((call) => (
              <ToolRow
                key={call.id}
                {...row}
                call={call}
                fold=""
                extra=""
                open
              />
            ))}
        {(current || !folded) && (
          <Preview {...row} call={current ?? calls.at(-1)!} folded />
        )}
        {calls
          .flatMap((c) => c.images ?? [])
          .map((image, i) => (
            <ImageView key={i} {...row} image={image} />
          ))}
      </Gutter>
    );
  }

  const m = block.message;
  switch (m.role) {
    case "user":
      // Elevated surface card + heavy accent bar: separates user commands from the open agent transcript (OpenCode / Warp / T3 Code).
      return (
        <box
          backgroundColor={theme.bg.user}
          border={["left"]}
          borderStyle="heavy"
          customBorderChars={g.borderChars}
          borderColor={theme.text.accent}
          paddingLeft={1}
          paddingRight={1}
          paddingTop={compact ? 0 : 1}
          paddingBottom={compact ? 0 : 1}
          flexDirection="row"
        >
          <box flexGrow={1} flexDirection="column">
            {m.steer && (
              <text fg={theme.text.accent}>{steerLabel[m.steer]}</text>
            )}
            {goalIn(m.text) && <text fg={theme.text.accent}>Goal</text>}
            {!m.steer && props.isTaskPrompt && (
              <text fg={theme.text.accent}>Task</text>
            )}
            <UserText {...row} text={m.text} images={m.images} />
            {m.images?.filter(isPastedText).map((paste, i) => (
              <text key={i}>
                <span fg={theme.text.accent}>{g.paste}</span>{" "}
                {attachmentName(paste)}
              </text>
            ))}
          </box>
          <text attributes={DIM}> {timeOfDay(m.at)}</text>
        </box>
      );
    case "thought": {
      // Streaming: folded shows the newest line, open shows it all as it grows (SPEC-phase2 step 30b).
      const heading = thoughtHeading(m.text);
      const newest = tail(m.text.trimEnd(), 1).lines.join("");
      const body = !folded
        ? thoughtText(m.text)
        : m.streaming && !thoughtHeading(newest) // the label shows it already
          ? newest
          : null;
      return (
        <Gutter {...row}>
          {m.streaming ? (
            <Working
              label={heading ?? "Thinking"}
              since={m.at}
              reduceMotion={Boolean(props.reduceMotion)}
            />
          ) : (
            <text
              attributes={DIM}
            >{`${folded ? g.folded : g.unfolded} ${heading ? `${heading} ${g.sep}` : "Thought for"} ${seconds(m.ms ?? 0)}`}</text>
          )}
          {body && (
            <text attributes={DIM} paddingLeft={2}>
              {body}
            </text>
          )}
        </Gutter>
      );
    }
    case "agent":
      return (
        <Gutter {...row} marker={g.reply}>
          <Reply
            text={m.text}
            root={props.root}
            streaming={m.streaming}
            syntaxStyle={props.syntaxStyle}
          />
        </Gutter>
      );
    case "tool": {
      // A Task call of Claude's own subagent: its calls nest under it, and its text is the call's output.
      const nested = block.nested ?? [];
      const extra = nested.length
        ? ` ${g.sep} ${nested.length} call${nested.length === 1 ? "" : "s"}`
        : "";
      return (
        <Gutter {...row}>
          <ToolRow
            {...row}
            call={m.call}
            fold={nested.length ? (folded ? g.folded : g.unfolded) : ""}
            extra={extra}
            open={!folded}
          />
          {!folded && nested.length > 0 && (
            <box paddingLeft={2} flexDirection="column">
              {nested.map((call) => (
                <ToolRow
                  key={call.id}
                  {...row}
                  width={props.width - 2}
                  call={call}
                  fold=""
                  extra=""
                />
              ))}
            </box>
          )}
          <Preview {...row} call={m.call} folded={folded} />
          {[...nested, m.call]
            .flatMap((c) => c.images ?? [])
            .map((image, i) => (
              <ImageView key={i} {...row} image={image} />
            ))}
        </Gutter>
      );
    }
    case "image":
      return (
        <Gutter {...row}>
          <ImageView {...row} image={m.image} />
        </Gutter>
      );
    case "plan":
      return (
        <Gutter {...row}>
          <text attributes={DIM}>Plan</text>
          {m.entries.map((e, i) => (
            <text
              key={i}
              paddingLeft={2}
              attributes={e.status === "done" ? DIM : 0}
            >
              {e.status === "done"
                ? g.done
                : e.status === "running"
                  ? g.running
                  : g.idle}{" "}
              {e.text}
            </text>
          ))}
        </Gutter>
      );
    case "error":
      return (
        <Gutter {...row}>
          <text fg={theme.status.error}>
            {g.error} Error: {m.text}
          </text>
        </Gutter>
      );
    case "notice":
      return (
        <Gutter {...row}>
          <text attributes={DIM}>{m.text}</text>
        </Gutter>
      );
    case "task": {
      // A child's card (SPEC-v2 step 9): what it is, and how it stands now.
      const c = props.task;
      if (!c?.task)
        return (
          <Gutter {...row}>
            <text attributes={DIM}>{g.task} task: its thread was deleted</text>
          </Gutter>
        );
      const [state, fg] = taskState(c, props.now, g, theme);
      const agent =
        agentCatalog.find((a) => a.id === c.agentId)?.label ?? c.agentId;
      const result =
        c.task.result?.split("\n").find((line) => line.trim()) ?? "";
      return (
        <Gutter {...row} onToggle={props.onOpenTask}>
          <box
            border={["left"]}
            borderStyle="single"
            customBorderChars={g.borderChars}
            borderColor={fg ?? theme.border.default}
            paddingLeft={1}
            flexDirection="column"
          >
            <text>
              <span fg={theme.text.accent}>{g.task} task </span>
              <span attributes={textStyle.heading}>{c.task.title}</span>
              <span
                attributes={DIM}
              >{`  ${agent}/${c.model ?? "default model"} ${g.sep} ${c.task.mode}${(c.task.run ?? 1) > 1 ? ` ${g.sep} run ${c.task.run}` : ""}`}</span>
            </text>
            <text fg={fg}>{`  ${state}`}</text>
            {result && (
              <text
                attributes={DIM}
              >{`  ${shortenMiddle(result, Math.max(20, props.width - 8))}`}</text>
            )}
          </box>
        </Gutter>
      );
    }
    case "turn-end": {
      const [sym, word] =
        m.reason === "end"
          ? [g.done, ""]
          : m.reason === "cancelled"
            ? [g.rejected, "cancelled after "]
            : [g.error, "error after "];
      return (
        <Gutter {...row}>
          <text attributes={DIM}>
            {sym} {agentLabel(props.agentId)} {g.sep} {word}
            {clock(m.ms)}
          </text>
        </Gutter>
      );
    }
  }
}

type RowProps = {
  theme: AppTheme;
  g: GlyphSet;
  wide: boolean;
  root: string;
  width: number;
  selected: boolean;
  waitingToolId: string | null;
  onToggle?: () => void;
  syntaxStyle: SyntaxStyle;
  onOpenImage?: (image: AgentImage) => void;
  onPreviewImage?: (image: AgentImage | null, x?: number) => void;
  inlineImages?: boolean;
};

/** The 2-column gutter with the block cursor (or an optional subtle marker such as ● on agent replies). */
function Gutter(
  props: RowProps & { marker?: string; children: React.ReactNode },
) {
  const { theme, g, selected, marker } = props;
  return (
    <Clickable flexDirection="row" onClick={props.onToggle}>
      <text
        fg={
          selected ? theme.text.accent : marker ? theme.text.muted : undefined
        }
        width={2}
        flexShrink={0}
        bg={selected ? theme.bg.overlay : undefined}
      >
        {selected ? `${g.cursor} ` : marker ? `${marker} ` : "  "}
      </text>
      <box flexDirection="column" flexGrow={1} paddingRight={1}>
        {props.children}
      </box>
    </Clickable>
  );
}

function status(
  call: ToolCall,
  waitingToolId: string | null,
  theme: AppTheme,
  g: GlyphSet,
  wide: boolean,
) {
  if (call.id === waitingToolId)
    return {
      g: g.waiting,
      fg: theme.status.warning,
      word: wide ? "waiting for approval" : "waiting",
    };
  switch (call.status) {
    case "pending":
      return { g: g.idle, fg: theme.text.muted, word: "pending" };
    case "running":
      return { g: g.running, fg: theme.text.accent, word: "running" };
    case "done":
      return { g: g.done, fg: theme.status.success, word: "" };
    case "failed":
      return { g: g.error, fg: theme.status.error, word: "failed" };
    case "rejected":
      return { g: g.rejected, fg: theme.status.error, word: "rejected" };
  }
}

/** A prompt's text. Its images are "[Image #1]" blocks: the mouse on one shows a preview, a click its full size. */
function UserText(
  props: RowProps & {
    text: string;
    images?: readonly Attachment[];
    spansOf?: (text: string) => ColorSpan[];
  },
) {
  const box = useRef<TextRenderable>(null);
  const { theme, onPreviewImage } = props;
  const { text, images } = withBlocks({
    text: props.text.trim() ? props.text : "",
    images: props.images && [...props.images],
  });
  if (!text) return null;
  const blocks = imageBlocks(text, images);
  const under = (e: MouseEvent) => {
    const t = box.current;
    const start = t?.lineInfo.lineStartCols[e.y - t.y];
    if (!t || start === undefined) return undefined;
    const at = start + e.x - t.x;
    return blocks.find(
      (b) => cellOffset(text, b.start) <= at && at < cellOffset(text, b.end),
    )?.image;
  };
  const content = (
    <text
      ref={box}
      fg={theme.text.primary}
      onMouseMove={
        blocks.length
          ? (e) => onPreviewImage?.(under(e) ?? null, e.x)
          : undefined
      }
      onMouseOut={blocks.length ? () => onPreviewImage?.(null) : undefined}
    >
      {colored(
        text,
        [
          ...(props.spansOf?.(text) ?? []),
          ...blocks.map((b) => ({ ...b, colors: { fg: theme.text.accent } })),
        ].sort((a, b) => a.start - b.start),
      )}
    </text>
  );
  if (!blocks.length) return content;
  return (
    <Clickable
      quiet
      onClick={(e) => {
        const image = under(e);
        if (image) props.onOpenImage?.(image);
      }}
    >
      {content}
    </Clickable>
  );
}

/** An image: its caption, then the picture, at most 40 columns by 10 rows, aspect kept (docs/DESIGN-transcript.md). */
function ImageView(props: RowProps & { image: AgentImage }) {
  const { name, width = 4, height = 3, source } = props.image;
  const { g } = props;
  const inline = props.inlineImages !== false;
  const cols = Math.min(40, props.width - 8);
  const rows = Math.min(
    10,
    Math.max(3, Math.round((cols * height) / width / 2)),
  ); // a cell is about twice as tall as wide
  return (
    <Clickable
      flexDirection="column"
      onClick={() => props.onOpenImage?.(props.image)}
    >
      <text>
        <span fg={props.theme.text.accent}>{g.image}</span>
        {" image   "}
        {name}
        <span
          attributes={DIM}
        >{`${props.image.width ? ` ${g.sep} ${width}${g.borderChars ? "x" : "×"}${height}` : ""}  ${inline ? "click or o: full size" : "o: open (no inline graphics)"}`}</span>
      </text>
      {inline && (
        <image
          source={source}
          fit="fit"
          width={cols}
          height={rows}
          marginLeft={4}
        />
      )}
    </Clickable>
  );
}

/** One tool call: fold glyph, status glyph, what it did, target (shortened in the middle), summary. open: a cut command shows whole. */
function ToolRow(
  props: RowProps & {
    call: ToolCall;
    fold: string;
    extra: string;
    open?: boolean;
  },
) {
  const { call, theme, g, wide } = props;
  const s = status(call, props.waitingToolId, theme, g, wide);
  const stat = call.diff ? diffStat(call.diff) : "";
  const summary =
    [stat, call.summary, s.word].filter(Boolean).join(` ${g.sep} `) +
    props.extra;
  const { verb, target, group, full } = activity(call, props.root);
  const left = 2 + 2 + (target ? verb.length + 1 : 0); // fold, status, verb
  const room = props.width - 2 - 1 - left - summary.length - 2; // gutter, right padding
  const max = Math.max(8, room);
  const whole =
    group === "command" ? (full ?? (target.length > max && call.title)) : null;
  const line = (
    <box flexDirection="row">
      <text flexShrink={0}>
        {props.fold.padEnd(2)}
        <span fg={s.fg}>{s.g}</span>{" "}
        {target ? `${verb} ` : shortenMiddle(verb, max)}
      </text>
      <text flexGrow={1} fg={theme.text.muted}>
        {shortenMiddle(target.replace(/\s+/g, " "), max)}
      </text>
      <text flexShrink={0} attributes={DIM}>
        {"  "}
        {summary}
      </text>
    </box>
  );
  if (!props.open || !whole) return line;
  return (
    <box flexDirection="column">
      {line}
      <text paddingLeft={4} fg={theme.text.muted}>
        {whole}
      </text>
    </box>
  );
}

/** Output or diff under a tool row: folded keeps the tail or a short diff, unfolded shows it all. */
function Preview(props: RowProps & { call: ToolCall; folded: boolean }) {
  const { call, theme, g, wide, folded } = props;
  const bar = <span attributes={DIM}>{`${g.bar} `}</span>;
  if (call.diff) {
    if (!folded) {
      const files = fileDiffs(call.diff);
      return (
        <box paddingLeft={4} flexDirection="column">
          {files.map((f) => (
            <box key={f.path} flexDirection="column">
              {files.length > 1 && <text attributes={DIM}>{f.path}</text>}
              <box height={f.rows}>
                <diff
                  diff={f.diff}
                  view="unified"
                  showLineNumbers
                  filetype={f.path.split(".").pop()}
                  syntaxStyle={props.syntaxStyle}
                />
              </box>
            </box>
          ))}
        </box>
      );
    }
    const { rows, hidden } = diffPreview(call.diff, wide ? 6 : 1);
    return (
      <box paddingLeft={4} flexDirection="column">
        {rows.map((r, i) => (
          <text
            key={i}
            wrapMode="none"
            truncate
            fg={
              r.sign === "+"
                ? theme.status.success
                : r.sign === "-"
                  ? theme.status.error
                  : theme.text.muted
            }
          >
            {bar}
            {String(r.n).padStart(3)} {r.sign} {r.text}
          </text>
        ))}
        {hidden > 0 && (
          <text
            attributes={DIM}
          >{`${g.bar} ${g.ellipsis} Ctrl+D full diff`}</text>
        )}
      </box>
    );
  }
  if (!call.output) return null;
  const { lines, hidden } = folded
    ? tail(call.output, wide ? 3 : 2)
    : tail(call.output, Infinity);
  return (
    <box paddingLeft={4} flexDirection="column">
      {hidden > 0 && (
        <text
          attributes={DIM}
        >{`${g.bar} ${g.ellipsis} ${hidden} earlier lines`}</text>
      )}
      {lines.map((line, i) => (
        <text key={i} wrapMode="none" truncate fg={theme.text.muted}>
          {bar}
          {line}
        </text>
      ))}
    </box>
  );
}

const seconds = (ms: number) =>
  ms < 60_000 ? `${Math.round(ms / 1000)}s` : clock(ms);

// A link's URL, or a word that can be a path, becomes its span's click target. NOTE: terminals send no Cmd in mouse
// reports, and Ghostty does not open links itself while an app has the mouse: a ⌘click comes here as a plain click.
// So every click opens, except a drag. Only what opens is underlined, and only under the mouse (the theme underlines
// every link); the pointer becomes a hand in terminals that support it.
const linkTargets =
  (hover: string | undefined) => (spans: MarkdownInlineSpan[]) =>
    spans.flatMap((s) => {
      const rest = (s.attributes ?? 0) & ~textStyle.link;
      const to = (target: string, text = s.text) => ({
        ...s,
        text,
        target,
        attributes: target === hover ? rest | textStyle.link : rest,
      });
      if (s.link) return to(s.link.url);
      if (s.code) {
        const word = s.text.replace(/^`+|`+$/g, "").trim();
        return pathLike(word) ? to(word) : s;
      }
      return s.text.split(/([^\s"'<>()|,;]+)/).flatMap((part) => {
        const word = part.replace(/[.:!?]+$/, "");
        if (!pathLike(word)) return part ? { ...s, text: part } : [];
        const after = part.slice(word.length);
        return [to(word, word), ...(after ? [{ ...s, text: after }] : [])];
      });
    });

/** A code block in a reply: a shaded box with its language and Copy above the code. */
function useCodeBlocks() {
  const theme = useTheme();
  const renderer = useRenderer();
  const copy = useCopy();
  const pressed = useRef<number>(undefined); // the block whose Copy the mouse went down on; a streaming block is drawn again in between
  return useCallback<NonNullable<MarkdownOptions["renderBlock"]>>(
    (block, context) => {
      const code = block.kind === "code" ? context.defaultRender() : null;
      if (!code) return null;
      const source = block.text; // the fences are not in it
      const box = new BoxRenderable(renderer, {
        width: "100%",
        flexShrink: 0,
        flexDirection: "column",
        backgroundColor: theme.bg.surface,
        paddingLeft: 1,
        paddingRight: 1,
      });
      const head = new BoxRenderable(renderer, {
        flexDirection: "row",
        justifyContent: "space-between",
      });
      // Not selectable: a selection over the block has only the code.
      head.add(
        new TextRenderable(renderer, {
          content: block.lang || "code",
          fg: theme.text.muted,
          selectable: false,
          wrapMode: "none",
          truncate: true,
          flexShrink: 1,
        }),
      );
      head.add(
        new TextRenderable(renderer, {
          content: "Copy",
          fg: theme.text.accent,
          selectable: false,
          flexShrink: 0,
          marginLeft: 1,
          onMouseDown: (e) => {
            pressed.current =
              e.button === MouseButton.LEFT ? block.index : undefined;
          },
          onMouseUp: (e) => {
            if (pressed.current !== block.index) return;
            pressed.current = undefined;
            e.stopPropagation();
            copy(source);
          },
        }),
      );
      box.add(head);
      box.add(code);
      return box;
    },
    [theme, renderer, copy],
  );
}

function Reply(props: {
  text: string;
  root: string; // the thread's folder: paths are relative to it
  streaming: boolean;
  syntaxStyle: SyntaxStyle;
}) {
  const ref = useRef<MarkdownRenderable>(null);
  const openUrl = useOpenUrl();
  const renderer = useRenderer();
  const [hover, setHover] = useState<string>();
  const inlineHook = useCallback(linkTargets(hover), [hover]);
  const renderBlock = useCodeBlocks();
  // A ref, not the state: a mouse event can come before the render of the one before it.
  const shown = useRef<string>(undefined);
  const pointed = useRef<string>(undefined); // so the disk is asked once per word, not per mouse move
  const pressed = useRef<{ x: number; y: number }>(undefined);
  const point = (target: string | undefined) => {
    if (target === pointed.current) return;
    pointed.current = target;
    const url = target && whereTo(target, props.root) ? target : undefined;
    if (url === shown.current) return;
    shown.current = url;
    setHover(url);
    renderer.setMousePointer(url ? "pointer" : "default");
  };
  useEffect(
    () => () => void (shown.current && renderer.setMousePointer("default")),
    [renderer],
  ); // a reply that goes away under the mouse
  return (
    <markdown
      ref={ref}
      content={props.text}
      streaming={props.streaming}
      syntaxStyle={props.syntaxStyle}
      conceal
      inlineHook={inlineHook}
      renderBlock={renderBlock}
      onMouseMove={(e) => point(ref.current?.targetAt(e.x, e.y))}
      onMouseOut={() => {
        point(undefined);
        pressed.current = undefined; // released elsewhere, it would open a later click
      }}
      onMouseDown={(e) => {
        pressed.current =
          e.button === MouseButton.LEFT ? { x: e.x, y: e.y } : undefined;
      }}
      onMouseUp={(e) => {
        // OpenTUI can keep the press of a Ctrl+click for itself, to extend a selection.
        const from = pressed.current ?? (e.modifiers.ctrl ? e : undefined);
        pressed.current = undefined;
        // One cell is not a drag, as in Clickable.
        if (!from || Math.abs(e.x - from.x) > 1 || e.y !== from.y) return;
        const target = ref.current?.targetAt(e.x, e.y);
        const url = target && whereTo(target, props.root);
        if (url) openUrl(url);
      }}
    />
  );
}

/** How a subagent stands now, and its color: for its card and its row in /tasks. */
export function taskState(
  t: Thread,
  now: number,
  g: GlyphSet,
  theme: AppTheme,
): [string, string | undefined] {
  const s = t.task?.status;
  return s === "running" && t.status === "waiting"
    ? [`${g.waiting} waiting for approval`, theme.status.warning]
    : s === "queued"
      ? [
          `${g.idle} ${t.task!.waitingFor ? queueText[t.task!.waitingFor] : "queued"}`,
          theme.text.muted,
        ]
      : s === "running"
        ? [
            `${g.running} running ${clock(now - (t.turnStartedAt ?? now))}`,
            theme.text.accent,
          ]
        : s === "done"
          ? [`${g.done} done`, theme.status.success]
          : s === "failed"
            ? [`${g.error} failed`, theme.status.error]
            : s === "interrupted"
              ? [
                  `${g.rejected} interrupted: habi stopped`,
                  theme.status.warning,
                ]
              : [`${g.rejected} cancelled`, undefined];
}
