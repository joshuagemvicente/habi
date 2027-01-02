// The app's data shapes. Every file imports these from here, so they are defined only once.
import type { TerminalCapabilities } from "@opentui/core";
import type { Settings } from "../core/settings";
import type {
  AgentEvent,
  AgentId,
  AgentImage,
  ApprovalRequest,
  Attachment,
  PermissionMode,
  PlanEntry,
  TaskStatus,
  ToolCall,
} from "../agents/types";
export type { TaskStatus };

/** A folder on disk that agents work in. */
export type Project = {
  id: string;
  name: string;
  path: string;
  repositoryId?: string; // set once a thread was launched here with a workspace
  subdir?: string; // the folder inside its checkout; "" or none = the checkout's root
  launch?: { mode: WorkspaceMode; base?: string }; // the last New Thread choices; never a branch or a path
};

export type WorkspaceMode = "current" | "existing" | "new";

/** One git repository on this machine: its common git directory. A second clone is another repository. */
export type Repository = {
  id: string;
  commonDir: string;
  root: string; // a checkout of it, last known
  health: "ok" | "unavailable";
  fetched?: Record<string, number>; // remote → when habi last fetched it
};

/** One folder of files agents work in: a checkout, or a folder without git. Many threads can share it. */
export type Workspace = {
  id: string;
  repositoryId?: string; // none = not a git checkout
  root: string; // canonical
  kind: "primary" | "linked" | "folder";
  owner: "external" | "habi"; // habi: made by the operation below, and only then may habi remove it
  operationId?: string;
  baseRef?: string; // what it was made from; not known for one habi did not make
  baseCommit?: string;
  state: "ready" | "unavailable" | "needs-attention" | "removed";
  error?: string;
  // What git said at observedAt. Git decides, not this record.
  branch?: string | null; // refs/heads/...; null = detached
  head?: string | null; // null = no commit yet
  observedAt?: number;
  changed?: { from: string; to: string }; // someone else switched its branch: the user has to agree before the next edit
};

/** Work the service does on a checkout or a repository. Saved before git runs, so a crash loses no trace of it. */
export type WorkspaceOperation = {
  id: string; // the request's id: the same request again finds this operation
  kind: "start" | "fetch" | "switch" | "remove";
  intent: string; // the request as JSON; another intent with this id is refused
  stage:
    | "reserved"
    | "running"
    | "verifying"
    | "ready"
    | "failed"
    | "cancelled"
    | "needs-attention";
  repositoryId?: string;
  workspaceId?: string;
  threadId?: string;
  path?: string; // the reserved folder
  branch?: string; // the reserved branch, full
  commit?: string;
  cancel?: true; // someone asked for it; the stage says what came of it
  left?: { branch?: true; worktree?: true }; // what it made and left behind
  error?: string;
  at: number;
};
/** A file of a thread's checkout that another thread changed too. */
export type OverlapRow = {
  path: string; // from the checkout's root
  branch?: string; // set: changed in another worktree, on this branch
  threadId?: string; // in the same checkout: the one that changed it, when only one can have
};
export type OverlapSummary = { rows: OverlapRow[]; moreFiles: number };

/** Its git work has ended, one way or another. */
export const operationEnded = (o: WorkspaceOperation) =>
  o.stage !== "reserved" && o.stage !== "running" && o.stage !== "verifying";

/** A folder of threads in the sidebar. Not tied to a project. One level deep. */
export type Group = { id: string; name: string; collapsed: boolean };

/** Where the sidebar cursor is. groupId null = the Ungrouped header. */
export type SidebarCursor =
  | { kind: "group"; groupId: string | null }
  | { kind: "thread"; threadId: string }
  | { kind: "more" }; // the Show more row

// No message id: messages are append-only, so the array index is a stable React key.
export type Message =
  | {
      role: "user";
      id?: string; // the command that sent it: a terminal that lost the answer finds its prompt by this
      text: string;
      at: number;
      steer?: SteerStatus;
      images?: Attachment[];
    } // at: Date.now() when added (E-01); steer: sent into a running turn
  | {
      role: "thought";
      text: string;
      streaming: boolean;
      at: number;
      ms: number | null;
    } // ms: thinking time, null while streaming
  | { role: "agent"; text: string; streaming: boolean; at: number }
  | { role: "tool"; call: ToolCall }
  | { role: "image"; image: AgentImage }
  | { role: "plan"; entries: PlanEntry[] } // the agent's latest plan in this turn
  | { role: "error"; text: string }
  | { role: "notice"; text: string } // e.g. the agent's session could not be resumed
  | { role: "turn-end"; reason: "end" | "cancelled" | "error"; ms: number } // the turn footer
  | { role: "task"; threadId: string }; // a child thread's card, drawn from the child's live state (SPEC-v2 step 9)

