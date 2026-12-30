import type { BoxRenderable, ScrollBoxRenderable } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSyntaxStyle } from "../hooks/useSyntaxStyle";
import { useGlyphs, useTheme } from "../hooks/useTheme";
import {
  changeRows,
  gitViews,
  threadFiles,
  type GitFileDiff,
  type GitReview,
  type GitView,
} from "../workspace/gitdiff";
import {
  blocksOf,
  type Block,
  type Decision,
  type Done,
  type Reviews,
} from "../workspace/review";
import type { Thread } from "../state/types";
import { textStyle } from "../theme";
import { Clickable } from "./Clickable";
import { SidePanel } from "./SidePanel";

export type GitDiffLoader = (
  root: string,
  view?: GitView,
  compare?: string,
) => Promise<GitReview | "not-repo">;

// "review": what the agents changed and the user has not accepted yet
// "thread": of all changes, the files that this thread changed
type PaneView = GitView | "review" | "thread";
const allViews: { id: PaneView; label: string }[] = [
  { id: "review", label: "To review" },
  gitViews[0]!,
  { id: "thread", label: "This thread" },
  ...gitViews.slice(1),
];

/** The rows a block takes: git's "no newline" remark has none. */
const rowsOf = (b: Block) => b.lines.filter((l) => l[0] !== "\\").length;

/**
 * Ctrl+G (SPEC-phase2 step 27): the changes in the thread's whole checkout at the right side, each file whole.
 * v V pick the view, b what commits are compared with, [ ] pick the file, n p jump to the next or previous change,
 * r reads git again, ↑↓ scroll. To review: a x accept or reject the block, A X the file, u takes the last one back.
 * refresh: a value that changes when a turn ends or an edit is approved, so git is read again.
 */
