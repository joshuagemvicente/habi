// The app's data shapes. Every file imports these from here, so they are defined only once.
import type { AgentId, AgentImage, ApprovalRequest, PermissionMode, ToolCall } from "../agents/types";

/** A folder on disk that agents work in. */
export type Project = { id: string; name: string; path: string };

// No message id: messages are append-only, so the array index is a stable React key.
export type Message =
  | { role: "user"; text: string; at: number } // at: Date.now() when added (E-01)
  | { role: "thought"; text: string; streaming: boolean; at: number; ms: number | null } // ms: thinking time, null while streaming
  | { role: "agent"; text: string; streaming: boolean; at: number }
  | { role: "tool"; call: ToolCall }
  | { role: "image"; image: AgentImage }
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
};

/** Which pane of the main screen receives the keyboard. */
export type FocusPane = "sidebar" | "transcript" | "prompt";

// TODO: [phase 1] the other routes of spec section 4 (diff, help, group-name, move-thread, settings).
export type Route = { name: "main" } | { name: "new-thread" };