/**
 * A steered prompt (SPEC-v1 step 13). claude-agent-acp tells the client nothing when Claude Code reads it, so habi
 * guesses: "read" at the next finished tool call (Claude Code reads steers at tool boundaries) or when the turn ends
 * well; "unread" when the turn is cancelled or fails first. Until then it waits in Thread.steers, above the composer.
 */
export type SteerStatus = "read" | "unread";

export type ThreadStatus = "idle" | "running" | "waiting" | "error"; // waiting = approval pending

/** What a queued run waits for; the engine keeps it current. */
export type QueueReason =
  "folder-busy" | "thread-limit" | "agent-limit" | "service-limit";

/** One prompt a task got. Run 1 is the delegated prompt; a follow-up, or a prompt the user types in the child, adds one. */
export type TaskRun = {
  status: TaskStatus;
  at: number; // when habi accepted it
  prompt?: string; // until the run starts, then it is in the transcript; a run that never started keeps it
};

/** The task a parent thread gave a child thread (SPEC-v2 step 4). state/tasks.ts makes every change to it. */
export type Task = {
  title: string;
  mode: "review" | "edit";
  worktree?: string; // the folder it works in; none = its project's
  status: TaskStatus; // follows the runs
  result?: string; // of run `run`
  run?: number; // the run that status and result are about, counted from 1
  runs?: TaskRun[]; // run n is runs[n - 1]; none in a task that habi 0.3 saved
  waitingFor?: QueueReason; // only while queued
};

/** What the lists show of a thread whose messages are not loaded. Saved with the thread, so a start reads no messages. */
export type ThreadSummary = {
  at?: number; // of the last message that has a time
  promptAt?: number; // of the last prompt
  turnMs?: number; // how long the last ended turn took
  turns: [from: number, to: number][]; // when its turns ran (workspace/overlap.ts)
};

export type Thread = {
  id: string;
  title: string;
  agentId: AgentId;
  projectId: string;
  workspaceId?: string; // where it works; none = not looked up yet (its project's folder)
  subdir?: string; // the folder inside the workspace; none = its root
  compareRef?: string; // the branch its committed changes are reviewed against
  pull?: { number: number; url: string; base?: string }; // the PR the user looked up; its target is not the upstream
  resuming?: boolean; // its turn waits for the agent to open the saved session again; not saved
  waitingCheckout?: boolean; // its next queued prompt starts when the checkout is free; not saved
  groupId: string | null; // null = Ungrouped; independent of projectId
  status: ThreadStatus;
  messages: Message[]; // with a summary: not here yet, or only what came since
  summary?: ThreadSummary; // set while the messages are only in the database (the service) or in the service (a terminal)
  earlier?: number; // in a terminal: how many older messages are still on the way; messages[0] has this seq
  approval: ApprovalRequest | null;
  unread: boolean; // got events while it was not the active thread
  turnStartedAt: number | null; // set when a prompt is sent, cleared when the turn ends (E-02)
  permission: PermissionMode; // new threads start "supervised"
  plan: boolean; // plan mode: the agent proposes and changes no files (Ctrl+O)
  sessionId?: string; // the agent's session for this thread (SPEC-v1 step 4)
  parentId?: string; // a child thread: the thread that delegated its task (SPEC-v2, depth 1)
  task?: Task; // set on a child thread only
  model?: string; // the thread's model id (Ctrl+L, SPEC-v2 step 3); none = the agent's default until a session names it
  // SPEC-phase2 step 25: the sessions of the agents the thread used before, and how many messages each had seen.
  agentSessions?: Record<AgentId, { sessionId?: string; seen: number }>;
  handoffFrom?: number;
  effort?: string; // the reasoning effort id the next turn asks for; none = the agent's default (SPEC-phase2 step 18)
  pinned?: boolean; // first in its group's rows, marked ▴ (SPEC-phase2 step 22)
  usage?: { used: number; size: number; cost?: number }; // the last usage event (SPEC-phase2 step 16); not saved // after a switch: the next prompt hands off messages[handoffFrom..] to the new agent
  steers?: { text: string; at: number }[]; // steered prompts waiting to be read, shown above the composer; not saved
};

