import { type ScrollBoxRenderable } from "@opentui/core";
import type { ColorSpan } from "../state/rainbow";
import { useKeyboard } from "@opentui/react";
import { homedir } from "node:os";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { agentCatalog, agentLabel } from "../agents/catalog";
import { permissionModes, type AgentImage } from "../agents/types";
import { useSyntaxStyle } from "../hooks/useSyntaxStyle";
import { useGlyphs, useTheme } from "../hooks/useTheme";
import { useKeymap } from "../hooks/useKeymap";
import {
  blockImages,
  clock,
  diffCallId,
  foldedByDefault,
  isFoldable,
  shortenMiddle,
  toolCalls,
  transcriptBlocks,
} from "../state/transcript";
import { taskActive } from "../state/tasks";
import type { Thread } from "../state/types";
import { textStyle } from "../theme";
import { Clickable } from "./Clickable";
import { MessageView } from "./MessageView";
import { Welcome } from "./Welcome";
import { Working } from "./Working";
import type { Density, Thinking } from "../core/settings";

// One thread's conversation as blocks (docs/DESIGN-transcript.md). Folding and the block cursor are
// view state, kept here: the parent keys this component by thread, so they reset on a thread switch. Another screen
// over it (an image, a diff, help) unmounts it too: TranscriptView brings the same thread back to the same place.

/** How many blocks a thread opens with, and how many more each step back shows: a long thread opens as fast as a short one. */
export const SHOWN_BLOCKS = 100;

/** Where the reader was. top: the first block in view and how far below the top edge it starts; null: at the end. */
export type TranscriptView = {
  threadId: string;
  top: { id: string; inset: number } | null;
  folds: Record<number, boolean>;
  cursor: number | null;
};

