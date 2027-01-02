import type { TextareaRenderable } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import { TaskStrip } from "../components/TaskStrip";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { agentCatalog } from "../agents/catalog";
import type {
  AgentImage,
  Attachment,
  FormAnswer,
  Limit,
  PermissionMode,
  SlashCommand,
} from "../agents/types";
import { ApprovalBar } from "../components/ApprovalBar";
import {
  Composer,
  promptHistory,
  type Draft,
  type PromptControl,
} from "../components/Composer";
import { GitDiffPane, type GitDiffLoader } from "../components/GitDiffPane";
import { GoalLine } from "../components/GoalLine";
import { ImagePreview } from "../components/ImagePreview";
import { OverlapWarnings } from "../components/OverlapWarnings";
import { QueueList } from "../components/QueueList";
import { Sidebar } from "../components/Sidebar";
import { StatusBar } from "../components/StatusBar";
import { contextPreview } from "../state/usage";
import { Transcript, type TranscriptView } from "../components/Transcript";
import { branchLabel, type Place } from "../workspace/context";
import type { Done, Reviews } from "../workspace/review";
import type { PullRequest } from "../workspace/pulls";
import type { IssueList } from "../workspace/issues";
import type { Density, FollowUp, Thinking } from "../core/settings";
import type { Unsent } from "../core/service-client";
import type { SidebarRow } from "../state/sidebar";
import { openGoal } from "../state/goal";
import { sendingText } from "../state/queue";
import { unsentPrompts } from "../state/tasks";
import { diffStat } from "../state/transcript";
import { useKeymap } from "../hooks/useKeymap";
import { useTheme } from "../hooks/useTheme";
import { rainbowSpans } from "../state/rainbow";
import { COMMAND_COLORS, commandSpans } from "../workspace/skills";
import {
  type Action,
  type AppState,
  type FocusPane,
  type OverlapSummary,
  type Project,
  type SidebarCursor,
  type Thread,
  type Workspace,
  queuedImages,
  type Queued,
} from "../state/types";

// A screen only arranges components. It holds no state: it gets everything through props.
//
// ┌ column ─────────────────────────────────┐
// │ ┌ row ────────────────────────────────┐ │
// │ │ Sidebar │ ┌ column ───────────────┐ │ │
// │ │ (toggle)│ │ Transcript (open)     │ │ │
// │ │         │ │ Composer or approval  │ │ │
// │ │         │ └───────────────────────┘ │ │
// │ └─────────────────────────────────────┘ │
// │ StatusBar (1 row, full width)           │
// └─────────────────────────────────────────┘

const SIDEBAR_WIDTH = 28;
const SIDEBAR_WIDE = 36; // when the conversation keeps the 80 columns of its full form
const SIDEBAR_MIN = 24;
const MAIN_MIN = 40;
/** The sidebar's width: the user's, as far as the conversation keeps its minimum, or else habi's choice. */
const sidebarColumns = (room: number, chosen: number) =>
  chosen
    ? Math.max(SIDEBAR_MIN, Math.min(chosen, room - MAIN_MIN))
    : room - SIDEBAR_WIDE >= 80
      ? SIDEBAR_WIDE
      : SIDEBAR_WIDTH;
const GIT_MIN = 40;
/** The Ctrl+G pane's width: the user's, as far as the conversation keeps its minimum, or else half the terminal. */
const gitPaneWidth = (width: number, chosen: number) =>
  Math.max(
    GIT_MIN,
    chosen ? Math.min(chosen, width - MAIN_MIN) : Math.floor(width / 2),
  );
/** Whether the sidebar still fits beside the main column and an open git pane; if not, the pane hides it first. */
export const sidebarFits = (width: number, diffWidth: number) =>
  width - gitPaneWidth(width, diffWidth) - SIDEBAR_WIDTH >= MAIN_MIN;