/** Which pane of the main screen receives the keyboard. */
export type FocusPane = "sidebar" | "transcript" | "prompt" | "diff" | "tasks"; // diff: the Ctrl+G pane (SPEC-phase2 step 27); tasks: the strip of running subagents

export type Route =
  | { name: "main" }
  | { name: "new-thread"; projectPath?: string }
  | { name: "switch"; tab?: "all" | "threads" | "projects" }
  | { name: "settings" }
  | { name: "help" } // F1: every key
  | { name: "tasks" } // /tasks: every subagent, running and ended
  | { name: "waiting" } // a click on "N waiting": every thread and subagent that needs an approval
  | { name: "palette" } // F5: run any action that has a key (SPEC-phase2 step 23)
  | { name: "diff"; threadId: string; toolCallId: string } // F3: one tool call's diff
  | { name: "image"; image: AgentImage } // an image at full size: a click on it, or o on its block
  | { name: "group-name"; groupId: string | null } // null = create a group, else rename it
  | { name: "move-thread"; threadId: string } // pick a group for the thread
  | { name: "thread-name"; threadId: string }
  | { name: "thread-delete"; threadId: string } // asks first
  | { name: "model-pick"; threadId: string } // Ctrl+L: the thread's model
  | { name: "effort-pick"; threadId: string } // /effort: the thread's reasoning effort (SPEC-phase2 step 18)
  | { name: "session-pick"; threadId: string } // /resume: the agent's earlier sessions of the thread's folder (step 13)
  | { name: "workspace"; threadId?: string; open?: "compare" } // /workspace: the thread's checkout, git context and actions; no thread: all of them
  | { name: "catchup"; threadId: string } // /catchup: where the thread stands, and its branch
  | { name: "theme-pick" }; // /theme: live-preview theme picker (Auto + 10 developer/vibecoder themes)

/** A prompt that waits in a queue: its text, or the text with what goes with it. */
export type Queued = string | { text: string; images: Attachment[] };
export const queuedText = (q: Queued) => (typeof q === "string" ? q : q.text);
export const queuedImages = (q: Queued) =>
  typeof q === "string" ? undefined : q.images;

export type AppState = {
  projects: Project[];
  repositories: Repository[];
  workspaces: Workspace[];
  operations: WorkspaceOperation[]; // running, and the last ended ones; the database keeps them all
  overlapWarnings?: Record<string, OverlapSummary>; // by thread id; from the service, not saved
  threads: Thread[];
  activeThreadId: string | null;
  route: Route;
  focus: FocusPane;
  settings: Settings;
  groups: Group[]; // array order = sidebar order; Ungrouped is implicit and always last
  ungroupedCollapsed: boolean;
  sidebarCursor: SidebarCursor;
  sidebarTab: "all" | "needs-you"; // needs-you: only the threads that wait for the user; not saved
  sidebarShown: number; // how many threads the list has, the ones used last; not saved
  sidebarFilter: string | null; // null = closed; not saved (E-05)
  sidebarMenu: { x: number; y: number } | null; // right-click menu of the cursor row, at a screen cell; not saved (SPEC-v1 step 11)
  queuePick: number | null; // the active thread's queued prompt picked with ↑ from an empty prompt; not saved
  queues: Record<string, Queued[]>; // thread id → prompts that wait for the turn to end (SPEC-v1 step 12); saved in the queue table (feedback.md E2)
  capabilities: TerminalCapabilities | null; // OpenTUI renderer capabilities, client-local and not saved (SPEC-phase3 step 18)
};

