// The app's data shapes. Every file imports these from here, so they are defined only once.
import type { Settings } from "./settings";
import type { AgentEvent, AgentId, AgentImage, ApprovalRequest, PermissionMode, PlanEntry, ToolCall } from "../agents/types";

/** A folder on disk that agents work in. */
export type Project = { id: string; name: string; path: string };

// No message id: messages are append-only, so the array index is a stable React key.
export type Message =
  | { role: "user"; text: string; at: number } // at: Date.now() when added (E-01)
  | { role: "thought"; text: string; streaming: boolean; at: number; ms: number | null } // ms: thinking time, null while streaming
  | { role: "agent"; text: string; streaming: boolean; at: number }
  | { role: "tool"; call: ToolCall }
  | { role: "image"; image: AgentImage }
  | { role: "plan"; entries: PlanEntry[] } // the agent's latest plan in this turn
  | { role: "error"; text: string }
  | { role: "turn-end"; reason: "end" | "cancelled" | "error"; ms: number }; // the turn footer

export type ThreadStatus = "idle" | "running" | "waiting" | "error"; // waiting = approval pending

export type Thread = {
  id: string;
  title: string;
  agentId: AgentId;
  projectId: string;
  status: ThreadStatus;
  messages: Message[];
  approval: ApprovalRequest | null;
  unread: boolean; // got events while it was not the active thread
  turnStartedAt: number | null; // set when a prompt is sent, cleared when the turn ends (E-02)
  permission: PermissionMode; // new threads start "supervised"
  plan: boolean; // plan mode: the agent proposes and changes no files (Ctrl+O)
};

/** Which pane of the main screen receives the keyboard. */
export type FocusPane = "sidebar" | "transcript" | "prompt";

// TODO: [phase 1] the other routes of spec section 4 (diff, help, group-name, move-thread).
export type Route = { name: "main" } | { name: "new-thread" } | { name: "settings" };

export type AppState = {
  projects: Project[];
  threads: Thread[];
  activeThreadId: string | null;
  route: Route;
  focus: FocusPane;
  settings: Settings;
};

// Every state change is one action; state/reducer.ts applies it (spec section 7).
// TODO: [phase 1] groups, filter and notice actions arrive with steps 5 and 6.
export type Action =
  | { type: "route"; route: Route }
  | { type: "focus"; pane: FocusPane }
  | { type: "focus-cycle"; dir: 1 | -1 }
  | { type: "thread-select"; threadId: string }
  | { type: "project-add"; project: Project }
  | { type: "thread-create"; id: string; projectId: string; agentId: AgentId } // id made by the caller, the reducer stays pure
  | { type: "permission-cycle"; threadId: string }
  | { type: "plan-toggle"; threadId: string }
  | { type: "user-message"; threadId: string; text: string; at: number } // also sets status "running", the title and turnStartedAt
  | { type: "approval-resolved"; threadId: string }
  | { type: "settings"; settings: Settings } // the store also saves them to the file
  | { type: "agent-events"; threadId: string; events: AgentEvent[]; at: number }; // at: when the batch arrived, for durations
