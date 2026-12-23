import { type SyntaxStyle } from "@opentui/core";
import { useRenderer } from "@opentui/react";
import { Clickable } from "./Clickable";
import { agentCatalog } from "../agents/catalog";
import {
  attachmentName,
  isPastedText,
  type AgentImage,
  type ToolCall,
} from "../agents/types";
import { queueText } from "../state/tasks";
import type { Thread } from "../state/types";
import { useGlyphs, useTheme } from "../hooks/useTheme";
import { openable, useOpenUrl } from "../hooks/useOpenUrl";
import { useCallback, useEffect, useRef, useState } from "react";
import type { MarkdownInlineSpan, MarkdownRenderable } from "@opentui/core";
import type { Density } from "../core/settings";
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
import { COMMAND_COLORS, type CommandSpan } from "../workspace/skills";
import { Working } from "./Working";

/** The text with each span in its fixed colours (SPEC-phase2 step 29). */
const colored = (text: string, spans: CommandSpan[]) =>
  spans.length
    ? spans
        .flatMap((s, i) => [
          text.slice(spans[i - 1]?.end ?? 0, s.start),
          <span key={i} {...COMMAND_COLORS[s.kind]}>
            {text.slice(s.start, s.end)}
          </span>,
        ])
        .concat(text.slice(spans.at(-1)!.end))
    : text;

// One transcript block (docs/DESIGN-transcript.md section 3). Every block but your prompt has a
// 2-column gutter, where the block cursor ▶ shows.

const KIND: Record<ToolCall["kind"], string> = {
  read: "read",
  edit: "edit",
  search: "search",
  execute: "run",
  fetch: "fetch",
  other: "other",
};
const DIM = textStyle.muted;

// As T3 Code's steer badge; a steer waiting to be read shows above the composer (QueueList), not here.
const steerLabel = { read: "Steer", unread: "Steer · not read" } as const;

export function MessageView(props: {
  block: Block;
  agentId: string;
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
  inlineImages?: boolean; // false when terminal lacks Kitty graphics and Sixel (SPEC-phase3 step 19)
  spansOf?: (text: string) => CommandSpan[]; // a user message's skill and plugin names (SPEC-phase2 step 29)
}) {
  const theme = useTheme();
  const g = useGlyphs();
  const compact = props.density === "compact";
  const { block, folded } = props;
  const wide = props.width >= 80;
  const row = { ...props, theme, g, wide };

  if (block.kind === "run") {
    const newest = block.calls.at(-1)!;
    const failed = block.calls.filter((c) => c.status === "failed").length;
    const count = ` ${g.sep} ${block.calls.length} calls${failed ? ` ${g.sep} ${failed} failed` : ""}`;
    return (
      <Gutter {...row}>
        {folded ? (
          <ToolRow {...row} call={newest} fold={g.folded} extra={count} />
        ) : (
          block.calls.map((call, i) => (
            <ToolRow
              key={call.id}
              {...row}
              call={call}
              fold={i === 0 ? g.unfolded : ""}
              extra={i === 0 ? count : ""}
            />
          ))
        )}
        <Preview {...row} call={newest} folded />
        {block.calls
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
            {!m.steer && props.isTaskPrompt && (
              <text fg={theme.text.accent}>Task</text>
            )}
            {m.text.trim() && (
              <text fg={theme.text.primary}>
                {colored(m.text, props.spansOf?.(m.text) ?? [])}
              </text>
            )}
            {m.images?.map((image, i) =>
              isPastedText(image) ? (
                <text key={i}>
                  <span fg={theme.text.accent}>{g.paste}</span>{" "}
                  {attachmentName(image)}
                </text>
              ) : (
                <ImageView key={i} {...row} image={image} />
              ),
            )}
          </box>
          <text attributes={DIM}> {timeOfDay(m.at)}</text>
        </box>
      );
    case "thought": {
      // Streaming: folded shows the newest line, open shows it all as it grows (SPEC-phase2 step 30b).
      const body = !folded
        ? m.text
        : m.streaming
          ? tail(m.text, 1).lines.join("")
          : null;
      return (
        <Gutter {...row}>
          {m.streaming ? (
            <Working
              label="Thinking"
              since={m.at}
              reduceMotion={Boolean(props.reduceMotion)}
            />
          ) : (
            <text
              attributes={DIM}
            >{`${folded ? g.folded : g.unfolded} Thought for ${seconds(m.ms ?? 0)}`}</text>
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
            {sym} {props.agentId} {g.sep} {word}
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
  width: number;
  selected: boolean;
  waitingToolId: string | null;
  onToggle?: () => void;
  syntaxStyle: SyntaxStyle;
  onOpenImage?: (image: AgentImage) => void;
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

/** One tool call: fold glyph, status glyph, kind word, target (shortened in the middle), summary. */
function ToolRow(
  props: RowProps & { call: ToolCall; fold: string; extra: string },
) {
  const { call, theme, g, wide } = props;
  const s = status(call, props.waitingToolId, theme, g, wide);
  const stat = call.diff ? diffStat(call.diff) : "";
  const summary =
    [stat, call.summary, s.word].filter(Boolean).join(` ${g.sep} `) +
    props.extra;
  const left = 2 + 2 + 8; // fold, status, kind
  const room = props.width - 2 - 1 - left - summary.length - 2; // gutter, right padding
  return (
    <box flexDirection="row">
      <text flexShrink={0}>
        {props.fold.padEnd(2)}
        <span fg={s.fg}>{s.g}</span> {KIND[call.kind].padEnd(8)}
      </text>
      <text flexGrow={1} fg={theme.text.primary}>
        {shortenMiddle(call.title, Math.max(8, room))}
      </text>
      <text flexShrink={0} attributes={DIM}>
        {"  "}
        {summary}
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

// A link's URL becomes its span's click target. NOTE: terminals send no Cmd in mouse reports (OpenTUI's
// MouseEvent has shift, alt and ctrl only), so Ctrl+click opens a link; a plain click stays a block select.
// Only the link under the mouse is underlined (the theme underlines every link), and the pointer becomes a hand
// in terminals that support it. A link that does not open (mailto:) is never underlined.
const linkTargets =
  (hover: string | undefined) => (spans: MarkdownInlineSpan[]) =>
    spans.map((s) => {
      if (!s.link) return s;
      const url = s.link.url;
      const rest = (s.attributes ?? 0) & ~textStyle.link;
      if (!openable(url)) return { ...s, attributes: rest };
      return {
        ...s,
        target: url,
        attributes: url === hover ? rest | textStyle.link : rest,
      };
    });

function Reply(props: {
  text: string;
  streaming: boolean;
  syntaxStyle: SyntaxStyle;
}) {
  const ref = useRef<MarkdownRenderable>(null);
  const openUrl = useOpenUrl();
  const renderer = useRenderer();
  const [hover, setHover] = useState<string>();
  const inlineHook = useCallback(linkTargets(hover), [hover]);
  // A ref, not the state: a mouse event can come before the render of the one before it.
  const shown = useRef<string>(undefined);
  const point = (url: string | undefined) => {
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
      onMouseMove={(e) => point(ref.current?.targetAt(e.x, e.y))}
      onMouseOut={() => point(undefined)}
      onMouseUp={(e) => {
        const url = e.modifiers.ctrl
          ? ref.current?.targetAt(e.x, e.y)
          : undefined;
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
