// Every key likha has, as the help screen (F1) lists it. The handlers are still in app.tsx and the
// components (see the HACK in app.tsx): when a key changes there, change its row here.

export type KeyHint = { scope: string; keys: string; label: string };

export const keyHelp: KeyHint[] = [
  { scope: "Global", keys: "Ctrl+N", label: "new thread" },
  { scope: "Global", keys: "Ctrl+B", label: "go to the threads" },
  { scope: "Global", keys: "Tab, Shift+Tab", label: "next, previous pane" },
  { scope: "Global", keys: "Esc", label: "back to the prompt; close a screen" },
  { scope: "Global", keys: "F1", label: "this help" },
  { scope: "Global", keys: "F2", label: "settings" },
  { scope: "Global", keys: "F3", label: "diff of the edit at the cursor, waiting for approval, or the latest" },
  { scope: "Global", keys: "F12", label: "logs" },
  { scope: "Global", keys: "Ctrl+C", label: "quit" },
  { scope: "Prompt", keys: "Enter", label: "send; while the agent works, steer or queue it (F2 › Threads › Follow-up)" },
  { scope: "Prompt", keys: "⌘/^Enter", label: "while the agent works: the other of steer and queue (kitty keyboard terminals)" },
  { scope: "Prompt", keys: "Shift+Enter, Ctrl+J", label: "new line" },
  { scope: "Prompt", keys: "Ctrl+P", label: "permission mode" },
  { scope: "Prompt", keys: "Ctrl+O", label: "plan mode" },
  { scope: "Prompt", keys: "Ctrl+L", label: "the thread's model (listed after its first turn)" },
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
  { scope: "Threads", keys: "x", label: "delete a thread or group" },
  { scope: "Threads", keys: "right-click", label: "a row's menu: rename, move, delete (↑↓ Enter, Esc closes)" },
  { scope: "Transcript", keys: "[ ]", label: "previous, next block" },
  { scope: "Transcript", keys: "Enter, Space", label: "fold, unfold the block" },
  { scope: "Approval", keys: "↑ ↓, j k", label: "choose" },
  { scope: "Approval", keys: "Enter", label: "answer" },
  { scope: "Approval", keys: "Esc", label: "reject" },
];