export function MainScreen(props: {
  width: number;
  sidebarOpen: boolean;
  sidebarWidth: number; // the setting; 0 = habi chooses
  onSidebarWidth: (columns: number) => void;
  diffWidth: number; // the setting; 0 = half the terminal
  onDiffWidth: (columns: number) => void;
  thinking: Thinking; // SPEC-phase2 step 30c
  reduceMotion: boolean; // SPEC-phase2 step 30d
  density?: Density; // SPEC-phase3 step 28
  inlineImages?: boolean; // false when terminal lacks Kitty graphics and Sixel (SPEC-phase3 step 19)
  kittyKeyboard?: boolean; // false when terminal lacks Kitty keyboard protocol (SPEC-phase3 step 19)
  place: Place; // where the thread works
  onOpenWorkspace: () => void; // /workspace
  onCatchUp: () => void; // /catchup
  onPickCompare?: () => void;
  gitPane?: GitDiffLoader; // set while the Ctrl+G pane is open
  onToggleSidebar: () => void;
  agentOff?: boolean; // the open thread's agent is off
  alert?: string;
  version?: string; // the running habi's, on a new thread
  updateHint?: string; // a newer habi is out: the first hint
  onPickEffort: () => void; // a bare /effort (SPEC-phase2 step 18)
  onResume: () => void; // a bare /resume (SPEC-phase2 step 13)
  onPickTheme: () => void; // a bare /theme: live-preview theme picker
  onOpenHelp?: () => void; // /help
  onOpenSettings?: () => void; // /settings or /config
  onConnect?: () => void; // /connect or /login
  onOpenDiff?: () => void; // /diff
  onToggleLogs?: () => void; // /logs
  onOpenTasks?: () => void; // /tasks
  onOpenSwitch?: (tab?: "all" | "threads" | "projects") => void; // Ctrl+F, /switch, /projects
  limits?: Limit[]; // the agent's, for the status bar
  projects: Project[];
  threads: Thread[];
  activeIndex: number;
  sidebarRows: SidebarRow[];
  sidebarCursor: SidebarCursor;
  sidebarTab: AppState["sidebarTab"];
  sidebarFilter: string | null;
  sidebarMenu: { x: number; y: number } | null;
  queuePick: number | null; // the queued prompt picked with ↑ from an empty prompt
  focus: FocusPane | null; // null: a dialog over the screen has the keys
  drafts: Record<string, Draft>; // thread id → the prompt left in its composer
  unsent?: readonly Unsent[]; // prompts sent from this terminal and not known to be accepted
  onDismissUnsent?: (id: string) => void;
  queue: Queued[]; // the active thread's queued prompts
  sendingNow?: boolean; // Send now was used on the first of them
  overlaps?: OverlapSummary; // its files that other threads changed too
  onSidebarAction: (action: Action) => void;
  onFocus: (pane: FocusPane) => void;
  onCursorDiff: (toolCallId: string | undefined) => void; // the edit under the transcript's block cursor, for F3
  commands: SlashCommand[]; // the thread's agent's / commands + habi's built-in / commands
  agentCommandsPending?: boolean; // true while the agent itself has not reported its / commands yet
  onSlashOpen: (open: boolean) => void;
  onNewThread: () => void;
  onDraftChange: (threadId: string, draft: Draft) => void;
  onStart: () => void; // the user begins a prompt in the active thread
  onSend: (text: string, images?: Attachment[]) => boolean | string;
  onQueue: (text: string, images?: Attachment[]) => boolean | string;
  canSteer: boolean; // the thread's agent can steer a running turn (SPEC-v1 step 13)
  followUp: FollowUp; // the setting: what Enter does while a turn runs
  onSteer: (text: string) => boolean | string;
  onSteerQueued: (index: number) => void;
  onSendNow: (index: number) => void;
  onEditQueued: (index: number) => void;
  onDeleteQueued: (index: number) => void;
  /** threadId: the thread the shown approval belongs to, this thread or one of its children. */
  onRespond: (threadId: string, optionId: string, answer?: FormAnswer) => void;
  onStopTask: (threadId: string) => void; // a running subagent, from the strip
  permission?: PermissionMode; // fitted to the thread's agent; defaults to thread.permission
  showPermission?: boolean; // false when the thread's agent has no permission modes (SPEC-phase3 D3)
  onCyclePermission: () => void;
  onTogglePlan: () => void;
  claude?: boolean; // the thread uses Claude: "ultrathink" and "ultracode" are coloured
  workspaces: Workspace[];
  modelOf: (thread: Thread) => [provider: string, model: string]; // for the sidebar
  model: string; // the thread's model name, shown in the status bar
  onPickModel: () => void;
  onClear: () => void; // a bare /clear: a fresh thread on the same folder and agent (as T3 Code); the old one stays
  pulls?: (cwd: string) => Promise<PullRequest[]>; // the # popup's loader
  issues?: (cwd: string) => Promise<IssueList>; // and its issues, from the trackers that are set up
  files?: (cwd: string) => Promise<string[]>; // the @ popup's loader
  skillNames?: (cwd: string) => Set<string>; // state/skills.ts
  transcriptView?: RefObject<TranscriptView | null>; // the place to come back to after another screen
  reviews?: Reviews;
  onReviewed?: (done: Done, undone: boolean) => void;
  promptControl?: RefObject<PromptControl | null>; // app.tsx: Esc Esc and Ctrl+C clear the prompt
}) {
  const thread = props.threads[props.activeIndex]!;
  const input = useRef<TextareaRenderable>(null);
  const wide = props.width >= 90;
  // The width while the edge is dragged, and until the settings have it.
  const [dragged, setDragged] = useState<number | null>(null);
  useEffect(() => setDragged(null), [props.sidebarWidth]);
  const [gitDragged, setGitDragged] = useState<number | null>(null);
  useEffect(() => setGitDragged(null), [props.diffWidth]);
  const diffWidth = gitDragged ?? props.diffWidth;
  // NOTE: under 90 columns the sidebar replaces the main column while it has focus (spec section 3).
  // On wide terminals, Ctrl+B collapses the sidebar (SPEC-phase2 step 26) and gives its width to main.
  const gitWidth = props.gitPane ? gitPaneWidth(props.width, diffWidth) : 0;
  const showSidebar = wide
    ? props.sidebarOpen &&
      (!props.gitPane || sidebarFits(props.width, diffWidth))
    : props.focus === "sidebar";
  const showMain = wide || props.focus !== "sidebar";
  const sidebarWidth =
    wide && showSidebar
      ? sidebarColumns(props.width - gitWidth, dragged ?? props.sidebarWidth)
      : 0;
  const mainWidth = props.width - sidebarWidth - gitWidth;
  const home = props.projects.find((p) => p.id === thread.projectId);
  const { place } = props;
  const project = home && { ...home, path: place.cwd };
  const cwd = place.error ? undefined : place.cwd; // a folder that is gone: nothing is read in its place
  const { pulls } = props;
  // PERF: the first thread of a project scans the skill folders (about 30 ms); later ones use the cache.
  const { skillNames } = props;
  const skills = useMemo(
    () => (cwd && skillNames ? skillNames(cwd) : undefined),
    [skillNames, cwd],
  );
  const commandNames = useMemo(
    () => props.commands.map((c) => c.name),
    [props.commands],
  );
  const { claude } = props;
  const { mode } = useTheme();
  const spansOf = useMemo(
    () => (text: string) => {
      const commands = commandSpans(text, skills, commandNames, true);
      return [
        ...commands.map((s) => ({ ...s, colors: COMMAND_COLORS[s.kind] })),
        ...(claude ? rainbowSpans(text, mode, commands) : []),
      ];
    },
    [skills, commandNames, claude, mode],
  );
  const { files } = props;
  const loadFiles = useMemo(
    () => (files && cwd ? () => files(cwd) : undefined),
    [files, cwd],
  );
  const loadPulls = useMemo(
    () => (pulls && cwd ? () => pulls(cwd) : undefined),
    [pulls, cwd],
  ); // stable: Composer loads when it changes
  const { issues } = props;
  const loadIssues = useMemo(
    () => (issues && cwd ? () => issues(cwd) : undefined),
    [issues, cwd],
  );
  // Enter does the setting's follow-up, Cmd/Ctrl+Enter the other; an agent that cannot steer always queues.
  const steers = (other: boolean) =>
    props.canSteer && (props.followUp === "steer") !== other;
  // This thread's approval first, then its children's, in a list; the bar shows the first (SPEC-v2 section 7).
  const asking = [
    thread,
    ...props.threads.filter((t) => t.parentId === thread.id),
  ].filter((t) => t.approval);
  const asker = asking[0];
  const approval = asker?.approval ?? null;
  const approvalCall = asker?.messages.find(
    (m) => m.role === "tool" && m.call.id === approval?.toolCallId,
  );
  const from =
    asker && asker !== thread
      ? `${agentCatalog.find((a) => a.id === asker.agentId)?.label ?? asker.agentId} · "${asker.task?.title ?? asker.title}"`
      : "";
  const pick =
    props.queuePick !== null && props.queuePick < props.queue.length
      ? props.queuePick
      : null;
  const [promptImage, setPromptImage] = useState<AgentImage | null>(null);
  const [sentImage, setSentImage] = useState<{
    image: AgentImage;
    x?: number;
  } | null>(null);
  const previewSent = useCallback(
    (image: AgentImage | null, x?: number) =>
      setSentImage(image && { image, x }),
    [],
  );
  const preview = props.focus && (sentImage?.image ?? promptImage); // a dialog hides it
  const openImage = (image: AgentImage) =>
    props.onSidebarAction({ type: "route", route: { name: "image", image } });
  const history = useMemo(
    () => promptHistory(thread.messages, Boolean(thread.parentId)),
    [thread.messages, thread.parentId],
  );
  // One whose thread is gone has no composer of its own: it shows in every thread until it is dealt with.
  const unsent = useMemo(
    () =>
      props.unsent?.filter(
        (u) =>
          u.threadId === thread.id ||
          !props.threads.some((t) => t.id === u.threadId),
      ),
    [props.unsent, props.threads, thread.id],
  );
  const canSteerQueued = props.canSteer && thread.status === "running";
  const editQueued = (i: number) => {
    props.onEditQueued(i); // it comes back through unsent, once it is out of the queue
    props.onSidebarAction({ type: "queue-pick", index: null });
    props.onFocus("prompt");
  };
  // The queue rows from the keyboard: ↑ from an empty prompt picks the last; the picked row takes these keys.
  useKeyboard((key) => {
    if (props.focus !== "prompt" || approval || !props.queue.length) return;
    const to = (index: number | null) => (
      key.preventDefault(),
      props.onSidebarAction({ type: "queue-pick", index })
    );
    if (pick === null)
      return key.name === "up" && !input.current?.plainText && !unsent?.length
        ? to(props.queue.length - 1)
        : undefined;
    if (key.name === "up" || key.name === "k") return to(Math.max(0, pick - 1));
    if (key.name === "down" || key.name === "j")
      return to(pick + 1 < props.queue.length ? pick + 1 : null);
    if (key.name === "return") return (to(null), props.onSendNow(pick));
    if (key.name === "s" && canSteerQueued && !queuedImages(props.queue[pick]!))
      return (key.preventDefault(), props.onSteerQueued(pick));
    if (key.name === "e") return (key.preventDefault(), editQueued(pick));
    if (key.name === "x" || key.name === "delete" || key.name === "backspace")
      return (key.preventDefault(), props.onDeleteQueued(pick));
    if (key.name !== "escape")
      props.onSidebarAction({ type: "queue-pick", index: null }); // any other key goes back to the prompt (Esc: app.tsx)
  });

  const keymap = useKeymap();
  const compactKey = (label: string) =>
    label
      .replace(/^Ctrl\+/, "^")
      .split(",")[0]!
      .trim();
  const kSidebar = compactKey(keymap.displayKeys("threads"));
  const kSwitch = compactKey(keymap.displayKeys("switch"));
  const kNew = compactKey(keymap.displayKeys("new-thread"));
  const kPalette = compactKey(keymap.displayKeys("palette"));
  const kDiff = compactKey(keymap.displayKeys("diff"));
  const kGit = compactKey(keymap.displayKeys("git-diff"));

  // Priority-ordered hints: StatusBar includes only as many whole hints as fit without truncating.
  const hints: string[] =
    props.focus === "diff"
      ? [
          "n p change",
          "[ ] file",
          "v view",
          "r reload",
          `${kGit} close`,
          "? help",
        ]
      : props.focus === "tasks"
        ? ["↑↓ choose", "Enter open", "x stop", "X stop all", "Esc back"]
        : props.focus === "sidebar"
          ? [
              "↑↓ move",
              "/ filter",
              "w needs you",
              "a group",
              "r rename",
              "m move",
              "x del",
              "? help",
            ]
          : props.focus === "transcript"
            ? [
                "[ ] block",
                "Enter fold",
                `${kDiff} diff`,
                `${kSidebar} sidebar`,
                "? help",
              ]
            : pick !== null
              ? [
                  "↑↓ move",
                  "Enter send now",
                  ...(canSteerQueued && !queuedImages(props.queue[pick]!)
                    ? ["s steer"]
                    : []),
                  "e edit",
                  "x del",
                  "Esc back",
                ]
              : approval
                ? ["↑↓ choose", "Enter confirm", "Esc reject", "? help"]
                : wide
                  ? [
                      `${kSwitch} switch`,
                      `${kSidebar} sidebar`,
                      `${kNew} new`,
                      `${kPalette} palette`,
                      "/help",
                    ]
                  : [
                      `${kSwitch} switch`,
                      `${kSidebar} threads`,
                      `${kNew} new`,
                      kPalette,
                      "/help",
                    ];

  const jumpTo = (status: "running" | "waiting") => {
    const matches = props.threads.filter(
      (t) =>
        !t.parentId &&
        (t.status === status ||
          props.threads.some(
            (c) => c.parentId === t.id && c.status === status,
          )),
    );
    if (!matches.length) return;
    const at = matches.findIndex((t) => t.id === thread.id);
    const next = matches[(at + 1) % matches.length]!;
    props.onSidebarAction({ type: "thread-select", threadId: next.id });
    props.onFocus("prompt");
  };

  // Git is read again when a turn ends or a tool call (an approved edit) finishes.
  // An agent without the command takes "/goal …" as plain text.
  const hasGoals =
    props.agentCommandsPending || props.commands.some((c) => c.name === "goal");
  const goal = useMemo(
    () => (hasGoals ? openGoal(thread.messages) : undefined),
    [hasGoals, thread.messages],
  );
  const gitRefresh = `${thread.id}:${thread.status}:${thread.messages.filter((m) => m.role === "tool" && m.call.status === "done").length}`;
  const ctx = contextPreview(thread.usage, mainWidth - 4);

  return (
    <box flexDirection="column" flexGrow={1}>
      <box flexDirection="row" flexGrow={1}>
        {showSidebar && (
          <Sidebar
            rows={props.sidebarRows}
            cursor={props.sidebarCursor}
            tab={props.sidebarTab}
            filter={props.sidebarFilter}
            menu={props.sidebarMenu}
            activeThreadId={thread.id}
            threads={props.threads}
            projects={props.projects}
            workspaces={props.workspaces}
            modelOf={props.modelOf}
            width={wide ? sidebarWidth : undefined}
            columns={wide ? sidebarWidth : props.width}
            focused={props.focus === "sidebar"}
            onFocus={() => props.onFocus("sidebar")}
            onResize={setDragged}
            onResized={(columns) => {
              const width = sidebarColumns(props.width - gitWidth, columns);
              setDragged(width);
              props.onSidebarWidth(width);
            }}
            onAction={props.onSidebarAction}
            onNew={props.onNewThread}
            onSwitch={
              props.onOpenSwitch ? () => props.onOpenSwitch?.("all") : undefined
            }
            density={props.density}
            reduceMotion={props.reduceMotion}
          />
        )}
        {showMain && (
          <box flexDirection="column" flexGrow={1}>
            <Transcript
              version={props.version}
              key={`${thread.id}${thread.summary ? " loading" : ""}`} // loaded: it starts at its end, or where it was left
              thread={thread}
              projectName={project?.name ?? "?"}
              projectPath={project?.path ?? "?"}
              branch={place.workspace ? branchLabel(place.workspace) : ""}
              width={mainWidth - 2}
              focused={props.focus === "transcript"}
              onFocus={() => props.onFocus("transcript")}
              sidebarHidden={wide && !props.sidebarOpen}
              onToggleSidebar={props.onToggleSidebar}
              tasks={props.threads.filter((t) => t.parentId === thread.id)}
              onOpenTask={(threadId) =>
                props.onSidebarAction({ type: "thread-select", threadId })
              }
              onOpenImage={openImage}
              onPreviewImage={previewSent}
              onCursorDiff={props.onCursorDiff}
              parent={props.threads.find((t) => t.id === thread.parentId)}
              onOpenParent={() =>
                thread.parentId &&
                props.onSidebarAction({
                  type: "thread-select",
                  threadId: thread.parentId,
                })
              }
              spansOf={spansOf}
              thinking={props.thinking}
              reduceMotion={props.reduceMotion}
              density={props.density}
              showPermission={props.showPermission}
              inlineImages={props.inlineImages}
              view={props.transcriptView}
            />
            {preview && (
              <box height={0} flexShrink={0}>
                <ImagePreview
                  image={preview}
                  room={mainWidth}
                  mouseX={sentImage?.x && sentImage.x - sidebarWidth}
                  inline={props.inlineImages}
                  onOpen={openImage}
                />
              </box>
            )}
            {goal && (
              <GoalLine
                goal={goal}
                working={
                  thread.status === "running" || thread.status === "waiting"
                }
                width={mainWidth}
              />
            )}
            {asker && approval ? (
              <ApprovalBar
                key={approval.id}
                request={approval}
                from={from}
                more={asking.length - 1}
                width={mainWidth}
                summary={
                  approvalCall?.role === "tool" && approvalCall.call.diff
                    ? diffStat(approvalCall.call.diff)
                    : ""
                }
                focused={props.focus === "prompt"}
                onFocus={() => props.onFocus("prompt")}
                onRespond={(optionId, answer) =>
                  props.onRespond(asker.id, optionId, answer)
                }
              />
            ) : (
              <>
                <OverlapWarnings
                  overlaps={props.overlaps}
                  threads={props.threads}
                  width={mainWidth}
                />
                <QueueList
                  steers={thread.steers?.map((s) => s.text)}
                  tasks={unsentPrompts(thread.task)}
                  items={props.queue}
                  sending={sendingText({
                    thread,
                    threads: props.threads,
                    now: Boolean(props.sendingNow),
                  })}
                  width={mainWidth}
                  picked={pick}
                  onSteer={canSteerQueued ? props.onSteerQueued : undefined}
                  onSendNow={props.onSendNow}
                  onEdit={editQueued}
                  onDelete={props.onDeleteQueued}
                />
                <Composer
                  key={`composer-${thread.id}`} // not thread.id: the Transcript sibling uses that key
                  initialDraft={props.drafts[thread.id] ?? { text: "" }}
                  unsent={unsent}
                  onDismissUnsent={props.onDismissUnsent}
                  busy={
                    thread.status !== "running"
                      ? null
                      : !props.canSteer
                        ? "Enter queues"
                        : props.kittyKeyboard === false
                          ? steers(false)
                            ? "Enter steers · ^X queues"
                            : "Enter queues · ^X steers"
                          : steers(false)
                            ? "Enter steers"
                            : "Enter queues"
                  }
                  busyWithImages={
                    props.canSteer
                      ? "Enter queues · attachments cannot steer"
                      : "Enter queues"
                  }
                  focused={props.focus === "prompt"}
                  onFocus={() => props.onFocus("prompt")}
                  onStart={props.onStart}
                  onDraftChange={(draft) =>
                    props.onDraftChange(thread.id, draft)
                  }
                  inputRef={input}
                  // As T3 Code, habi runs commands itself: a bare /model opens its picker (with no argument the SDK shows
                  // nothing), and /clear starts a fresh thread (the adapter refuses /clear: it would change the session id).
                  onSubmit={(text, other, images) =>
                    !images.length && text.trim() === "/model"
                      ? (props.onPickModel(), true)
                      : !images.length && text.trim() === "/effort"
                        ? (props.onPickEffort(), true)
                        : !images.length && text.trim() === "/resume"
                          ? (props.onResume(), true)
                          : !images.length && text.trim() === "/theme"
                            ? (props.onPickTheme(), true)
                            : !images.length &&
                                text.trim() === "/help" &&
                                props.onOpenHelp
                              ? (props.onOpenHelp(), true)
                              : !images.length &&
                                  (text.trim() === "/settings" ||
                                    text.trim() === "/config") &&
                                  props.onOpenSettings
                                ? (props.onOpenSettings(), true)
                                : !images.length &&
                                    (text.trim() === "/connect" ||
                                      text.trim() === "/login") &&
                                    props.onConnect
                                  ? (props.onConnect(), true)
                                  : !images.length &&
                                      text.trim() === "/diff" &&
                                      props.onOpenDiff
                                    ? (props.onOpenDiff(), true)
                                    : !images.length &&
                                        text.trim() === "/workspace"
                                      ? (props.onOpenWorkspace(), true)
                                      : !images.length &&
                                          text.trim() === "/catchup"
                                        ? (props.onCatchUp(), true)
                                        : !images.length &&
                                            text.trim() === "/tasks" &&
                                            props.onOpenTasks
                                          ? (props.onOpenTasks(), true)
                                          : !images.length &&
                                              text.trim() === "/logs" &&
                                              props.onToggleLogs
                                            ? (props.onToggleLogs(), true)
                                            : !images.length &&
                                                text.trim() === "/switch" &&
                                                props.onOpenSwitch
                                              ? (props.onOpenSwitch("all"),
                                                true)
                                              : !images.length &&
                                                  text.trim() === "/projects" &&
                                                  props.onOpenSwitch
                                                ? (props.onOpenSwitch(
                                                    "projects",
                                                  ),
                                                  true)
                                                : !images.length &&
                                                    text.trim() === "/clear"
                                                  ? (props.onClear(), true)
                                                  : thread.status === "running"
                                                    ? images.length
                                                      ? props.onQueue(
                                                          text,
                                                          images,
                                                        ) // a steer is text only
                                                      : (steers(other)
                                                          ? props.onSteer
                                                          : props.onQueue)(text)
                                                    : props.onSend(text, images)
                  }
                  commands={props.commands}
                  claude={claude}
                  agentCommandsPending={props.agentCommandsPending}
                  agentLabel={
                    agentCatalog.find((a) => a.id === thread.agentId)?.label
                  }
                  onSlashOpen={props.onSlashOpen}
                  loadPulls={loadPulls}
                  loadIssues={loadIssues}
                  loadFiles={loadFiles}
                  skills={skills}
                  context={ctx}
                  history={history}
                  queued={props.queue.length > 0}
                  picking={pick !== null}
                  control={props.promptControl}
                  onPreview={setPromptImage}
                />
              </>
            )}
            <TaskStrip
              tasks={props.threads.filter(
                (t) => t.parentId === (thread.parentId ?? thread.id),
              )}
              activeId={thread.id}
              focused={props.focus === "tasks"}
              onOpen={(threadId) =>
                props.onSidebarAction({ type: "thread-select", threadId })
              }
              onStop={props.onStopTask}
              onLeave={() => props.onFocus("prompt")}
            />
          </box>
        )}
        {props.gitPane && project && (
          <GitDiffPane
            cwd={place.root}
            agentCwd={place.cwd}
            thread={thread}
            error={place.error}
            compare={thread.compareRef}
            onPickCompare={props.onPickCompare}
            load={props.gitPane}
            reviews={place.workspace?.repositoryId ? props.reviews : undefined}
            onReviewed={props.onReviewed}
            refresh={gitRefresh}
            width={gitWidth}
            onResize={setGitDragged}
            onResized={(columns) => {
              const chosen = gitPaneWidth(props.width, columns);
              setGitDragged(chosen);
              props.onDiffWidth(chosen);
              // It took the sidebar's place: the keys do not stay there.
              if (props.focus === "sidebar" && !showSidebar)
                props.onFocus("diff");
            }}
            focused={props.focus === "diff"}
            onFocus={() => props.onFocus("diff")}
          />
        )}
      </box>
      <StatusBar
        hints={props.updateHint ? [props.updateHint, ...hints] : hints}
        running={props.threads.filter((t) => t.status === "running").length}
        waiting={props.threads.filter((t) => t.status === "waiting").length}
        width={props.width}
        permission={props.permission ?? thread.permission}
        showPermission={props.showPermission}
        plan={thread.plan}
        onCyclePermission={props.onCyclePermission}
        onTogglePlan={props.onTogglePlan}
        model={props.model}
        onPickModel={props.onPickModel}
        onJumpRunning={() => jumpTo("running")}
        onJumpWaiting={() =>
          props.threads.filter((t) => t.status === "waiting").length > 1
            ? props.onSidebarAction({
                type: "route",
                route: { name: "waiting" },
              })
            : jumpTo("waiting")
        }
        agentOff={props.agentOff}
        alert={props.alert}
        usage={thread.usage}
        limits={props.limits}
      />
    </box>
  );
}