export function GitDiffPane(props: {
  cwd: string; // the checkout's root
  agentCwd: string; // the thread's own folder in it, as its agent writes it
  thread: Thread;
  error?: string; // the checkout is not there: nothing else is read in its place
  compare?: string;
  onPickCompare?: () => void;
  load: GitDiffLoader;
  reviews?: Reviews; // none: there is no "To review"
  /** A decision that was made, or taken back. */
  onReviewed?: (done: Done, undone: boolean) => void;
  refresh: string;
  width: number;
  onResize?: (columns: number) => void; // its left edge is dragged there
  onResized?: (columns: number) => void; // and released
  focused: boolean;
  onFocus: () => void;
}) {
  const theme = useTheme();
  const g = useGlyphs();
  const syntaxStyle = useSyntaxStyle();
  const [read, setRead] = useState<{
    of: string; // the checkout and the view that were read: another one's files are never shown
    files: GitFileDiff[] | "not-repo" | string; // string: why git failed
    note?: string;
  } | null>(null);
  const [picked, setView] = useState<PaneView>("review");
  const [sel, setSel] = useState<{
    at: number; // the file, by its path as long as that is there: the agent can change others meanwhile
    path?: string;
    n: number; // the block in it, by its text in the same way
    text?: string;
  }>({ at: 0, n: 0 });
  const [working, setWorking] = useState(false);
  const [asking, setAsking] = useState(""); // the path of the file to reject, until y
  const [said, setSaid] = useState<{ text: string; undo?: boolean } | null>(
    null,
  );
  const drawn = useRef<BoxRenderable>(null);
  const [reads, setReads] = useState(0); // r adds one
  const scroll = useRef<ScrollBoxRenderable>(null);
  const list = useRef<ScrollBoxRenderable>(null);
  const { cwd, agentCwd, thread, load, refresh, compare, error } = props;
  const { reviews } = props;
  const checkout = thread.workspaceId ?? "";
  const views = reviews ? allViews : allViews.slice(1);
  const view = picked === "review" && !reviews ? "all" : picked;
  const wanted = view === "thread" ? "all" : view;
  const against = view === "committed" ? compare : undefined;
  const of = `${wanted} ${cwd}`;
  const nowOf = useRef(of);
  nowOf.current = of;
  useEffect(() => {
    if (error) return;
    let live = true;
    (wanted === "review"
      ? reviews!.pending(checkout, cwd)
      : load(cwd, wanted, against)
    ).then(
      (next) =>
        live &&
        setRead({ of, ...(next === "not-repo" ? { files: next } : next) }),
      (e: unknown) =>
        live &&
        setRead({ of, files: e instanceof Error ? e.message : String(e) }),
    );
    return () => void (live = false);
  }, [cwd, load, refresh, reads, wanted, against, error, reviews, checkout]);
  useEffect(() => (setAsking(""), setSaid(null)), [of]);
  const files = read?.of === of ? read.files : null;
  // Not on every message: git is read again when a tool call or a turn ends, and that is when the files can differ.
  const shown = useMemo(
    () =>
      !Array.isArray(files)
        ? []
        : view === "thread"
          ? threadFiles(files, thread, cwd, agentCwd)
          : files,
    [files, view, thread.id, cwd, agentCwd],
  );
  const cut =
    view === "thread" && Array.isArray(files) && files.some((f) => f.more);
  const same = shown.findIndex((f) => f.path === sel.path);
  const at = same >= 0 ? same : Math.min(sel.at, Math.max(0, shown.length - 1));
  const file = shown[at];
  const blocks = useMemo(
    () => (view === "review" && file && !file.note ? blocksOf(file.diff) : []),
    [view, file],
  );
  const texts = blocks.map((b) => b.lines.join("\n"));
  const moved = texts[sel.n] === sel.text ? -1 : texts.indexOf(sel.text ?? "");
  const n =
    same < 0 && sel.path !== undefined
      ? 0
      : moved >= 0
        ? moved
        : Math.max(0, Math.min(sel.n, blocks.length - 1));
  const block = blocks[n];
  const text = texts[n];
  useEffect(() => {
    if (file) setSel({ at, path: file.path, n, text });
  }, [at, file?.path, n, text]);
  const go = (to: number, block = 0) =>
    setSel({ at: to, path: shown[to]?.path, n: block });
  useEffect(() => list.current?.scrollChildIntoView(`git-file-${at}`), [at]);
  const top = Math.max(0, (block?.row ?? 0) - 2); // two rows of context above the change
  const show = () => void (scroll.current && (scroll.current.scrollTop = top));
  useEffect(show, [file?.path, top]);

  /** One at a time. What is there after it is read before the next, so a key never meets a block that is gone. */
  const act = (work: () => Promise<Done | null>, undone = false) => {
    if (working || !reviews) return;
    setWorking(true);
    setAsking("");
    const run = async () => {
      let news: typeof said;
      let done: Done | null = null;
      try {
        done = await work();
        if (done) props.onReviewed?.(done, undone);
        news = !done
          ? { text: "Nothing to undo." }
          : undone
            ? { text: `${done.path} is to be reviewed again.` }
            : {
                text: `${done.decision === "accept" ? "Accepted" : "Rejected"} ${done.path}`,
                undo: true,
              };
      } catch (e) {
        news = { text: e instanceof Error ? e.message : String(e) };
      }
      const next = await reviews
        .pending(checkout, cwd)
        .catch((e: unknown) => ({ files: String(e) }));
      setWorking(false);
      if (nowOf.current !== of) return; // another checkout or view is shown by now
      setSaid(news);
      setRead({ of, ...next });
      if (!done) return; // the selection stays
      if (!undone) return setSel((s) => ({ ...s, text: undefined })); // the next block takes the place
      // The one that came back.
      const path = done.path;
      const its = (list: unknown) =>
        blocksOf(
          (Array.isArray(list) ? (list as GitFileDiff[]) : []).find(
            (f) => f.path === path,
          )?.diff ?? "",
        ).map((b) => b.lines.join("\n"));
      const before = its(shown);
      const back = its(next.files).findIndex((t) => !before.includes(t));
      setSel({ at, path, n: Math.max(0, back) });
    };
    void run();
  };
  const decide = (decision: Decision, whole: boolean, sure = false) => {
    if (!file || file.more || !reviews) return;
    const all = whole || !block;
    // A new file is one block, and rejecting it deletes the file.
    if (decision === "reject" && !sure && (all || /^@@ -0,0 /m.test(file.diff)))
      return setAsking(file.path);
    act(() =>
      reviews.decide(checkout, cwd, file, decision, all ? undefined : n),
    );
  };
  const undo = () => reviews && act(() => reviews.undo(checkout, cwd), true);
  const sure = asking !== "" && asking === file?.path;

  useKeyboard((key) => {
    if (!props.focused) return;
    if (view === "review") {
      const run = (work: () => void) => (key.preventDefault(), work());
      if (sure) {
        setAsking("");
        if (key.name === "y") return run(() => decide("reject", true, true));
        if (key.name === "escape") return key.preventDefault();
      }
      if (!key.ctrl && !key.meta) {
        if (key.name === "a") return run(() => decide("accept", key.shift));
        if (key.name === "x") return run(() => decide("reject", key.shift));
        if (key.name === "u") return run(undo);
        // From the last block to the next file, and back.
        if (key.name === "n")
          return run(() => {
            if (n + 1 < blocks.length) go(at, n + 1);
            else if (at + 1 < shown.length) go(at + 1);
          });
        if (key.name === "p")
          return run(() => {
            if (n > 0) go(at, n - 1);
            else if (at > 0) go(at - 1, Infinity);
          });
      }
    }
    if (key.ctrl || key.meta) return; // Ctrl+B is the sidebar, not b
    const jump = (dir: 1 | -1) => {
      const box = scroll.current;
      if (!box || !file) return;
      const rows = changeRows(file.diff).map((r) => Math.max(0, r - 2)); // two rows of context above the change
      const next =
        dir === 1
          ? rows.find((r) => r > box.scrollTop)
          : rows.findLast((r) => r < box.scrollTop);
      if (next !== undefined) box.scrollTop = next;
    };
    if (key.name === "v") {
      key.preventDefault();
      const step = key.shift ? views.length - 1 : 1;
      const from = views.findIndex((v) => v.id === view);
      setSel({ at: 0, n: 0 });
      return setView(views[(from + step) % views.length]!.id);
    }
    if (key.name === "b" && props.onPickCompare)
      return (key.preventDefault(), props.onPickCompare());
    if (key.name === "r") return (key.preventDefault(), setReads((n) => n + 1));
    if (key.name === "]")
      return (key.preventDefault(), go(Math.min(at + 1, shown.length - 1)));
    if (key.name === "[")
      return (key.preventDefault(), go(Math.max(at - 1, 0)));
    if (key.name === "n") return (key.preventDefault(), jump(1));
    if (key.name === "p") return (key.preventDefault(), jump(-1));
  });

  const message = error
    ? error
    : files === null
      ? "Reading git…"
      : files === "not-repo"
        ? "Not a git repository"
        : typeof files === "string"
          ? `git failed: ${files}`
          : !shown.length
            ? view === "all"
              ? "No changes"
              : view === "thread"
                ? "No uncommitted changes from this thread"
                : view === "review"
                  ? `${(read?.of === of && read.note) || "Nothing to review."} Press v to see all changes.`
                  : `Nothing ${views.find((v) => v.id === view)!.label.toLowerCase()}`
            : null;
  return (
    <SidePanel
      side="right"
      paddingX={1}
      title={`Git diff${shown.length ? ` · ${shown.length} file${shown.length === 1 ? "" : "s"}` : ""}`}
      width={props.width}
      onResize={props.onResize}
      onResized={props.onResized}
      focused={props.focused}
      onFocus={props.onFocus}
    >
      <text
        flexShrink={0}
        wrapMode="none"
        truncate
        attributes={textStyle.muted}
      >
        {[
          `${views.find((v) => v.id === view)!.label} (v)`,
          view === "committed" ? read?.of === of && read.note : undefined,
          view === "thread" ? "not committed" : undefined,
        ]
          .filter(Boolean)
          .join(" · ")}
      </text>
      {view === "thread" && shown.length > 0 && (
        <text flexShrink={0} attributes={textStyle.muted}>
          May include changes from others.
        </text>
      )}
      {cut && (
        <text flexShrink={0} attributes={textStyle.muted}>
          Some untracked files were left out.
        </text>
      )}
      {view === "review" && said && (
        <box flexDirection="row" flexShrink={0}>
          <text flexShrink={1} attributes={textStyle.muted}>
            {said.text}
          </text>
          {said.undo && (
            <Clickable flexShrink={0} marginLeft={2} onClick={undo}>
              <text fg={theme.text.accent}>Undo (u)</text>
            </Clickable>
          )}
        </box>
      )}
      {message ? (
        <text attributes={textStyle.muted}>{message}</text>
      ) : (
        <>
          <scrollbox
            ref={list}
            height={Math.min(shown.length, 6)}
            flexShrink={0}
          >
            {shown.map((f, i) => (
              <text
                key={f.path}
                id={`git-file-${i}`}
                fg={i === at ? theme.text.accent : undefined}
                attributes={i === at ? textStyle.heading : 0}
                onMouseDown={() => go(i)}
              >
                {`${i === at ? g.focus : " "} ${f.path}  `}
                <span attributes={textStyle.muted}>{f.stat}</span>
              </text>
            ))}
          </scrollbox>
          {view === "review" && !file?.more && (
            <box flexDirection="row" flexShrink={0} height={1}>
              {(sure
                ? [
                    ["Undo this whole file?"],
                    ["Yes (y)", () => decide("reject", true, true)],
                    ["No", () => setAsking("")],
                  ]
                : block
                  ? [
                      [`${n + 1} of ${blocks.length}`],
                      ["Accept (a)", () => decide("accept", false)],
                      ["Reject (x)", () => decide("reject", false)],
                    ]
                  : [
                      ["Accept file (A)", () => decide("accept", true)],
                      ["Reject file (X)", () => decide("reject", true)],
                    ]
              ).map(([label, run], i) => (
                <Clickable
                  key={String(label)}
                  flexShrink={0}
                  marginLeft={i ? 2 : 0}
                  onClick={run as (() => void) | undefined}
                >
                  <text
                    fg={run ? theme.text.accent : undefined}
                    attributes={working ? textStyle.muted : 0}
                  >
                    {String(label)}
                  </text>
                </Clickable>
              ))}
            </box>
          )}
          {/* NOTE: no wrap, so one diff line is one row: the box height and the n p rows stay right; a long line is cut. */}
          <scrollbox ref={scroll} flexGrow={1} focused={props.focused}>
            {file?.note && (
              <text attributes={textStyle.muted}>{file.note}</text>
            )}
            {file && !file.note && (
              <box
                ref={drawn}
                height={file.rows}
                flexShrink={0}
                flexDirection="row"
                onSizeChange={() => queueMicrotask(show)} // a longer file can scroll this far only now
                onMouseDown={(e) => {
                  const row = e.y - (drawn.current?.y ?? 0);
                  const hit = blocks.findIndex(
                    (b) => row >= b.row && row < b.row + rowsOf(b),
                  );
                  if (hit >= 0) go(at, hit);
                }}
              >
                {block && (
                  <box
                    width={1}
                    flexShrink={0}
                    marginTop={block.row}
                    height={rowsOf(block)}
                    backgroundColor={theme.text.accent}
                  />
                )}
                <diff
                  flexGrow={1}
                  key={file.path}
                  diff={file.diff}
                  view="unified"
                  wrapMode="none"
                  showLineNumbers
                  filetype={file.path.split(".").pop()}
                  syntaxStyle={syntaxStyle}
                />
              </box>
            )}
          </scrollbox>
        </>
      )}
    </SidePanel>
  );
}