// Every state change is one action; state/reducer.ts applies it (spec section 7).
export type Action =
  | { type: "route"; route: Route }
  | { type: "focus"; pane: FocusPane }
  | {
      type: "focus-cycle";
      dir: 1 | -1;
      skipSidebar?: boolean;
      diffPane?: boolean;
      tasks?: boolean;
    }
  | { type: "thread-select"; threadId: string }
  | { type: "project-add"; project: Project }
  // Workspace records, all or none (docs/workspaces.md): adds or replaces by id. thread: a new one, not selected.
  | {
      type: "workspace-put";
      repositories?: Repository[];
      workspaces?: Workspace[];
      operations?: WorkspaceOperation[];
      overlapWarnings?: Record<string, OverlapSummary>; // all of them, in place of the last
      projects?: Project[];
      thread?: Thread;
      attach?: {
        threadId: string;
        workspaceId: string;
        subdir: string;
        move?: true;
      }[]; // move: another folder, so the agent's session ends
    }
  | { type: "checkout-wait"; threadId: string; on: boolean }
  | {
      type: "thread-context";
      threadId: string;
      compareRef?: string;
      pull?: Thread["pull"];
    }
  | {
      type: "thread-create";
      id: string;
      projectId: string;
      agentId: AgentId;
      workspaceId?: string;
      subdir?: string;
      allowed?: PermissionMode[];
    } // id made by the caller, the reducer stays pure; joins the cursor's group
  | { type: "sidebar-move"; dir: number } // cursor over the visible rows, clamped (Home/End pass ±rows); a thread row becomes active
  | { type: "sidebar-cursor"; cursor: SidebarCursor }
  | { type: "sidebar-tab"; tab?: AppState["sidebarTab"] } // none: the other one
  | { type: "sidebar-more" } // Show more
  | { type: "filter"; text: string | null } // null closes the filter
  | { type: "sidebar-menu"; at: { x: number; y: number } | null } // null closes the menu
  | { type: "queue-pick"; index: number | null } // null goes back to the prompt
  | { type: "capabilities"; capabilities: TerminalCapabilities | null } // OpenTUI terminal capability probe result (SPEC-phase3 step 18)
  | { type: "group-create"; id: string; name: string }
  | { type: "group-rename"; groupId: string; name: string }
  | { type: "group-delete"; groupId: string } // its threads become ungrouped, none are deleted
  | { type: "group-toggle"; groupId: string | null; collapsed?: boolean } // omit collapsed to flip; the cursor goes to the header
  | { type: "thread-move"; threadId: string; groupId: string | null } // expands the target group
  | { type: "thread-rename"; threadId: string; title: string }
  | { type: "thread-delete"; threadId: string } // the store cancels a running turn first; the next visible thread becomes active
  | { type: "permission-cycle"; threadId: string; allowed?: PermissionMode[] }
  | { type: "plan-toggle"; threadId: string }
  | {
      type: "thread-agent";
      threadId: string;
      agentId: AgentId;
      model?: string;
      allowed?: PermissionMode[];
      from: string;
      to: string;
    } // from, to: the agents' labels; only while idle
  | { type: "handoff-sent"; threadId: string }
  | { type: "thread-pin"; threadId: string } // toggles the pin
  // SPEC-phase2 step 21: puts back deleted groups and threads (at: the place in their list; queue: the thread's) and
  // moves threads back. It carries only that, so another terminal's changes since then stay: what exists again is
  // left as it is, and a thread that has moved on (no longer in "to") is not moved.
  | {
      type: "undo";
      groups?: { group: Group; at: number }[];
      threads?: { thread: Thread; at: number; queue?: Queued[] }[];
      moves?: { threadId: string; from: string | null; to: string | null }[];
    }
  | { type: "thread-model"; threadId: string; model: string } // the user's pick (Ctrl+L); the next turn uses it
  | { type: "thread-effort"; threadId: string; effort: string } // the user's pick (/effort); the next turn uses it
  | {
      type: "task-start";
      thread: Thread;
      at: number;
      repositories?: Repository[];
      workspaces?: Workspace[];
    } // a child thread from delegate_task (SPEC-v2 step 6), with the records of a worktree that is new to habi; not selected; its card goes in the parent
  | { type: "task-end"; threadId: string; status: TaskStatus; result: string } // the running run ended
  | {
      type: "task-update";
      threadId: string;
      task: Task;
      permission?: PermissionMode;
      plan?: boolean;
    } // the task's runs changed; permission and plan: what a run its parent asked for may do
  | {
      type: "user-message";
      id?: string;
      threadId: string;
      text: string;
      at: number;
      images?: Attachment[];
    } // also sets status "running", the title and turnStartedAt
  | { type: "user-steer"; threadId: string; text: string; at: number } // a prompt the agent took into the running turn; the turn goes on
  | { type: "approval-resolved"; threadId: string }
  | {
      type: "queue-add";
      threadId: string;
      text: string;
      images?: Attachment[];
      front?: boolean;
    } // front: an earlier Send now's prompt goes back first
  | { type: "queue-remove"; threadId: string; index: number; text?: string } // text: the prompt the user saw there; the service refuses another
  | { type: "settings"; settings: Settings } // the store also saves them to the file
  | {
      type: "agent-events";
      threadId: string;
      events: AgentEvent[];
      at: number;
    }; // at: when the batch arrived, for durations
