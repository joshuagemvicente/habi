# likha Phase 1 spec: TUI foundations

Written 2026-12-15 against Bun, `@opentui/core` 0.9.17 and `@opentui/react` 0.9.17.

Phase 1 was redefined. It no longer talks to a real agent. It builds the whole UI against a mock
harness, so later phases only swap the mock for real ones. The phases in `docs/PLAN.md` follow
unchanged, each moved up by one: 2 one real agent over ACP, 3 real approvals and cancel, 4 many
harnesses, 5 worktrees and SQLite, 6 diffs from `git diff`, 7 native adapters.

**Verified** below means: read in the installed type files under `node_modules/@opentui`.
**Unverified** means: not confirmed there, check when you build that step. Each one is also tagged
`WARN:` so it shows up in a todo search.

Annotation tags (LazyVim todo-comments, see `CLAUDE.md`) are used in this spec and in the code:
`TODO:` planned work, `FIX:` known bug, `HACK:` temporary shortcut, `WARN:` unverified or risky,
`PERF:` performance, `NOTE:` explanation, `TEST:` test to add.

## 1. Goal and non-goals

Goal: a complete, keyboard-driven likha UI that runs on fake data. You can pick a thread, send a
prompt, watch a streamed markdown reply with tool calls, approve or reject an edit, cancel a turn,
open a diff, create a thread and read the key help, at any terminal size from 80x24 up.

Non-goals for Phase 1:

- No real agents, no ACP client, no spawned processes.
- No git worktrees, no `git diff` (the mock supplies a diff string).
- No SQLite. State is in memory and resets on restart.
- No adding, renaming or deleting projects or threads, except "new thread". Projects are seed data.
- No split view of two threads side by side (open question 1).
- No nested groups: groups are one level deep. Nesting later only adds `parentId` to `Group`.
- No mouse-specific features, no light theme, no user-editable key bindings, no command palette,
  no search, no animated spinner.
- No new dependencies.

## 2. Files

