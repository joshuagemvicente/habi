// Every state change of the app, as one pure function: no React, no timers, no agent (spec section 7).
import { permissionModes, type AgentEvent } from "../agents/types";
import type { Action, AppState, FocusPane, Message, Thread } from "./types";

const focusOrder: FocusPane[] = ["prompt", "sidebar", "transcript"];

export function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case "route":
      return { ...state, route: action.route };
    case "focus":
      return { ...state, focus: action.pane };
    case "focus-cycle": {
      const n = focusOrder.length;
      return { ...state, focus: focusOrder[(focusOrder.indexOf(state.focus) + action.dir + n) % n]! };
    }
    case "thread-select":
      return { ...update(state, action.threadId, (t) => ({ ...t, unread: false })), activeThreadId: action.threadId };
    case "project-add":
      return { ...state, projects: [...state.projects, action.project] };
    case "thread-create": {
      const thread: Thread = {
        id: action.id,
        title: "New thread",
        agentId: action.agentId,
        projectId: action.projectId,
        status: "idle",
        messages: [],
        approval: null,
        unread: false,
        turnStartedAt: null,
        permission: state.settings.defaultPermission,
        plan: state.settings.defaultPlan,
      };
      return { ...state, threads: [...state.threads, thread], activeThreadId: thread.id, focus: "prompt", route: { name: "main" } };
    }
    case "permission-cycle":
      return update(state, action.threadId, (t) => {
        const at = permissionModes.findIndex((m) => m.id === t.permission);
        return { ...t, permission: permissionModes[(at + 1) % permissionModes.length]!.id };
      });
    case "plan-toggle":
      return update(state, action.threadId, (t) => ({ ...t, plan: !t.plan }));
    case "user-message":
      return update(state, action.threadId, (t) => {
        if (!action.text.trim() || t.status === "running" || t.status === "waiting") return t;
        return {
          ...t,
          // A new thread is named after its first prompt (spec section 4).
          title: t.messages.length === 0 ? action.text.slice(0, 40) : t.title,
          status: "running",
          turnStartedAt: action.at,
          messages: [...t.messages, { role: "user", text: action.text, at: action.at }],
        };
      });
    case "settings":
      return { ...state, settings: action.settings };
    case "approval-resolved":
      return update(state, action.threadId, (t) => ({ ...t, approval: null, status: t.status === "waiting" ? "running" : t.status }));
    case "agent-events": {
      const next = update(state, action.threadId, (t) => action.events.reduce((t, e) => applyEvent(t, e, action.at), t));
      if (action.threadId === state.activeThreadId) return next;
      return update(next, action.threadId, (t) => ({ ...t, unread: true }));
    }
  }
}

function update(state: AppState, threadId: string, change: (t: Thread) => Thread): AppState {
  return { ...state, threads: state.threads.map((t) => (t.id === threadId ? change(t) : t)) };
}

/** Applies one agent event to a thread (the rules in spec section 7). */
function applyEvent(t: Thread, event: AgentEvent, at: number): Thread {
  const last = t.messages.at(-1);
  switch (event.type) {
    case "text":
      if (last?.role === "agent" && last.streaming) return withLast(t, { ...last, text: last.text + event.delta });
      return add(t, at, { role: "agent", text: event.delta, streaming: true, at });
    case "thought":
      if (last?.role === "thought" && last.streaming) return withLast(t, { ...last, text: last.text + event.delta });
      return add(t, at, { role: "thought", text: event.delta, streaming: true, at, ms: null });
    case "image":
      return add(t, at, { role: "image", image: event.image });
    case "tool-call": {
      const i = t.messages.findIndex((m) => m.role === "tool" && m.call.id === event.call.id);
      if (i === -1) return add(t, at, { role: "tool", call: event.call });
      return { ...t, messages: t.messages.with(i, { role: "tool", call: event.call }) };
    }
    case "plan": {
      // The plan is sent whole each time: replace this turn's plan, if it has one.
      const turnStart = t.messages.findLastIndex((m) => m.role === "user");
      const i = t.messages.findLastIndex((m) => m.role === "plan");
      if (i > turnStart) return { ...t, messages: t.messages.with(i, { role: "plan", entries: event.entries }) };
      return add(t, at, { role: "plan", entries: event.entries });
    }
    case "approval-request":
      return { ...t, messages: endStreaming(t.messages, at), approval: event.request, status: "waiting" };
    case "done":
      return endTurn(t, at, event.reason, []);
    case "error":
      return endTurn(t, at, "error", [{ role: "error", text: event.message }]);
  }
}

const withLast = (t: Thread, m: Message): Thread => ({ ...t, messages: t.messages.with(-1, m) });

/** Adds a message after ending the one that streams. */
const add = (t: Thread, at: number, m: Message): Thread => ({ ...t, messages: [...endStreaming(t.messages, at), m] });

/** A streaming reply or thought ends when anything else arrives; a thought then gets its duration. */
function endStreaming(messages: Message[], at: number): Message[] {
  const last = messages.at(-1);
  if (last?.role === "agent" && last.streaming) return messages.with(-1, { ...last, streaming: false });
  if (last?.role === "thought" && last.streaming) return messages.with(-1, { ...last, streaming: false, ms: at - last.at });
  return messages;
}

/** Ends the turn. Tool calls still pending or running become failed, so no spinner outlives the turn (from T3 Code). */
function endTurn(t: Thread, at: number, reason: "end" | "cancelled" | "error", extra: Message[]): Thread {
  const settled = endStreaming(t.messages, at).map((m): Message =>
    m.role === "tool" && (m.call.status === "pending" || m.call.status === "running") ? { ...m, call: { ...m.call, status: "failed" } } : m,
  );
  const footer: Message = { role: "turn-end", reason, ms: at - (t.turnStartedAt ?? at) };
  return {
    ...t,
    messages: [...settled, ...extra, footer],
    status: reason === "error" ? "error" : "idle",
    approval: null,
    turnStartedAt: null,
  };
}
