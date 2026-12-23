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
export type Project = { id: string; name: string; path: string };

/** A folder of threads in the sidebar. Not tied to a project. One level deep. */
export type Group = { id: string; name: string; collapsed: boolean };

/** Where the sidebar cursor is. groupId null = the Ungrouped header. */
export type SidebarCursor =
  | { kind: "group"; groupId: string | null }
  | { kind: "thread"; threadId: string };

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

export type Thread = {
  id: string;
  title: string;
  agentId: AgentId;
  projectId: string;
  groupId: string | null; // null = Ungrouped; independent of projectId
  status: ThreadStatus;
  messages: Message[];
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
  | { name: "new-thread" }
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
  | { name: "theme-pick" }; // /theme: live-preview theme picker (Auto + 10 developer/vibecoder themes)

export type AppState = {
  projects: Project[];
  threads: Thread[];
  activeThreadId: string | null;
  route: Route;
  focus: FocusPane;
  settings: Settings;
  groups: Group[]; // array order = sidebar order; Ungrouped is implicit and always last
  ungroupedCollapsed: boolean;
  sidebarCursor: SidebarCursor;
  sidebarFilter: string | null; // null = closed; not saved (E-05)
  sidebarMenu: { x: number; y: number } | null; // right-click menu of the cursor row, at a screen cell; not saved (SPEC-v1 step 11)
  queuePick: number | null; // the active thread's queued prompt picked with ↑ from an empty prompt; not saved
  queues: Record<string, string[]>; // thread id → prompts that wait for the turn to end (SPEC-v1 step 12); saved in the queue table (feedback.md E2)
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
  | { type: "thread-create"; id: string; projectId: string; agentId: AgentId } // id made by the caller, the reducer stays pure; joins the cursor's group
  | { type: "sidebar-move"; dir: number } // cursor over the visible rows, clamped (Home/End pass ±rows); a thread row becomes active
  | { type: "sidebar-cursor"; cursor: SidebarCursor }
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
      threads?: { thread: Thread; at: number; queue?: string[] }[];
      moves?: { threadId: string; from: string | null; to: string | null }[];
    }
  | { type: "thread-model"; threadId: string; model: string } // the user's pick (Ctrl+L); the next turn uses it
  | { type: "thread-effort"; threadId: string; effort: string } // the user's pick (/effort); the next turn uses it
  | { type: "task-start"; thread: Thread; at: number } // a child thread from delegate_task (SPEC-v2 step 6); not selected; its card goes in the parent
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
  | { type: "queue-add"; threadId: string; text: string; front?: boolean } // front: an earlier Send now's prompt goes back first
  | { type: "queue-remove"; threadId: string; index: number; text?: string } // text: the prompt the user saw there; the service refuses another
  | { type: "settings"; settings: Settings } // the store also saves them to the file
  | {
      type: "agent-events";
      threadId: string;
      events: AgentEvent[];
      at: number;
    }; // at: when the batch arrived, for durations