`.tsx` only where the file contains JSX. Agent code lives in `src/agents/` (PLAN.md's "harness" layer).
`components/Pane.tsx` (bordered, titled box with the focus style) and `hooks/useTheme.ts` (colours for
the terminal's dark or light mode) already exist and are reused by every pane.

```text#src/
index.tsx                 start the renderer, create the mock harness, render <App>
app.tsx                   <AppProvider>, route switch, the one global key handler, size guard
app.test.tsx              UI tests through testRender (section 10)
theme.ts                  colour tokens, glyphs, createSyntaxStyle()
keys.ts                   the keymap as data: one source for the status bar hints and the help screen
state/types.ts            Project, Thread, Message, Route, FocusPane, AppState, Action
state/seed.ts             initial projects and threads shown on start
state/reducer.ts          pure reducer(state, action): all state changes
state/reducer.test.ts     reducer tests, no UI
state/sidebar.ts          sidebarRows(): groups + threads flattened into the rows the sidebar draws
state/sidebar.test.ts     sidebar row tests
state/store.tsx           AppProvider, useAppState(), useActions(): the side effects (send, cancel, respond, quit)
agents/types.ts          Harness and HarnessEvent: the only thing the UI knows about agents
agents/buffer.ts         bufferEvents(): merges text deltas, flushes every ~30 ms
agents/buffer.test.ts    buffer tests
agents/mock.ts           createMockHarness(): scripted fake agent
agents/mock.test.ts      mock tests
components/Sidebar.tsx    hand-built list of group headers and threads
components/Transcript.tsx scrolling message list of one thread
components/MessageView.tsx one message: user text, agent markdown, tool call row or error
components/Composer.tsx   multi-line prompt
components/ApprovalBar.tsx approval choice, shown in place of the composer
components/StatusBar.tsx  bottom line: name, key hints, running and waiting counts
screens/MainScreen.tsx    sidebar + transcript + composer or approval bar
screens/NewThreadScreen.tsx pick project and harness
screens/DiffScreen.tsx    full-screen diff of one tool call
screens/HelpScreen.tsx    full keymap
screens/GroupNameScreen.tsx name a new group or rename one
screens/MoveThreadScreen.tsx pick the group a thread moves to
```

From PLAN.md: `agents/` and `state/` (except `store.tsx`) contain no React. Only `index.tsx` and
tests import `agents/mock.ts`; everything else imports `agents/types.ts`.

## 3. Layout

Three regions: sidebar (threads), main (transcript above, prompt below), status bar (last row).
The focused pane has a heavy border and `▸` in its title. The others have a thin border.

120x32:

```text#src/screens/MainScreen.tsx at 120x32
┌─ Threads ──────────────────┐┌─ add dark mode · mock · webshop · ◐ running ───────────────────────────────────────────┐
│ ▾ ui work (2)              ││ › add a dark mode toggle to the settings page                                          │
│   ◐ add dark mode          ││                                                                                        │
│     webshop · mock         ││ I'll add the toggle in three steps:                                                    │
│   ○ tidy readme •          ││                                                                                        │
│     likha · mock           ││ 1. Add a `theme` field to the settings store                                           │
│ ▸ auth (3)  ◆1             ││ 2. Render the toggle on the settings page                                              │
│ ▾ Ungrouped (1)            ││ 3. Persist the choice                                                                  │
│   ○ bump deps              ││                                                                                        │
│     api · mock             ││ ✓ read  src/settings/page.tsx                                                          │
│                            ││ ◐ edit  src/settings/page.tsx  +12 −3                                                  │
│                            ││                                                                                        │
│                            ││ Editing the page now▍                                                                  │
│                            ││                                                                                        │
  ⋮  (12 more rows like the one above)
│                            ││                                                                                        │
│                            │└────────────────────────────────────────────────────────────────────────────────────────┘
│                            │┏━ ▸ Prompt ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
│                            │┃ Ask the agent…                                                                         ┃
└────────────────────────────┘┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
 likha │ Tab pane · ^N/^P thread · ^T new · ^D diff · Esc cancel · F1 help · ^C quit         ◐ 1 running · ◆ 1 waiting 
```

80x24, the minimum. The sidebar is hidden:

```text#src/screens/MainScreen.tsx at 80x24
┌─ add dark mode · mock · webshop · ◐ running ─────────────────────────────────┐
│ › add a dark mode toggle to the settings page                                │
│                                                                              │
│ I'll add the toggle in three steps:                                          │
│                                                                              │
│ 1. Add a `theme` field to the settings store                                 │
│ 2. Render the toggle on the settings page                                    │
│ 3. Persist the choice                                                        │
│                                                                              │
│ ✓ read  src/settings/page.tsx                                                │
│ ◐ edit  src/settings/page.tsx  +12 −3                                        │
│                                                                              │
│ Editing the page now▍                                                        │
│                                                                              │
  ⋮  (4 more rows like the one above)
│                                                                              │
└──────────────────────────────────────────────────────────────────────────────┘
┏━ ▸ Prompt ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
┃ Ask the agent…                                                               ┃
┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
 likha │ ^B threads · ^T new · Esc cancel · F1 help · ^C quit        ◐ 1 · ◆ 1 
```

When the active thread waits for an approval, the approval bar replaces the composer:

```text#src/components/ApprovalBar.tsx
┏━ ▸ ◆ Approval needed ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
┃ edit  src/auth/login.ts  +4 −1                               ^D view diff · Esc reject ┃
┃ ▶ Allow once                                                                           ┃
┃   Always allow                                                                         ┃
┃   Reject                                                                               ┃
┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
```

Sidebar groups: a group is a folder of threads, independent of projects (one group can hold
threads from several projects). `▾` expanded, `▸` collapsed, `(n)` thread count. A collapsed group
still shows `◐n` and `◆n` when threads inside run or wait, so an approval is never hidden.
Threads with no group sit under "Ungrouped", always last, which cannot be renamed or deleted.

Responsive rules:

- Width 90 or more: sidebar shown, 30 columns wide. This keeps today's breakpoint.
- Width under 90: sidebar hidden. When focus moves to the sidebar it takes the full width in place of
  the main pane, and it goes away when focus leaves it. No extra state is needed for this.
- Under 80 columns or 24 rows: only one line, `likha needs 80x24 (now WxH)`. Ctrl+C still quits.
- Transcript takes the spare height. Composer is 3 rows and grows with its text up to 8 rows
  (`minHeight` 1, `maxHeight` 6 on the textarea, verified options). Status bar is always 1 row.
- Status bar hints shorten under 90 columns: the counts stay, the hints are cut from the right.
- Sizes come from `useTerminalDimensions()` (verified), read once in `app.tsx`.

## 4. Routes

OpenTUI has no router. The route is a value in state and `app.tsx` switches on it.

```ts#src/state/types.ts
export type Route =
  | { name: "main" }                                         // sidebar + active thread; empty state when no thread
  | { name: "new-thread" }                                   // choose project and harness
  | { name: "diff"; threadId: string; toolCallId: string }   // diff of one tool call
  | { name: "help" }                                         // keymap
  | { name: "group-name"; groupId: string | null }           // null = create a group, else rename it
  | { name: "move-thread"; threadId: string };               // pick a group for the thread
```

- `main`: the screen in section 3. With no active thread the transcript shows "No thread. Ctrl+T starts one."
- `new-thread`: two lists side by side, project and harness. Enter creates the thread, makes it
  active, goes to `main` with the composer focused. The title is "New thread" until the first
  prompt, then the first 40 characters of that prompt.
- `diff`: a `tab-select` with Unified and Split above the diff. Opens for the latest tool call
  that has a diff in the active thread.
- `help`: every row of `keys.ts`, grouped by scope, in a scrollbox.
- `group-name`: one `input` (verified element), prefilled when renaming. Enter saves; an empty or
  whitespace-only name is ignored. Esc goes back without saving.
- `move-thread`: a `select` of every group plus "Ungrouped"; the current group is preselected.
  Enter moves the thread and goes back.

There is no history stack. Every route other than `main` goes back to `main`.

## 5. Focus and keys

One owner. `AppState.focus` says which pane of `main` is focused, and only `MainScreen` turns it
into `focused` props. Widgets never focus themselves. The other three screens are mounted one at a
time and each owns its own small field focus while it is on screen.

```ts#src/state/types.ts
export type FocusPane = "sidebar" | "transcript" | "prompt"; // "prompt" is the composer or, when one is pending, the approval bar
```

`app.tsx` has the only global `useKeyboard` (verified hook). Global handlers run before the focused
widget (verified: the `InternalKeyHandler` comment in `core/lib/KeyHandler.d.ts`), so every global
key calls `key.preventDefault()` (verified) to stop the widget also acting. Global keys never use a
bare printable character, so they work while you type. All other keys are the focused widget's
built-in ones. `NewThreadScreen` and `DiffScreen` add a `useKeyboard` for their own rows below,
which is safe because they are mounted only while their route is active.

| Scope | Key | Action |
|---|---|---|
| Everywhere | Ctrl+C | Quit |
| Everywhere | Ctrl+L | Toggle the OpenTUI console overlay |
| Everywhere | F1 | Open help, or close it |
| Everywhere | Esc | Back or cancel, see below |
| Main | Tab / Shift+Tab | Next / previous pane: prompt, sidebar, transcript |
| Main | Ctrl+B | Focus the sidebar |
| Main | Ctrl+N / Ctrl+P | Next / previous thread |
| Main | Ctrl+T | New thread |
| Main | Ctrl+D | Open the diff of the latest edit in this thread |
| Sidebar | ↑ ↓ or k j | Move the cursor; landing on a thread makes it active |
| Sidebar | Enter or Space | Group: collapse / expand. Thread: focus the prompt |
| Sidebar | → / ← | Group: expand / collapse. Thread: ← moves the cursor to its group |
| Sidebar | g | New group |
| Sidebar | r | Rename the group under the cursor (not Ungrouped) |
| Sidebar | m | Move the thread under the cursor to a group |
| Sidebar | x | Delete the group under the cursor; its threads become ungrouped |
| Transcript | ↑ ↓ PgUp PgDn Home End | Scroll (WARN: `scrollbox` has a key handler; exact keys unverified) |
| Composer | Enter | Send. Ignored while the thread is running |
| Composer | Shift+Enter or Ctrl+J | New line |
| Approval bar | ↑ ↓, Enter | Choose and confirm |
| New thread | Tab or ← → | Switch between project list and harness list |
| New thread | ↑ ↓, Enter | Move, create |
| Diff | ← → | Unified / split (`tab-select` defaults, verified) |
| Diff | ↑ ↓ PgUp PgDn | Scroll, through `scrollBy` on the scrollbox ref (verified method) |
| Help | ↑ ↓ | Scroll |

Esc, first rule that matches wins:

1. Route is not `main`: go to `main`.
2. Active thread has a pending approval and the prompt is focused: reject it.
3. Active thread is running and the prompt is focused: cancel the turn.
4. Sidebar or transcript is focused: focus the prompt.
5. Otherwise nothing. Esc never quits.

The sidebar keys `g r m x` are bare letters. That is safe because they only act while the sidebar
has focus, so they can never be typed into the composer. The sidebar handles them in its own
`useKeyboard`, which checks `focused` first; it is a hand-built list, so no widget competes for them.

Ctrl+N / Ctrl+P walk threads in sidebar order, including threads in collapsed groups. Landing on a
thread in a collapsed group expands that group.

Quitting: Ctrl+C from anywhere calls `quit()` in `state/store.tsx`, the single exit path. It calls
`dispose()` on every harness, then `renderer.destroy()`. `index.tsx` keeps `exitOnCtrlC: false`.

Composer keys: the textarea's default is Enter for new line and Meta+Enter for submit (verified in
the bundle). The composer passes `keyBindings` with `{ name: "return", action: "submit" }` and
`{ name: "return", shift: true, action: "newline" }`. Custom bindings are merged with the defaults
(verified); WARN: that the custom one wins on the same key is unverified. Ctrl+J is new line by default
and works in every terminal; Shift+Enter needs a terminal that reports it.

## 6. Components

Components get props and render. Only screens read state through `useAppState()` and `useActions()`.

```tsx#src/components/*.tsx and src/screens/*.tsx (one export per file, file named after it)
export function Sidebar(props: {
  rows: SidebarRow[];          // from sidebarRows(state)
  cursor: SidebarCursor;
  projects: Project[];         // for the "project · harness" second line
  activeThreadId: string | null;
  focused: boolean;
  dispatch: (action: Action) => void; // cursor moves, toggles, and the g/r/m/x routes
}): ReactNode;
export function Transcript(props: { thread: Thread | null; projectName: string; focused: boolean }): ReactNode;
export function MessageView(props: { message: Message; syntaxStyle: SyntaxStyle }): ReactNode;
export function Composer(props: {
  threadId: string;      // the parent uses it as React key, so each thread gets a fresh textarea
  initialDraft: string;
  busy: boolean;         // thread is running: Enter does nothing, title says "Esc to cancel"
  focused: boolean;
  onSubmit: (text: string) => void;
  onDraftChange: (text: string) => void; // called on unmount, saves the draft to the thread
}): ReactNode;
export function ApprovalBar(props: { request: ApprovalRequest; focused: boolean; onRespond: (optionId: string) => void }): ReactNode;
export function StatusBar(props: { hints: KeyHint[]; running: number; waiting: number; width: number }): ReactNode;
export function MainScreen(props: { width: number }): ReactNode;
export function NewThreadScreen(): ReactNode;
export function DiffScreen(props: { threadId: string; toolCallId: string }): ReactNode;
export function HelpScreen(): ReactNode;
export function GroupNameScreen(props: { groupId: string | null }): ReactNode;
export function MoveThreadScreen(props: { threadId: string }): ReactNode;
```

`KeyHint` is the row type of `keys.ts`: `{ scope: string; keys: string; label: string; hint?: boolean }`.

| Component | OpenTUI elements | Notes |
|---|---|---|
| Sidebar | `box`, `scrollbox`, `text` | Hand-built, because `select` cannot draw group headers. One `text` per row: group header (`▾`/`▸`, name, count, `◐n ◆n`) or thread (glyph + title + `•` when unread, then an indented project · harness line). The cursor row gets `theme.selectedBg`. Its own `useKeyboard`, active only while `focused`. WARN: keeping the cursor row in view inside the scrollbox is unverified (look for a `scrollTo` / `scrollChildIntoView`-style method on the ref). |
| Transcript | `box`, `scrollbox`, `text` | `stickyScroll` and `stickyStart="bottom"` as today. Box title: title · harness · project · status word. |
| MessageView | `text`, `markdown` | User: `text` with `›`. Agent: `markdown` with `content`, `streaming` and the required `syntaxStyle` (all verified). Tool call: one `text` row: status glyph, kind, title, `+n −m` when it has a diff. Error: `text` with `✕ Error:`. |
| Composer | `box`, `textarea` | Uncontrolled: `initialValue`, read `ref.plainText`, then `ref.clear()` (all verified). `onSubmit` takes no arguments (verified). |
| ApprovalBar | `box`, `text`, `select` | `showDescription={false}`; options come from the request. |
| StatusBar | `box`, `text` | |
| NewThreadScreen | `box`, two `select` | |
| DiffScreen | `box`, `tab-select`, `scrollbox`, `diff` | `diff` takes `diff`, `view: "unified" \| "split"`, `filetype` (verified). WARN: whether `diff` scrolls by itself is unverified, hence the scrollbox. |
| HelpScreen | `box`, `scrollbox`, `text` | |
| GroupNameScreen | `box`, `input` | |
| MoveThreadScreen | `box`, `select` | |

`code` and `input` are not used: `markdown` renders fenced code itself, and the composer needs several lines.

## 7. State

```ts#src/state/types.ts
import type { ApprovalRequest, HarnessEvent, HarnessId, ToolCall } from "../agents/types";

export type Project = { id: string; name: string; path: string };

/** A folder of threads in the sidebar. Not tied to a project. One level deep. */
export type Group = { id: string; name: string; collapsed: boolean };

/** Where the sidebar cursor is. groupId null = the Ungrouped header. */
export type SidebarCursor =
  | { kind: "group"; groupId: string | null }
  | { kind: "thread"; threadId: string };

export type Message =
  | { role: "user"; text: string }
  | { role: "agent"; text: string; streaming: boolean }
  | { role: "tool"; call: ToolCall }
  | { role: "error"; text: string };
// No message id: messages are append-only, so the array index is a stable React key.

export type ThreadStatus = "idle" | "running" | "waiting" | "error"; // waiting = approval pending

export type Thread = {
  id: string; projectId: string; harnessId: HarnessId; title: string;
  groupId: string | null; // null = Ungrouped; independent of projectId
  status: ThreadStatus;
  messages: Message[];
  approval: ApprovalRequest | null;
  draft: string;
  unread: boolean; // got events while it was not the active thread
};

export type AppState = {
  projects: Project[]; threads: Thread[]; activeThreadId: string | null;
  groups: Group[];          // array order = sidebar order; Ungrouped is implicit and always last
  sidebarCursor: SidebarCursor;
  route: Route;
  focus: FocusPane;
};

export type Action =
  | { type: "route"; route: Route }
  | { type: "focus"; pane: FocusPane }
  | { type: "focus-cycle" | "thread-step"; dir: 1 | -1 }
  | { type: "thread-select"; threadId: string }
  | { type: "thread-create"; id: string; projectId: string; harnessId: HarnessId; groupId: string | null } // id made by the caller, the reducer stays pure
  | { type: "sidebar-move"; dir: 1 | -1 }                  // cursor over visible rows; a thread row becomes active
  | { type: "group-create"; id: string; name: string }
  | { type: "group-rename"; groupId: string; name: string }
  | { type: "group-delete"; groupId: string }              // its threads get groupId null, none are deleted
  | { type: "group-toggle"; groupId: string | null; collapsed?: boolean } // omit collapsed to flip
  | { type: "thread-move"; threadId: string; groupId: string | null }
  | { type: "draft"; threadId: string; text: string }
  | { type: "user-message"; threadId: string; text: string } // also sets status "running" and the title
  | { type: "approval-resolved"; threadId: string }
  | { type: "harness-events"; threadId: string; events: HarnessEvent[] };
```

How `harness-events` changes a thread:

- `text`: append to the last message if it is a streaming agent message, else add one.
- `tool-call`: replace the tool message with the same `call.id`, else add one. Ends the streaming message.
- `approval-request`: set `approval`, status `waiting`.
- `done`: status `idle`, clear `approval`, end the streaming message.
- `error`: add an error message, status `error`, clear `approval`.
- Any event on a thread that is not active sets `unread`. `thread-select` clears it.

Group rules:

- `thread-create` puts the new thread in the group of the sidebar cursor (the cursor's group, or
  the group of the thread under it); Ungrouped if there is none.
- `group-delete` sets `groupId: null` on its threads. If the cursor was on that group it moves to
  the Ungrouped header.
- Collapsing a group that holds the cursor's thread moves the cursor to the group header.
- `thread-step` (Ctrl+N/P) expands the group of the thread it lands on.
- Ungrouped is a header like the others: it collapses, but cannot be renamed, deleted or reordered.
  It is shown even when empty, so there is always somewhere to move a thread to.

```ts#src/state/sidebar.ts
import type { AppState, Group, Thread } from "./types";

export type SidebarRow =
  | { kind: "group"; group: Group | null; count: number; running: number; waiting: number } // null = Ungrouped
  | { kind: "thread"; thread: Thread };

/** Groups in order, then Ungrouped; a collapsed group yields only its header row. No React. */
export function sidebarRows(state: AppState): SidebarRow[];
```

Where state lives: one `useReducer` in `AppProvider`, exposed through two React contexts (state, and
actions that never change identity). Reasons: no dependency, the reducer is a plain function tested
without a renderer, and it is the pattern you already know from web React. The whole tree re-renders
on each change, which is at most once per 30 ms while streaming and is fine at this size. Move to a
store with selectors (zustand) only if a profile shows re-renders cost frames.

```tsx#src/state/store.tsx
export function AppProvider(props: { harnesses: Harness[]; initialState?: AppState; children: ReactNode }): ReactNode;
export function useAppState(): AppState;
export function useActions(): {
  dispatch: (action: Action) => void;
  send: (threadId: string, text: string) => void;       // user-message, then harness.prompt through bufferEvents
  cancel: (threadId: string) => void;
  respond: (threadId: string, optionId: string) => void; // harness.respond, then approval-resolved
  quit: () => void;
};
export function useHarnesses(): Harness[];             // for the new-thread list
export function useSyntaxStyle(): SyntaxStyle;         // created once per renderer, destroyed on unmount
```

`App` takes the same `harnesses` and `initialState` props and passes them on, so tests inject a fast mock.

## 8. Harness

The UI is built against this interface. Phase 2 adds `agents/acp.ts` implementing the same one.

```ts#src/agents/types.ts
export type HarnessId = string; // "mock" in Phase 1; "gemini", "codex", … from Phase 2

export type ToolCall = {
  id: string; title: string; // title e.g. "src/settings/page.tsx"
  kind: "read" | "edit" | "execute" | "other";
  status: "pending" | "running" | "done" | "failed" | "rejected";
  diff?: string; // unified diff text, for kind "edit"
};

export type ApprovalOption = { id: string; label: string; kind: "allow" | "reject" };
export type ApprovalRequest = { id: string; toolCallId: string; title: string; options: ApprovalOption[] };

export type HarnessEvent =
  | { type: "text"; delta: string }
  | { type: "tool-call"; call: ToolCall }               // sent again with the same call.id when its status changes
  | { type: "approval-request"; request: ApprovalRequest }
  | { type: "done"; reason: "end" | "cancelled" }
  | { type: "error"; message: string };                 // ends the turn; no "done" follows

export type PromptRequest = { threadId: string; cwd: string; text: string };

export interface Harness {
  readonly id: HarnessId;
  readonly label: string;
  /** Runs one turn. Emits events, the last one is "done" or "error", then the promise resolves. Never rejects. */
  prompt(request: PromptRequest, emit: (event: HarnessEvent) => void): Promise<void>;
  /** Answers the pending approval request of a thread. */
  respond(threadId: string, requestId: string, optionId: string): void;
  /** Stops the running turn of a thread. The turn then emits { type: "done", reason: "cancelled" }. */
  cancel(threadId: string): void;
  /** Stops everything. Called once from quit(). */
  dispose(): void | Promise<void>;
}
```

The shape follows ACP as PLAN.md describes it (`session/prompt`, `session/request_permission`,
`session/cancel`). The ACP SDK is not installed, so WARN: the field mapping is unverified until Phase 2.

Buffered streaming:

```ts#src/agents/buffer.ts
/** Collects events and hands them over in batches. Neighbouring text deltas are merged into one event. */
export function bufferEvents(
  flush: (events: HarnessEvent[]) => void,
  ms = 30,
): { push: (event: HarnessEvent) => void; stop: () => void };
```

The first `push` starts a `setTimeout(ms)`; when it fires the batch goes to `flush` in the order
received. `approval-request`, `done` and `error` flush at once, so the end of a turn never waits.
`stop()` clears the timer and flushes the rest; `quit()` calls it. `store.send` makes one buffer per
turn, and its `flush` dispatches one `harness-events` action.

The mock:

```ts#src/agents/mock.ts
export function createMockHarness(options?: { id?: HarnessId; label?: string; tickMs?: number }): Harness;
```

It emits one event every `tickMs` (default 20; tests pass 1). The script depends on the prompt text,
so manual runs and tests are repeatable:

| Prompt contains | Script |
|---|---|
| `edit` | Text, a `read` tool call (running, then done), an `edit` tool call with a diff (pending), an approval request with Allow once / Always allow / Reject. Then it waits for `respond`. Allow: tool call done, a closing sentence, done. Reject: tool call rejected, a closing sentence, done. |
| `fail` | A few words, then `error`. |
| anything else | A markdown reply word by word (a heading, a list, a fenced code block), then done. |

`cancel` clears the thread's timers and emits `done` with reason `cancelled`. `dispose` clears all timers.

## 9. Theme and accessibility

```ts#src/theme.ts
export const theme = {
  text: "#d8d4cc", textDim: "#8a8578",
  border: "#4a463e", borderFocused: "#ffb454", // the likha amber, also the accent
  user: "#ffb454", agent: "#d8d4cc",
  ok: "#8fbf7f", warn: "#e6c15a", error: "#e06c5a",
  selectedBg: "#3a3428",
};
export const glyph = { idle: "○", running: "◐", waiting: "◆", error: "✕", done: "✓", unread: "•", user: "›", focus: "▸" };

export function createSyntaxStyle(owner: CliRenderer): SyntaxStyle; // SyntaxStyle.fromStyles(styles, owner)
```

The look: warm amber on the terminal's own background, thin borders, one heavy amber frame on the
focused pane, no background fills except the selected list row. Components use tokens, never a hex
value. `SyntaxStyle.fromStyles` takes two arguments in the installed types (verified; the README
example passes one). WARN: that the renderer is a valid `owner` is unverified.

Accessibility:

- Focus never relies on colour: the focused pane has a heavy border (`borderStyle="heavy"`,
  verified value) and `▸` in its title.
- Status never relies on colour: each state has its own glyph, and the transcript title also spells
  the word (running, waiting, error).
- Errors and the approval bar start with a word ("Error:", "Approval needed").
- Every action has a key, listed in help (F1). The status bar always shows how to quit and get help.
- The palette is for dark terminals only. A terminal set to wide ambiguous characters draws the
  glyphs two columns wide and misaligns the sidebar. Neither is handled in Phase 1.

## 10. Tests

All with `bun test`. Timing: the mock runs with `tickMs: 1` and tests wait with
`waitForFrame(frame => …)` (verified in `TestRendererSetup`), not fixed sleeps.

No renderer:

- `reducer.test.ts`: each `harness-events` rule in section 7; focus cycle both ways; thread step
  wraps; `thread-create` makes it active; title set from the first prompt; unread set and cleared.
- `buffer.test.ts`: neighbouring text deltas merge; order kept around a tool call; `done` flushes at
  once; `stop()` flushes the rest; nothing flushes after `stop()`.
- `sidebar.test.ts`: groups in order then Ungrouped; collapsed group shows only its header but
  still counts running and waiting threads; a group with threads from two projects lists both.
- `reducer.test.ts` (groups): deleting a group keeps its threads as ungrouped; moving a thread
  changes both groups' counts; a new thread joins the cursor's group; Ctrl+N into a collapsed
  group expands it; renaming to an empty name changes nothing.
- `mock.test.ts`: plain prompt ends with `done`; `edit` waits for `respond`, then allow and reject
  each end as described; `fail` ends with `error`; `cancel` ends with `done` cancelled.

With `testRender`, `mockInput`, `captureCharFrame`, in `app.test.tsx`:

- Prompt + Enter shows `› text` and the streamed reply (replaces today's first test).
- Sidebar visible at 100x24, hidden at 80x24 (replaces today's second test), size message at 60x20.
- Tab moves `▸` to the Threads title, then the transcript title, then back to Prompt.
- Ctrl+N shows the next thread's title in the transcript.
- An `edit` prompt shows "Approval needed"; Enter on "Allow once" shows `✓ edit`; Esc instead shows the rejected row.
- Esc while a reply streams stops it; the title no longer says running.
- Ctrl+T then Enter creates "New thread" with the composer focused.
- Ctrl+D after an approved edit shows the diff screen; F1 shows help with "Ctrl+C"; Esc returns from both.
- Ctrl+J adds a line and does not send.
- In the sidebar: `g`, type a name, Enter shows the new group header; `m` on a thread, pick the
  group, Enter shows the thread under it; Enter on a group header hides its threads.
- Ctrl+C destroys the renderer and calls `dispose` on a spy harness.

## 11. Build steps

Each step ends with `bun test` and `bun check` passing and `bun dev` running.

1. **State.** Add `state/types.ts`, `state/seed.ts`, `state/reducer.ts` with
   its tests. The app is untouched.
2. **Harness.** Add `agents/types.ts`, `buffer.ts`, `mock.ts` with their tests. No UI change.
3. **Wire up.** Add `state/store.tsx`. `app.tsx` keeps today's layout but reads state from the
   provider and sends through the mock harness. Update the two existing tests.
4. **Split and style.** Move the layout into `Sidebar`, `Transcript`, `MessageView`, `StatusBar` and
   `MainScreen`. New `theme.ts` tokens, `keys.ts`, the three-pane focus cycle, Ctrl+N/P/B. Focus tests.
5. **Groups.** Group actions in the reducer and `state/sidebar.ts`, with tests first. Then the
   hand-built `Sidebar` with group headers and its keys, then `GroupNameScreen` and
   `MoveThreadScreen`. Seed data gets two groups and one ungrouped thread.
6. **Rich transcript and composer.** Markdown for agent text, tool call rows, error rows. `Composer`
   with the textarea, drafts per thread, Enter and new-line keys.
7. **Approvals and cancel.** `ApprovalBar`, the Esc rules. Approval and cancel tests.
8. **Routes.** `NewThreadScreen`, `HelpScreen`, `DiffScreen`, Ctrl+T, F1, Ctrl+D. Route tests.
9. **Responsive and finish.** Narrow sidebar rule, size guard, status bar shortening, quit test, then
   walk the checklist below at 80x24 and 120x32.

## 12. Acceptance

- [ ] `bun dev` starts on seed data with the composer focused; `bun test` and `bun check` pass.
- [ ] A prompt streams a markdown reply; the frame updates at most about every 30 ms.
- [ ] Two threads can run at once; the sidebar and status bar show which run and which wait.
- [ ] A prompt with `edit` asks for approval; allow and reject both finish the turn.
- [ ] Esc cancels a running turn; Esc never quits; Ctrl+C quits from every screen and leaves the terminal clean.
- [ ] Groups: create, rename, collapse, delete (threads survive), and move a thread between groups;
      a group can hold threads from different projects; a collapsed group still shows ◐ and ◆ counts.
- [ ] Ctrl+T creates a thread; Ctrl+D shows a diff in unified and split view; F1 lists every key.
- [ ] Every key in the section 5 table works, and the help screen and status bar come from `keys.ts`.
- [ ] Focus is always visible without colour, and exactly one pane has it.
- [ ] Usable at 80x24 and 120x32; smaller shows the size message; resizing never crashes.
- [ ] No file under `components/` or `screens/` imports `agents/mock.ts`; `agents/` and `state/` have no React except `store.tsx`.
- [ ] No new dependency in `package.json`.

## 13. Open questions

1. Split view: Orca's two agents side by side. Is that in Phase 1, or its own later step? The spec
   leaves it out; state already allows it.
2. Groups were decided with defaults: one level deep, and a new thread joins the cursor's group.
   Change either if you want nesting now or new threads always in Ungrouped.
3. Should Phase 1 let you add a project by typing a path, or are seed projects enough until worktrees arrive?
4. Keys: are Ctrl+N/P (thread), Ctrl+T (new), Ctrl+B (sidebar) and Ctrl+D (diff) fine, given that
   Ctrl+N/P/D/B stop working as cursor keys inside the composer?
5. The amber, dark-only palette: keep it, or do you want a different accent or light-terminal support now?
