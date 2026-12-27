import { useKeyboard } from "@opentui/react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Pane } from "../components/Pane";
import { useGlyphs, useTheme } from "../hooks/useTheme";
import { catchUp } from "../state/catchup";
import { editedPaths } from "../state/edited";
import type { AppState, Thread } from "../state/types";
import { textStyle } from "../theme";
import type {
  CatchUpGit,
  CatchUpLoader,
  Conflicts,
} from "../workspace/conflicts";
import { placeOf } from "../workspace/context";
import { threadFiles } from "../workspace/gitdiff";
import { ago, freshness } from "../workspace/launch";

const LABEL = 14;
const MAX_FILES = 50; // Ctrl+G lists them all

/** /catchup: where a thread stands, from its messages, and its branch, from git (docs/specs/4-catch-up.md). It only reads. */
export function CatchUpScreen(props: {
  state: AppState;
  thread: Thread | undefined; // none: it was deleted
  load: CatchUpLoader;
  gitDiffKey: string;
  width: number;
  inactive: boolean; // a dialog over it has the keys
}) {
  const { state, thread, load } = props;
  const [reads, setReads] = useState(0); // r adds one
  const g = useGlyphs();
  const theme = useTheme();
  // Reads the disk, so not on every streamed word.
  const place = useMemo(
    () => (thread ? placeOf(state, thread) : undefined),
    [
      state.projects,
      state.workspaces,
      thread?.projectId,
      thread?.workspaceId,
      thread?.subdir,
      thread?.task?.worktree,
      reads,
    ],
  );
  const { root = "", cwd, error, workspace } = place ?? {};
  // A worktree made from HEAD starts with that commit as its base: nobody chose it, and nothing new can come from it.
  const madeAt = workspace?.baseCommit;
  const base = [thread?.compareRef, workspace?.baseRef].find(
    (ref) => ref && ref !== "HEAD" && ref !== madeAt,
  );
  const of = JSON.stringify([root, base, madeAt, error]);
  const [read, setRead] = useState<{
    of: string; // what was read: the answer about another checkout or base is never shown
    git: CatchUpGit | string; // string: why git failed
    at: number;
  } | null>(null);
  const [reading, setReading] = useState(false);
  useEffect(() => {
    if (!root || error) return;
    let live = true;
    const done = (git: CatchUpGit | string) => {
      if (!live) return;
      setRead({ of, git, at: Date.now() });
      setReading(false);
    };
    setReading(true);
    load(root, base, madeAt).then(done, (e: unknown) =>
      done(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
      setReading(false); // the next run may have nothing to read
    };
  }, [of, load, reads]);
  useKeyboard((key) => {
    if (props.inactive || key.ctrl || key.meta || key.super) return;
    if (key.name === "r" && !reading) setReads((n) => n + 1);
  });

  const known = read?.of === of ? read : null;
  const git = typeof known?.git === "object" ? known.git : undefined;
  const failed = error ?? (typeof known?.git === "string" ? known.git : null);
  const files = useMemo(() => {
    if (!thread || !root) return [];
    if (!git?.files) return [...editedPaths(thread, root, cwd)].map(rowOf);
    const own = new Set(threadFiles(git.files, thread, root, cwd));
    return [...git.files]
      .sort((a, b) => Number(own.has(b)) - Number(own.has(a)))
      .map((f) =>
        [
          rowOf(f.path),
          own.has(f) && "this thread",
          f.uncommitted && (f.committed ? "partly committed" : "not committed"),
        ]
          .filter(Boolean)
          .join(" · "),
      );
  }, [git, thread?.id, thread?.summary, root, cwd]);

  const room = Math.max(20, props.width - LABEL - 6); // the borders, the padding and the scrollbar
  const summary =
    thread && catchUp(thread, root, state.queues[thread.id]?.length ?? 0);
  // "Did git see everything that a merge would take?"
  const dirty = !git?.files || git.files.some((f) => f.uncommitted);
  const row = (label: string, text: ReactNode, fg?: string) =>
    text && (
      <box flexDirection="row" flexShrink={0}>
        <text width={LABEL} flexShrink={0} attributes={textStyle.muted}>
          {label}
        </text>
        <text flexGrow={1} flexShrink={1} fg={fg}>
          {text}
        </text>
      </box>
    );
  const fetched = state.repositories.find(
    (r) => r.id === workspace?.repositoryId,
  )?.fetched;
  const pull = thread?.pull;
  return (
    <box flexDirection="column" flexGrow={1}>
      <Pane
        title={`Catch up${thread ? ` ${g.sep} ${thread.title}` : ""}`}
        flexGrow={1}
        focused
      >
        <scrollbox flexGrow={1} focused>
          {!summary ? (
            <text attributes={textStyle.muted}>This thread was removed.</text>
          ) : (
            <>
              {row("Stage", clip(summary.stage, room, 3), theme.text.accent)}
              {row(
                "Last message",
                summary.lastMessageAt && ago(summary.lastMessageAt),
              )}
              {row("Goal", clip(summary.goal, room, 2))}
              {row("Last ask", clip(summary.lastAsk, room, 2))}
              {row("Did", summary.did)}
              {row("Last reply", clip(summary.lastReply, room, 8))}
              {row(
                "Last plan",
                summary.plan
                  ?.map(
                    (e) =>
                      `[${e.status === "done" ? "x" : e.status === "running" ? "~" : " "}] ${e.text}`,
                  )
                  .join("\n"),
              )}
              <text> </text>
              {row(
                "Git",
                failed ?? (known ? undefined : "Reading git…"),
                failed ? theme.status.warning : undefined,
              )}
              {git && (
                <>
                  {row(
                    "Branch",
                    `${git.branch}${git.apart ? ` · ${git.apart.ahead} ahead, ${git.apart.behind} behind ${git.base}` : ""}`,
                  )}
                  {row(
                    "Base",
                    git.baseError ??
                      ((git.remote || git.auto) &&
                        [
                          git.base,
                          git.auto && "chosen by Habi",
                          git.remote &&
                            freshness({ fetched: fetched ?? {} }, git.remote),
                          [git.remote && "fetch", git.auto && "change"]
                            .filter(Boolean)
                            .join(" or ") + " it in /workspace",
                        ]
                          .filter(Boolean)
                          .join(" · ")),
                  )}
                  {row("Conflicts", ...conflictRow(git, dirty, theme.status))}
                </>
              )}
              {row(
                git?.files
                  ? git.uncommittedOnly
                    ? "Not committed"
                    : "Files"
                  : "Edited files",
                files.length
                  ? files.slice(0, MAX_FILES).join("\n") +
                      (files.length > MAX_FILES
                        ? `\n… and ${files.length - MAX_FILES} more in ${props.gitDiffKey}`
                        : "")
                  : git?.files && "No changes",
              )}
              {row("", git?.filesError, theme.status.warning)}
              {row(
                "Saved PR",
                pull &&
                  `#${pull.number}${pull.base ? ` · base ${pull.base}` : ""}`,
              )}
            </>
          )}
        </scrollbox>
      </Pane>
      <box
        height={1}
        flexShrink={0}
        backgroundColor={theme.bg.surface}
        paddingLeft={1}
        paddingRight={1}
      >
        <text wrapMode="none" truncate>
          <span fg={theme.text.accent} attributes={textStyle.heading}>
            habi
          </span>
          <span attributes={textStyle.muted}>
            {` │ ↑↓ scroll · r ${reading ? "reading…" : "refresh"} · ${props.gitDiffKey} review changes · Esc close${known ? ` · git read ${ago(known.at)}` : ""}`}
          </span>
        </text>
      </box>
    </box>
  );
}

/** A name can hold a line break. */
const rowOf = (path: string) => path.replace(/[\x00-\x1f\x7f-\x9f]/g, "?");

function conflictRow(
  { conflicts, base }: { conflicts?: Conflicts; base?: string },
  dirty: boolean,
  status: { warning: string; success: string },
): [text?: string, fg?: string] {
  if (!conflicts) return [];
  const scope = dirty ? " · committed changes only" : "";
  if (conflicts === "none")
    return [`No conflicts found with ${base}${scope}`, status.success];
  if ("unavailable" in conflicts) return [conflicts.unavailable];
  const names = conflicts.paths.length
    ? conflicts.paths.map(rowOf)
    : ["Git did not name any files."];
  return [
    [`Conflicts with ${base}${scope}`, ...names].join("\n"),
    status.warning,
  ];
}

/** At most this many rows of the screen, "…" when there was more. */
function clip(text: string | undefined, width: number, rows: number) {
  if (!text) return undefined;
  const out: string[] = [];
  for (const line of text.split("\n").filter((l) => l.trim())) {
    const left = rows - out.reduce((n, l) => n + rowsOf(l, width), 0);
    if (left <= 0) return `${out.join("\n")} …`;
    if (rowsOf(line, width) > left)
      return [...out, `${line.slice(0, left * width - 2).trimEnd()} …`].join(
        "\n",
      );
    out.push(line);
  }
  return out.join("\n");
}
const rowsOf = (line: string, width: number) =>
  Math.max(1, Math.ceil(line.length / width));