export function Transcript(props: {
  thread: Thread;
  projectName: string;
  projectPath: string;
  branch?: string; // of its checkout
  version?: string; // the running habi's
  width: number; // inner width
  focused: boolean;
  onFocus: () => void;
  sidebarHidden?: boolean; // wide terminal with collapsed sidebar: show a quiet re-open cue
  onToggleSidebar?: () => void;
  tasks?: Thread[]; // this thread's children, for their cards (SPEC-v2 step 9)
  onOpenTask?: (threadId: string) => void;
  onCursorDiff?: (toolCallId: string | undefined) => void;
  onOpenImage?: (image: AgentImage) => void; // a click on an image, or o on its block: full size
  onPreviewImage?: (image: AgentImage | null, x?: number) => void; // the sent image to show small; x: the mouse's column
  parent?: Thread; // a subagent's thread: the row back to its parent (PLAN-inline-subagents phase 2)
  onOpenParent?: () => void;
  spansOf?: (text: string) => ColorSpan[]; // the coloured words in user messages
  thinking?: Thinking; // "show": thinking blocks start open (SPEC-phase2 step 30c)
  reduceMotion?: boolean;
  density?: Density;
  /** False when the thread's agent has no permission modes (SPEC-phase3 D3). */
  showPermission?: boolean;
  inlineImages?: boolean; // false when terminal lacks Kitty graphics and Sixel (SPEC-phase3 step 19)
  view?: RefObject<TranscriptView | null>;
}) {
  const { thread } = props;
  const syntaxStyle = useSyntaxStyle();
  const theme = useTheme();
  const g = useGlyphs();
  const compact = props.density === "compact";
  const keymap = useKeymap();
  const blocks = useMemo(
    () =>
      thread.summary ? [] : transcriptBlocks(thread.messages, thread.earlier),
    [thread.messages, thread.summary, thread.earlier],
  );
  const left = props.view?.current;
  const before = left?.threadId === thread.id ? left : null; // back from another screen, e.g. an image
  const [folds, setFolds] = useState<Record<number, boolean>>(
    before?.folds ?? {},
  ); // block index → folded, when changed by hand
  const [cursor, setCursor] = useState<number | null>(before?.cursor ?? null); // block index of the block cursor
  // Only the blocks from this index on are in the scrollbox: the last ones, and where the reader was.
  const [first, setFirst] = useState(() =>
    Math.min(
      blocks[Math.max(0, blocks.length - SHOWN_BLOCKS)]?.index ?? 0,
      before?.cursor ?? Infinity,
      before?.top ? Number(before.top.id.slice("block-".length)) : Infinity,
    ),
  );
  const hidden = blocks.findIndex((b) => b.index >= first); // how many blocks that are here wait above
  const shown = hidden > 0 ? blocks.slice(hidden) : blocks;
  const stops = shown.filter((b) => isFoldable(b) || blockImages(b).length > 0); // where [ and ] stop
  const scroll = useRef<ScrollBoxRenderable>(null);
  const held = useRef<{ release: () => void; timer: Timer } | null>(null);
  /** Keeps the block at its place on the screen for a second, while blocks above it get their height. */
  const hold = (id: string) => {
    const box = scroll.current;
    const block = box?.findDescendantById(id);
    if (!box || !block) return;
    held.current?.release();
    clearTimeout(held.current?.timer);
    const release = box.anchor(block);
    held.current = { release, timer: setTimeout(release, 1000) };
  };
  useEffect(() => () => clearTimeout(held.current?.timer), []);
  /** Shows the blocks before the first one, at least back to `to`. The reader's place stays. */
  const showEarlier = (to = Infinity) => {
    if (hidden <= 0) return; // all that is here shows; what is on the way shows when it comes
    hold(`block-${shown[0]!.index}`);
    setFirst(Math.min(blocks[Math.max(0, hidden - SHOWN_BLOCKS)]!.index, to));
  };
  const atTop = useRef(showEarlier);
  atTop.current = showEarlier;
  const scrolls = shown.length > 0;
  useEffect(() => {
    const box = scroll.current;
    if (!box) return;
    const onScroll = () => box.scrollTop <= 0 && atTop.current();
    box.verticalScrollBar.on("change", onScroll);
    return () => void box.verticalScrollBar.off("change", onScroll);
  }, [scrolls]);
  const kept = useRef({ folds, cursor });
  kept.current = { folds, cursor };
  const { view } = props;
  useLayoutEffect(() => {
    const box = scroll.current;
    if (!box || !view) return;
    if (before?.top) {
      const { id, inset } = before.top;
      const block = box.findDescendantById(id);
      if (block)
        box.afterLayout(() => {
          box.scrollBy(block.y - box.viewport.y - inset);
          // Highlighted code gets its height a little later: hold the block in its place meanwhile.
          hold(id);
        });
    }
    return () => {
      const { y, height } = box.viewport;
      const first = box
        .getChildren()
        .find((b) => b.id.startsWith("block-") && b.y + b.height > y);
      const atEnd = box.scrollTop + height >= box.scrollHeight;
      view.current = {
        ...kept.current,
        threadId: thread.id,
        top: atEnd || !first ? null : { id: first.id, inset: first.y - y },
      };
    };
  }, []);
  const live = thread.status === "running" || thread.status === "waiting";
  const now = useNow(live || Boolean(props.tasks?.some(taskActive))); // a card's timer ticks too

  const isFolded = (index: number) => {
    const block = blocks.find((b) => b.index === index)!;
    const shownThought =
      props.thinking === "show" &&
      block.kind === "message" &&
      block.message.role === "thought";
    return folds[index] ?? (shownThought ? false : foldedByDefault(block));
  };
  const toggle = (index: number) =>
    setFolds((f) => ({ ...f, [index]: !isFolded(index) }));
  const move = (dir: 1 | -1) => {
    const at = stops.findIndex((b) => b.index === cursor);
    const next =
      stops[
        at === -1
          ? dir === 1
            ? 0
            : stops.length - 1
          : Math.min(stops.length - 1, Math.max(0, at + dir))
      ];
    if (!next) return;
    if (dir === -1 && at === 0 && hidden > 0) return showEarlier(); // the stop before it may wait above: the next press goes there
    setCursor(next.index);
    // NOTE: scrollChildIntoView keeps the row visible with stickyScroll on, up and down (app.test.tsx, "a short transcript").
    scroll.current?.scrollChildIntoView(`block-${next.index}`);
  };

  // F3 opens the edit under the cursor while the transcript is focused (DESIGN-transcript section 4).
  const cursorBlock = props.focused
    ? blocks.find((b) => b.index === cursor)
    : undefined;
  const cursorDiff =
    cursorBlock &&
    diffCallId(
      cursorBlock.kind === "run"
        ? cursorBlock.calls
        : toolCalls([cursorBlock.message]),
    );
  // A sent image is only "[Image #1]" in the text: the mouse on it, or the block cursor on its message, shows it.
  const [hovered, setHovered] = useState<{
    image: AgentImage;
    x?: number;
  } | null>(null);
  const cursorImage =
    cursorBlock?.kind === "message" && cursorBlock.message.role === "user"
      ? blockImages(cursorBlock)[0]
      : undefined;
  const preview = hovered?.image ?? cursorImage ?? null;
  const { onPreviewImage } = props;
  useEffect(
    () => onPreviewImage?.(preview, hovered?.x),
    [preview, hovered?.x, onPreviewImage],
  );
  useEffect(() => () => onPreviewImage?.(null), [onPreviewImage]);
  const { onCursorDiff } = props;
  useEffect(() => onCursorDiff?.(cursorDiff), [cursorDiff, onCursorDiff]);

  useKeyboard((key) => {
    if (!props.focused) return;
    if (keymap.matches(key, "transcript-next")) return move(1);
    if (keymap.matches(key, "transcript-prev")) return move(-1);
    const block = blocks.find((b) => b.index === cursor);
    if (keymap.matches(key, "transcript-fold") && block && isFoldable(block))
      toggle(block.index);
    const image = block && blockImages(block)[0];
    if (keymap.matches(key, "transcript-open-image") && image)
      props.onOpenImage?.(image);
  });

  const statusBadge =
    thread.status === "running"
      ? {
          text: `${g.running} running ${clock(now - (thread.turnStartedAt ?? now))}`,
          fg: theme.text.accent,
        }
      : thread.status === "waiting"
        ? {
            text: `${g.waiting} waiting ${clock(now - (thread.turnStartedAt ?? now))}`,
            fg: theme.status.warning,
          }
        : thread.status === "error"
          ? { text: `${g.error} error`, fg: theme.status.error }
          : null;

  // The branch takes only the room left over, so a long one never hides the title or the agent.
  const branchRoom =
    props.width -
    Bun.stringWidth(
      `${props.focused ? `${g.focus} ` : ""}${thread.title} ${g.sep} ${agentLabel(thread.agentId)} ${g.sep} ${props.projectName} ${g.sep} `,
    ) -
    (statusBadge ? Bun.stringWidth(statusBadge.text) : 0) -
    (props.sidebarHidden ? 13 : 0) -
    3; // the row's padding
  const branch =
    props.branch && branchRoom >= 8
      ? ` ${g.sep} ${shortenMiddle(props.branch, branchRoom)}`
      : "";

  return (
    <box flexDirection="column" flexGrow={1} onMouseDown={props.onFocus}>
      {/* Open, borderless conversation header with a clean bottom rule */}
      <box
        flexDirection="row"
        flexShrink={0}
        paddingLeft={1}
        paddingRight={1}
        border={["bottom"]}
        borderStyle={props.focused ? "heavy" : "single"}
        customBorderChars={g.borderChars}
        borderColor={
          props.focused ? theme.border.focused : theme.border.default
        }
      >
        <text flexGrow={1} wrapMode="none" truncate paddingRight={1}>
          <span
            fg={props.focused ? theme.text.accent : theme.text.primary}
            attributes={textStyle.heading}
          >
            {props.focused ? `${g.focus} ${thread.title}` : thread.title}
          </span>
          <span
            attributes={textStyle.muted}
          >{` ${g.sep} ${agentLabel(thread.agentId)} ${g.sep} ${props.projectName}${branch}`}</span>
        </text>
        {statusBadge && (
          <text flexShrink={0} fg={statusBadge.fg}>
            {statusBadge.text}
          </text>
        )}
        {props.sidebarHidden && props.onToggleSidebar && (
          <Clickable flexShrink={0} onClick={props.onToggleSidebar}>
            <text attributes={textStyle.muted}>
              {statusBadge ? "  ^B sidebar" : "^B sidebar"}
            </text>
          </Clickable>
        )}
      </box>

      {props.parent && (
        <Clickable
          flexShrink={0}
          paddingLeft={1}
          paddingRight={1}
          marginBottom={1}
          onClick={props.onOpenParent}
        >
          <text fg={theme.text.accent}>
            {`‹ back to ${props.parent.title}`}
            <span attributes={textStyle.muted}>
              {"  Esc when nothing runs"}
            </span>
          </text>
        </Clickable>
      )}

      {thread.summary ? (
        <box flexGrow={1} paddingLeft={1}>
          <text attributes={textStyle.muted}>Loading the conversation…</text>
        </box>
      ) : blocks.length === 0 ? (
        <Welcome
          title={props.projectName}
          subtitle={shortenMiddle(
            props.projectPath.replace(homedir(), "~"),
            Math.max(20, props.width - 6),
          )}
          rows={[
            ...(props.branch
              ? [["branch", props.branch] as [string, string]]
              : []),
            [
              "agent",
              agentCatalog.find((a) => a.id === thread.agentId)?.label ??
                thread.agentId,
            ],
            ...(props.showPermission !== false
              ? [
                  [
                    "mode",
                    `${permissionModes.find((m) => m.id === thread.permission)?.label ?? thread.permission}${thread.plan ? ` ${g.sep} plan` : ""}`,
                  ] as [string, string],
                ]
              : []),
            ...(props.version
              ? [["habi", props.version] as [string, string]]
              : []),
          ]}
          tips={[
            ["/ @ #", "commands, files, pull requests"],
            ["Ctrl+N", "new thread"],
            ["Ctrl+K", "command palette"],
          ]}
        />
      ) : (
        <box flexGrow={1} paddingLeft={1} paddingRight={1}>
          <scrollbox
            ref={scroll}
            flexGrow={1}
            stickyScroll
            stickyStart="bottom"
            focused={props.focused}
          >
            {first > 0 && (
              <Clickable
                id="earlier"
                flexShrink={0}
                onClick={() => showEarlier()}
              >
                <text attributes={textStyle.muted}>
                  {hidden > 0
                    ? `  ${first} earlier messages ${g.sep} scroll up, or click here`
                    : "  Loading earlier messages…"}
                </text>
              </Clickable>
            )}
            {shown.map((block, i) => (
              // Blocks are one empty row apart; consecutive tool rows stack; a new user turn gets a 2-row break.
              <box
                key={block.index}
                id={`block-${block.index}`}
                marginTop={
                  i === 0
                    ? first > 0
                      ? 1
                      : 0
                    : stacks(shown[i - 1]!, block)
                      ? 0
                      : block.kind === "message" &&
                          block.message.role === "user" &&
                          !block.message.steer
                        ? compact
                          ? 1
                          : 2
                        : compact
                          ? 0
                          : 1
                }
              >
                <MessageView
                  block={block}
                  agentId={thread.agentId}
                  root={
                    thread.workspaceId
                      ? props.projectPath
                      : (thread.task?.worktree ?? props.projectPath)
                  }
                  active={live && i === shown.length - 1}
                  width={props.width}
                  folded={isFolded(block.index)}
                  selected={props.focused && cursor === block.index}
                  waitingToolId={thread.approval?.toolCallId ?? null}
                  now={now}
                  reduceMotion={props.reduceMotion}
                  density={props.density}
                  syntaxStyle={syntaxStyle}
                  onToggle={
                    isFoldable(block)
                      ? () => (setCursor(block.index), toggle(block.index))
                      : undefined
                  }
                  task={
                    taskOf(block)
                      ? props.tasks?.find((t) => t.id === taskOf(block))
                      : undefined
                  }
                  isTaskPrompt={Boolean(
                    props.parent &&
                    block.index === 0 &&
                    block.kind === "message" &&
                    block.message.role === "user",
                  )}
                  onOpenTask={
                    taskOf(block)
                      ? () => props.onOpenTask?.(taskOf(block)!)
                      : undefined
                  }
                  onOpenImage={props.onOpenImage}
                  onPreviewImage={(image, x) =>
                    setHovered(image && { image, x })
                  }
                  inlineImages={props.inlineImages}
                  spansOf={props.spansOf}
                />
              </box>
            ))}
            {live && (
              <box marginTop={compact ? 0 : 1}>
                {thread.status === "waiting" ? (
                  <text attributes={textStyle.muted}>
                    {`  ${g.waiting} ${agentLabel(thread.agentId)} ${g.sep} waiting for approval ${g.sep} ${clock(now - (thread.turnStartedAt ?? now))}`}
                  </text>
                ) : (
                  <Working
                    indent="  "
                    label={
                      thread.resuming
                        ? `Resuming session${g.ellipsis}`
                        : agentLabel(thread.agentId)
                    }
                    sep={` ${g.sep} `}
                    since={thread.turnStartedAt ?? now}
                    reduceMotion={Boolean(props.reduceMotion)}
                  />
                )}
              </box>
            )}
          </scrollbox>
        </box>
      )}
    </box>
  );
}

/** A task card's child thread id. */
const taskOf = (block: ReturnType<typeof transcriptBlocks>[number]) =>
  block.kind === "message" && block.message.role === "task"
    ? block.message.threadId
    : undefined;

/** A tool row right after another tool row, or a turn footer, sits without an empty row. */
function stacks(
  prev: ReturnType<typeof transcriptBlocks>[number],
  block: ReturnType<typeof transcriptBlocks>[number],
) {
  const isTool = (b: typeof block) =>
    b.kind === "run" || b.message.role === "tool";
  return isTool(prev) && isTool(block);
}

/** Date.now(), refreshed every second while on; for the turn timer (E-02). */
export function useNow(on: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!on) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [on]);
  return now;
}
