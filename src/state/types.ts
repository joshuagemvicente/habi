// The app's data shapes. Every file imports these from here, so they are defined only once.
import type { AgentId } from "../agents/types";

export type Message = { role: "user" | "agent"; text: string };

export type Thread = {
  id: string;
  title: string;
  agentId: AgentId;
  messages: Message[];
};

/** Which pane of the main screen receives the keyboard. */
export type FocusPane = "sidebar" | "transcript" | "prompt";
