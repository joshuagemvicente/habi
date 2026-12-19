// Every key likha has, as the help screen (F1) lists it. The handlers are still in app.tsx and the
// components (see the HACK in app.tsx): when a key changes there, change its row here.

// action: the command palette (F5, SPEC-phase2 step 23) can run it; app.tsx maps each id to its handler.
export type PaletteAction = "new-thread" | "threads" | "help" | "settings" | "sign-in" | "diff" | "logs" | "quit" | "permission" | "plan" | "model" | "effort" | "resume";
export type KeyHint = { scope: string; keys: string; label: string; action?: PaletteAction };

export const keyHelp: KeyHint[] = [
  { scope: "Global", keys: "Ctrl+N", label: "new thread", action: "new-thread" },
  { scope: "Global", keys: "Ctrl+B", label: "go to the threads", action: "threads" },
  { scope: "Global", keys: "Tab, Shift+Tab", label: "next, previous pane" },
  { scope: "Global", keys: "Esc", label: "back to the prompt; close a screen" },
  { scope: "Global", keys: "F1", label: "this help", action: "help" },
  { scope: "Global", keys: "F2", label: "settings", action: "settings" },
  { scope: "Global", keys: "F4", label: "sign in to this thread's agent (provider dialog)", action: "sign-in" },
  { scope: "Global", keys: "F3", label: "diff of the edit at the cursor, waiting for approval, or the latest", action: "diff" },
  { scope: "Global", keys: "F12", label: "logs", action: "logs" },
  { scope: "Global", keys: "Ctrl+C", label: "quit", action: "quit" },
  { scope: "Global", keys: "F5", label: "command palette: run any of these" },
  { scope: "Prompt", keys: "Enter", label: "send; while the agent works, steer or queue it (F2 › Threads › Follow-up)" },
  { scope: "Prompt", keys: "⌘/^Enter", label: "while the agent works: the other of steer and queue (kitty keyboard terminals)" },
  { scope: "Prompt", keys: "Shift+Enter, Ctrl+J", label: "new line" },
  { scope: "Prompt", keys: "Ctrl+P", label: "permission mode", action: "permission" },
  { scope: "Prompt", keys: "Ctrl+O", label: "plan mode", action: "plan" },
  { scope: "Prompt", keys: "/ or #", label: "after a space: the agent's commands, or the project's open pull requests" },
  { scope: "Prompt", keys: "Ctrl+V", label: "attach the clipboard's image (macOS); a dropped image file attaches too" },
  { scope: "Prompt", keys: "Ctrl+L", label: "the thread's model (or type /model)", action: "model" },
  { scope: "Prompt", keys: "/effort", label: "the thread's reasoning effort", action: "effort" },
  { scope: "Prompt", keys: "/resume", label: "open an earlier session of the folder, also one from the agent's own CLI", action: "resume" },
  { scope: "Prompt", keys: "Esc", label: "cancel the running turn; in a subagent with nothing running, back to its parent" },
  { scope: "Prompt", keys: "↑ (empty prompt)", label: "pick a queued prompt: ↑↓ move, Enter send now, s steer, e edit, x delete, Esc back" },
  { scope: "Threads", keys: "↑ ↓, j k", label: "move" },
  { scope: "Threads", keys: "Home, End", label: "first, last" },
  { scope: "Threads", keys: "Enter, Space", label: "open a thread; fold a group" },
  { scope: "Threads", keys: "← →", label: "fold, unfold a group" },
  { scope: "Threads", keys: "/", label: "filter the threads" },
  { scope: "Threads", keys: "a", label: "new group" },
  { scope: "Threads", keys: "r", label: "rename a thread or group" },
  { scope: "Threads", keys: "m", label: "move a thread to a group" },
  { scope: "Threads", keys: "p", label: "pin a thread to the top of its group, or unpin it (▴)" },
  { scope: "Threads", keys: "x", label: "delete a thread or group" },
  { scope: "Threads", keys: "right-click", label: "a row's menu: rename, move, pin, delete (↑↓ Enter, Esc closes)" },
  { scope: "Transcript", keys: "[ ]", label: "previous, next block" },
  { scope: "Transcript", keys: "o", label: "open the block's image at full size (or click it); Esc closes" },
  { scope: "Transcript", keys: "Enter, Space", label: "fold, unfold the block" },
  { scope: "Approval", keys: "↑ ↓, j k", label: "choose" },
  { scope: "Approval", keys: "Enter", label: "answer" },
  { scope: "Approval", keys: "Esc", label: "reject" },
];
