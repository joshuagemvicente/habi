# likha Phase 1 spec: TUI foundations

Written 2026-12-15, aligned with the code and `docs/PLAN.md` on 2026-12-16. Bun, `@opentui/core`
0.9.17 and `@opentui/react` 0.9.17.

Phase 1 builds the whole likha UI against a mock agent, so later phases only swap the mock for real
ones. It is Phase 1 of 7 in `docs/PLAN.md`: 2 one real agent over ACP, 3 real approvals and cancel,
4 many agents, 5 worktrees and SQLite, 6 diffs from `git diff`, 7 native adapters.

Words used in this spec:

- **Agent**: a coding-agent CLI likha drives (Codex, Claude Code, Gemini CLI, …). PLAN.md also calls
  it a *harness*. In code it is the `Agent` interface in `src/agents/`.
- **Thread**: one conversation with one agent in one project. **Turn**: one prompt and the agent's
  full reply to it. **Approval**: the agent asking before it edits or runs something.
- **Project**: a folder on disk the agent works in. **Group**: a sidebar folder of threads, not tied
  to a project.

**Verified** below means: read in the installed type files under `node_modules/@opentui`.
**Unverified** means: not confirmed there, check when you build that step. Each one is also tagged
`WARN:` so it shows up in a todo search.

Annotation tags (LazyVim todo-comments, see `CLAUDE.md`) are used in this spec and in the code:
`TODO:` planned work, `FIX:` known bug, `HACK:` temporary shortcut, `WARN:` unverified or risky,
`PERF:` performance, `NOTE:` explanation, `TEST:` test to add.

## 1. Goal and non-goals

Goal: a complete, keyboard-driven likha UI that runs on fake data. You can pick a thread, send a
prompt, watch a streamed markdown reply with tool calls, approve or reject an edit, cancel a turn,
open a diff, create a thread and read the key help, at any terminal size from 80x24 up. Every
action works with the keyboard and with the mouse. The keyboard has two modes: standard (the
default) and Vim, chosen in settings.

Non-goals for Phase 1:

- No real agents, no ACP client, no spawned processes.
- No git worktrees, no `git diff` (the mock supplies a diff string).
- No SQLite. Threads and groups are in memory and reset on restart. Only settings are saved, to a
  JSON file (decision 9).
- No renaming or deleting projects or threads. A project is only added by choosing its folder on
  the new-thread screen (decision 2). Projects live in memory until SQLite (Phase 5).
- No split view of two threads side by side (decision 1).
- No nested groups: groups are one level deep. Nesting later only adds `parentId` to `Group`.
- No manual theme toggle (dark and light follow the terminal), no user-editable key bindings (only
  the two key modes), no command palette, no animated spinner. Search is only the sidebar filter (E-05).
- No Vim modal editing (normal and insert mode) inside the composer. Vim mode changes navigation
  only (decision 8). TODO: [later] modal editing in the composer.
- No new dependencies.

## 2. Files

`.tsx` only where the file contains JSX. `✓` marks files that already exist (with the layout and a
fake agent inline in `app.tsx`); the rest are created by the build steps in section 11.

```text#src/
index.tsx               ✓ start the renderer, create the mock agent, render <App>
app.tsx                 ✓ <AppProvider>, route switch, the one global key handler, size guard
app.test.tsx            ✓ UI tests through testRender (section 10)
theme.ts                ✓ dark and light AppTheme, glyphs, createSyntaxStyle()
hooks/useTheme.ts       ✓ ThemeProvider and useTheme(): colours for the terminal's dark or light mode
hooks/useSyntaxStyle.ts ✓ useSyntaxStyle(): syntax colours per theme (moves into store.tsx in step 3)
keys.ts                   both keymaps (standard, vim) as data: one source for key handling, status bar hints and help
state/types.ts          ✓ Project, Thread, Message, Route, FocusPane, AppState, Action
state/seed.ts           ✓ initial projects and threads shown on start
state/projects.ts         resolveFolder(): typed path → absolute folder, or an error; listFolders(): folders inside a typed path
state/projects.test.ts    folder resolving tests
state/transcript.ts     ✓ transcriptBlocks() (tool runs), folding rules, clock, diff preview
state/transcript.test.ts ✓ transcript helper tests
state/reducer.ts          pure reducer(state, action): all state changes
state/reducer.test.ts     reducer tests, no UI
state/sidebar.ts          sidebarRows(): groups + threads flattened into the rows the sidebar draws
state/sidebar.test.ts     sidebar row tests
state/settings.ts         loadSettings() / saveSettings(): ~/.config/likha/settings.json, defaults if missing or invalid
state/settings.test.ts    settings tests
state/store.tsx           AppProvider, useAppState(), useActions(): the side effects (send, cancel, respond, quit)
agents/types.ts         ✓ Agent and AgentEvent: the only thing the UI knows about agents
agents/buffer.ts          bufferEvents(): merges text deltas, flushes every ~30 ms
agents/buffer.test.ts     buffer tests
agents/mock.ts            createMockAgent(): scripted fake agent
agents/mock.test.ts       mock tests
components/Pane.tsx     ✓ bordered, titled box with the focus style; every pane uses it
components/Sidebar.tsx  ✓ hand-built list of group headers and threads
components/Transcript.tsx ✓ scrolling message list of one thread
components/MessageView.tsx ✓ one transcript block: prompt, thinking, reply, tool row, image, error, turn footer (docs/DESIGN-transcript.md)
agents/fixtures/sample.png small image for the mock's `image` script
components/Composer.tsx ✓ multi-line prompt
components/ApprovalBar.tsx ✓ approval choice, shown in place of the composer
components/StatusBar.tsx ✓ bottom line: name, key hints, running and waiting counts
screens/MainScreen.tsx  ✓ sidebar + transcript + composer or approval bar
screens/NewThreadScreen.tsx pick a project, or open a folder by path
screens/DiffScreen.tsx    full-screen diff of one tool call
screens/HelpScreen.tsx    full keymap of the current key mode
screens/SettingsScreen.tsx ✓ sections on the left, options on the right (General, Providers preview, Threads; key mode later)
screens/GroupNameScreen.tsx name a new group or rename one
screens/MoveThreadScreen.tsx pick the group a thread moves to
```

From PLAN.md: `agents/` and `state/` (except `store.tsx`) contain no React. Only `index.tsx` and
tests import `agents/mock.ts`; everything else imports `agents/types.ts`.

## 3. Layout

Three regions: sidebar (threads), main (transcript above, prompt below), status bar (last row).
The focused pane has a heavy border and `▸` in its title. The others have a thin border.

These mockups show the layout only. What the transcript draws inside it (prompt bar, thinking,
tool rows, folding, images) is in `docs/DESIGN-transcript.md`, which replaces the `›` lines below.

120x32:

```text#src/screens/MainScreen.tsx at 120x32
┌─ Threads ──────────────────┐┌─ add dark mode · mock · webshop · ◐ running ───────────────────────────────────────────┐
│ + New thread            ^N ││ › add a dark mode toggle to the settings page                                          │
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
 likha │ ^←→ pane · ^B threads · ^N new · F3 diff · Esc cancel · F1 help · F2 settings      ◐ 1 running · ◆ 1 waiting 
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
 likha │ ^B threads · ^N new · Esc cancel · F1 help · F2 settings    ◐ 1 · ◆ 1 
```

When the active thread waits for an approval, the approval bar replaces the composer:

```text#src/components/ApprovalBar.tsx
┏━ ▸ ◆ Approval needed ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
┃ edit  src/auth/login.ts  +4 −1                               F3 view diff · Esc reject ┃
┃ ▶ Allow once                                                                           ┃
┃   Always allow                                                                         ┃
┃   Reject                                                                               ┃
┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
```

Sidebar groups: a group is a folder of threads, independent of projects (one group can hold
threads from several projects). `▾` expanded, `▸` collapsed, `(n)` thread count. A collapsed group
still shows `◐n` and `◆n` when threads inside run or wait, so an approval is never hidden.
Threads with no group sit under "Ungrouped", always last, which cannot be renamed or deleted.

Status bar items are also mouse targets: click "F1 help", "F2 settings" or a running or waiting
count to open help, settings, or the next running or waiting thread.

Responsive rules:

- Width 90 or more: sidebar shown, 30 columns wide. This keeps today's breakpoint.
- Width under 90: sidebar hidden. When focus moves to the sidebar it takes the full width in place of
  the main pane, and it goes away when focus leaves it. No extra state is needed for this.
- Under 80 columns or 24 rows: only one line, `likha needs 80x24 (now WxH)`. Ctrl+C still quits.
- Transcript takes the spare height. Composer is 3 rows and grows with its text up to 8 rows: the
  Pane height is `rows(text, width) + 2`, capped at 6 text rows. NOTE: not the textarea's
  `minHeight`/`maxHeight` or `virtualLineCount`: the box did not grow with them (checked in tests).
  Status bar is always 1 row.
- Status bar hints shorten under 90 columns: the counts stay, the hints are cut from the right.
- Sizes come from `useTerminalDimensions()` (verified), read once in `app.tsx`.

## 4. Routes

OpenTUI has no router. The route is a value in state and `app.tsx` switches on it.

```ts#src/state/types.ts
export type Route =
  | { name: "main" }                                         // sidebar + active thread; empty state when no thread
  | { name: "new-thread" }                                   // choose project and agent
  | { name: "diff"; threadId: string; toolCallId: string }   // diff of one tool call
  | { name: "help" }                                         // keymap
  | { name: "group-name"; groupId: string | null }           // null = create a group, else rename it
  | { name: "move-thread"; threadId: string }                // pick a group for the thread
  | { name: "settings" };                                    // ✓ General and Threads; key mode later
```

- `main`: the screen in section 3. With no thread at all the transcript shows a short start text (E-04):
  "No threads yet. Ctrl+N starts a thread. F1 shows all keys. F2 opens settings."
- `new-thread`: a path field, "Open folder", focused and prefilled with `~/`, so every folder is
  reachable from the home folder. Below it, a live list of the folders inside the typed path,
  filtered by the text after the last `/` (`~/pro` lists `projects/`), hidden folders only after a
  `.`. Under that, the known projects (name, dim path). Enter opens the highlighted folder, else
  the typed path, else (in the projects list) the project; it creates the thread, makes it active
  and goes to `main` with the composer focused. The path field accepts `~`, relative
  paths (from the folder likha started in) and absolute ones; a new folder becomes a project named
  after its last path part, an already known folder reuses its project. A path that is not a folder
  shows `Error: not a folder: <path>` and stays on the screen. With more than one agent, an Agent
  row comes after the projects in the Tab order, and ←→ picks the agent; the first one (Claude Code) is the
  default (decision 14, Phase 2 step 7). The title is "New thread" until the first
  prompt, then the first 40 characters of that prompt.
- `diff`: a `tab-select` with Unified and Split above the diff. Opens for the latest tool call
  that has a diff in the active thread.
- `help`: every row of `keys.ts` for the current key mode, grouped by scope, in a scrollbox.
- `settings` ✓ (after T3 Code's settings screen): a `Settings` pane on the left lists the sections
  under headers (General; Agents › Providers, Threads), with `/ search` at the top. The right pane, titled
  `Settings / <section>`, shows each group as a heading and a rounded box of rows: the title, the
  description dimmed, and on the right a switch (`●━━ on` / `━━○ off`) or a choice (`‹ value ›`).
  Every row comes from `settingDefs` in `state/settings.ts`, so a new setting is one entry.
  Keys: Tab switches the panes; ↑↓ move; Enter or → opens a section; Space or Enter changes a row;
  ← → change a choice; `/` searches all sections; Shift+R twice restores the defaults (the first
  press asks); Esc or F2 closes. A click on a section opens it, a click on a row changes it. Every
  change works at once and is saved to the settings file. Only settings likha applies are listed:
  approval alerts, turn end alerts, and the permission mode and plan mode of a new thread.
  Providers is a read-only preview (`kind: "info"` rows, from `agents/catalog.ts`): Mock, Claude
  Code, Codex and OpenCode with how each connects and its phase, and a "Default agent" row. Preview
  rows never change and are never saved; Phase 2 and 4 make them real. TODO:
  [phase 1] key mode (Standard / Vim) joins with step 5.
- `group-name`: one `input` (verified element), prefilled when renaming. Enter saves; an empty or
  whitespace-only name is ignored. Esc goes back without saving.
- `move-thread`: own rows (not `select`, which ignores the mouse) of every group plus "Ungrouped";
  the current group is preselected and marked "(now)". ↑↓ and Enter, or a click, move the thread.
  Enter moves the thread and goes back.

There is no history stack. Every route other than `main` goes back to `main`.

## 5. Focus, keys and mouse

One owner. `AppState.focus` says which pane of `main` is focused, and only `MainScreen` turns it
into `focused` props. Widgets never focus themselves. Keyboard and mouse both change focus through
the same `focus` action, so they can never disagree. The other screens are mounted one at a time
and each owns its own small field focus while it is on screen.

```ts#src/state/types.ts
export type FocusPane = "sidebar" | "transcript" | "prompt"; // "prompt" is the composer or, when one is pending, the approval bar
export type KeyMode = "standard" | "vim";
```

`app.tsx` has the only global `useKeyboard` (verified hook). Global handlers run before the focused
widget (verified: the `InternalKeyHandler` comment in `core/lib/KeyHandler.d.ts`), so every global
key calls `key.preventDefault()` (verified) to stop the widget also acting. Global keys never use a
bare printable character, so they work while you type. Pane keys (sidebar, transcript) are handled
in that pane's own `useKeyboard`, which checks `focused` first. Every key is looked up in `keys.ts`
for the current `settings.keyMode`; no component compares key names itself.

### 5.1 Keys in both modes

| Scope | Key | Action |
|---|---|---|
| Everywhere | Ctrl+C | Quit |
| Everywhere | F1 | Open help, or close it |
| Everywhere | F2 | Open settings, or close them |
| Everywhere | F12 | Toggle the OpenTUI console overlay (was Ctrl+L, which Vim mode now needs) |
| Everywhere | Esc | Back or cancel, see 5.4 |
| Main | Tab / Shift+Tab | Next / previous pane: prompt, sidebar, transcript |
| Main | Ctrl+← / Ctrl+→ | Focus the pane to the left (sidebar) / right (transcript) |
| Main | Ctrl+↑ / Ctrl+↓ | Focus the pane above (transcript) / below (prompt) |
| Main | Ctrl+B | Toggle the sidebar (SPEC-phase2 step 26; Tab or click focuses it) |
| Main | Ctrl+P | Next permission mode for the active thread: Supervised → Auto-accept edits → Auto → Full access (a click on the status bar label does the same) |
| Main | Ctrl+O | Plan mode on or off for the active thread; the status bar shows "plan" while it is on (a click turns it off). Only for an agent with `planMode` |
| Main | Ctrl+N | New thread |
| Main | F3 | Open the diff of the latest edit in this thread (was Ctrl+D, which Vim mode now needs) |
| Composer | Enter | Send. Ignored while the thread is running |
| Composer | Shift+Enter or Alt+Enter | New line |
| Approval bar | ↑ ↓, Enter | Choose and confirm |
| New thread | Tab | Switch between path field and project list |
| New thread | ↑ ↓ / → | Highlight a folder in the live list / go into it (→ moves the text cursor when none is highlighted) |
| New thread | Enter | Open the highlighted folder, else the typed path |
| Diff | ← → | Unified / split (`tab-select` defaults, verified) |

WARN: macOS uses Ctrl+← and Ctrl+→ for Mission Control by default, so the terminal may never see
them. Tab, Ctrl+B and the mouse always work; help (F1) says how to turn the macOS shortcut off.

### 5.2 Standard mode (default)

| Scope | Key | Action |
|---|---|---|
| Composer | Ctrl+J | New line (in addition to 5.1) |
| Sidebar | ↑ ↓ | Move the cursor; landing on a thread makes it active |
| Sidebar | Home / End | First / last row |
| Sidebar | Enter or Space | Group: collapse / expand. Thread: focus the prompt |
| Sidebar | → / ← | Group: expand / collapse. Thread: ← moves the cursor to its group |
| Sidebar | a | Add a group |
| Sidebar | r | Rename the group under the cursor (not Ungrouped) |
| Sidebar | m | Move the thread under the cursor to a group |
| Sidebar | x | Delete the group under the cursor; its threads become ungrouped |
| Sidebar | / | Filter threads by title (E-05) |
| Transcript | ↑ ↓ PgUp PgDn Home End | Scroll (NOTE: the focused `scrollbox` takes these keys, also j and k; checked by the same test) |
| Transcript | c | Copy the last agent reply (E-06) |
| Transcript | `[` / `]` | Block cursor to the previous / next foldable block (DESIGN-transcript.md 4) |
| Transcript | Enter or Space | Fold / unfold the block under the cursor |
| Lists and help | ↑ ↓ PgUp PgDn | Move or scroll |

### 5.3 Vim mode

Everything in 5.1 still works. Vim mode adds:

| Scope | Key | Action |
|---|---|---|
| Main | Ctrl+H / Ctrl+L | Focus left (sidebar) / right (transcript) |
| Main | Ctrl+K / Ctrl+J | Focus up (transcript) / down (prompt) |
| Sidebar | j k | Down / up |
| Sidebar | gg / G | First / last row |
| Sidebar | l / h | Group: expand / collapse. Thread: h moves the cursor to its group |
| Sidebar | a r m x / | Same as standard mode |
| Transcript | j k | Scroll one line |
| Transcript | Ctrl+D / Ctrl+U | Scroll half a page down / up |
| Transcript | gg / G | Top / bottom |
| Transcript | y | Copy the last agent reply (E-06); `c` also works |
| Transcript | `[` `]`, Enter, Space | Same as standard mode |
| Lists and help | j k, gg G | Move or scroll |

Composer in Vim mode: Ctrl+J is focus-down, so a new line is only Shift+Enter or Alt+Enter. There is
no normal or insert mode in the composer in Phase 1 (decision 8).

WARN: Ctrl+H, Ctrl+J and Ctrl+L are the same bytes as Backspace, Enter (line feed) and form feed in
terminals without the kitty keyboard protocol. likha turns the protocol on (`useKittyKeyboard`,
verified option). Kitty, Ghostty, WezTerm and foot support it; macOS Terminal does not, and there
those three keys may act as Backspace or Enter instead. Test in your terminal before step 5 ends.

`gg` is two key presses: the first `g` starts a 500 ms wait for the second. The sidebar group key is
`a` (add), not `g`, so it never collides with `gg`.

### 5.4 Esc

First rule that matches wins:

1. Route is not `main`: go to `main`.
2. The sidebar filter is open and the sidebar is focused: clear and close the filter.
3. Active thread has a pending approval and the prompt is focused: reject it.
4. Active thread is running and the prompt is focused: cancel the turn.
5. Sidebar or transcript is focused: focus the prompt.
6. Otherwise nothing. Esc never quits.

### 5.5 Mouse

The renderer starts with `useMouse: true` and `autoFocus: false` (both verified options).
`autoFocus` is off because a click must go through the `focus` action, not focus a widget behind the
state's back. Mouse handlers are the `onMouseDown` and `onMouseScroll` props (verified on every
element). Every click target (thread rows, `+ New thread`, transcript blocks, folder rows) is a
`Clickable` (components/Clickable.tsx): it shows `theme.bg.surface` on hover (`onMouseOver`/`onMouseOut`)
and acts on mouse-up only when no drag happened, so dragging to select text never folds a block.
Pane focus stays on mouse-down. `select` ignores the mouse (verified), so lists that need clicks are
hand-built rows.

| Target | Mouse | Action |
|---|---|---|
| Any pane | Click | Focus that pane (`Pane` gets an `onFocus` prop and dispatches `focus`) |
| Sidebar thread row | Click | Make it active and focus the sidebar |
| Sidebar group header | Click | Collapse / expand |
| Sidebar, transcript, help, diff | Wheel | Scroll (NOTE: `scrollbox` scrolls on the wheel by itself; app.test.tsx "the transcript scrolls on the wheel" checks it) |
| Tool call row with a diff | Click | Open its diff |
| Approval bar option | Click | Choose and confirm (`Clickable` rows) |
| Status bar "F1 help" / "F2 settings" | Click | Open help / settings |
| Status bar ◐ / ◆ count | Click | Jump to the next running / waiting thread |
| Settings and new-thread lists | Click | Choose |

WARN: with mouse reporting on, the terminal's own text selection usually needs Shift-drag (Option-drag
in some macOS terminals). Help says so; E-06 is the in-app way to copy a reply.

### 5.6 Other key rules

The sidebar keys `a r m x /` and the Vim letters are bare letters. That is safe because they only act
while the sidebar or transcript has focus, so they can never be typed into the composer.

There is no next / previous thread key (decision 3). Threads are picked in the sidebar, with the
keys or the mouse.

Quitting: Ctrl+C from anywhere calls `quit()` in `state/store.tsx`, the single exit path. It calls
`dispose()` on every agent, then `renderer.destroy()`. `index.tsx` keeps `exitOnCtrlC: false`.

Composer keys: the textarea's default is Enter for new line and Meta+Enter for submit (verified in
the bundle). The composer passes `keyBindings` with `{ name: "return", action: "submit" }` and
`{ name: "return", shift: true, action: "newline" }` (plus `meta: true` for Alt+Enter, and Ctrl+J in
standard mode). Custom bindings are merged with the defaults (verified); WARN: that the custom one
wins on the same key is unverified. Shift+Enter needs a terminal that reports it.

## 6. Components

Components get props and render. Only screens read state through `useAppState()` and `useActions()`.

```tsx#src/components/*.tsx and src/screens/*.tsx (one export per file, file named after it)
export function Sidebar(props: {
  rows: SidebarRow[];          // from sidebarRows(state)
  cursor: SidebarCursor;
  projects: Project[];         // for the "project · agent" second line
  activeThreadId: string | null;
  focused: boolean;
  filter: string | null;       // null = filter closed (E-05)
  keyMode: KeyMode;
  dispatch: (action: Action) => void; // cursor moves, toggles, filter, and the a/r/m/x routes
}): ReactNode;
export function Pane(props: { title: string; focused?: boolean; onFocus?: () => void; /* size props */ children: ReactNode }): ReactNode; // ✓ exists; onFocus is new
export function Transcript(props: { thread: Thread; projectName: string; width: number; focused: boolean; onFocus: () => void }): ReactNode; // ✓ keeps fold state and ticks its own clock (E-02); MainScreen keys it by thread id
export function MessageView(props: { block: Block; agentId: string; width: number; folded: boolean; selected: boolean; waitingToolId: string | null; now: number; syntaxStyle: SyntaxStyle; onToggle?: () => void }): ReactNode; // ✓ block from transcriptBlocks(); short forms when width < 80
export function Composer(props: { // ✓ the parent keys it `composer-<thread id>`, so each thread gets a fresh textarea
  initialDraft: string;
  busy: boolean;         // thread is running: Enter keeps the text, title says "agent is working · Esc cancel"
  focused: boolean;
  onFocus: () => void;
  onSubmit: (text: string) => boolean; // false when not sent, so the text stays
  onDraftChange: (text: string) => void; // called on unmount, saves the draft
}): ReactNode;
export function ApprovalBar(props: { request: ApprovalRequest; focused: boolean; onRespond: (optionId: string) => void }): ReactNode;
export function StatusBar(props: { hints: KeyHint[]; running: number; waiting: number; width: number; permission: PermissionMode; onCyclePermission: () => void }): ReactNode; // ✓
export function MainScreen(props: { width: number }): ReactNode;
export function NewThreadScreen(): ReactNode;
export function DiffScreen(props: { threadId: string; toolCallId: string }): ReactNode;
export function HelpScreen(): ReactNode;
export function GroupNameScreen(props: { initialName: string; onSave: (name: string) => void }): ReactNode;
export function MoveThreadScreen(props: { title: string; groups: Group[]; current: string | null; onPick: (groupId: string | null) => void }): ReactNode;
export function SettingsScreen(props: { settings: Settings; onChange: (settings: Settings) => void }): ReactNode;
```

`KeyHint` is the row type of `keys.ts`: `{ scope: string; keys: string; label: string; hint?: boolean }`.

| Component | OpenTUI elements | Notes |
|---|---|---|
| Sidebar | `box`, `scrollbox`, `text` | Hand-built, because `select` cannot draw group headers. First line: `+ New thread  ^N` (dim `^N`), click opens new thread (decision 13). Then one `text` per row: group header (`▾`/`▸`, name, count, `◐n ◆n`) or thread (glyph + title + `•` when unread, then an indented project · agent line). The cursor row gets `theme.bg.overlay`. Its own `useKeyboard`, active only while `focused`. Rows are `Clickable` (hover + click), ↑↓/j/k move. Built in the quick wins without groups; the cursor row is kept in view with `scrollChildIntoView` (WARN: unverified in a real terminal). |
| Transcript | `box`, `scrollbox`, `text` | `stickyScroll` and `stickyStart="bottom"` as today. Box title: title · agent · project · status word, and while running the turn time, e.g. `◐ running 0:42` (E-02). A thread with no messages shows `New thread`, its folder (`~` for home), its agent, and `Type a prompt below and press Enter`. |
| MessageView | `box`, `text`, `markdown`, `diff`, `image` | The blocks of `docs/DESIGN-transcript.md` section 3. Your prompt: `box` with `border={["left"]}` heavy accent bar (verified: `border` takes sides), time dim at the right (E-01). Reply: `markdown` with `content`, `streaming`, `concealCode` and the required `syntaxStyle` (all verified), indented 2. Tool row: status glyph, kind word (`execute` shows as `run`), title shortened in the middle, summary; folded output after a dim `│`. Edit preview: `diff` with `showLineNumbers` (verified). Image: `image` with `source` and `fit` (verified; protocol `auto` falls back to block characters), at most 10 rows. Error: `✕ Error:`. Turn footer: glyph, agent, duration. |
| Composer | `box`, `textarea` | Uncontrolled: `initialValue`, read `ref.plainText`, then `ref.clear()` (all verified). `onSubmit` takes no arguments (verified). ✓ Built: keyed `composer-<thread id>` (the Transcript sibling already uses the bare id), the draft is kept in a ref and saved on unmount, `onSubmit` returns false when the prompt was not sent so the text stays. Ctrl+J and Enter verified in tests; WARN: Shift+Enter and Alt+Enter need a terminal that reports them (the test terminal sends a plain Enter). |
| ApprovalBar | `box`, `text`, `Clickable` rows | Options come from the request; ↑↓/j/k move, Enter chooses, Esc chooses the reject option, a click chooses at once. Keyed by request id so the cursor resets. |
| StatusBar | `box`, `text`, `Clickable` | Right side: `◈ <mode>` then the counts. Mode label short under 90 columns (`auto-edits`). Supervised plain, Auto-accept edits and Auto in warning colour, Full access in error colour. |
| NewThreadScreen | `box`, `input`, `text` rows, `select` | `listFolders` feeds the live list, `resolveFolder` checks the path; the `input` is the trust boundary. Enter uses the value `onSubmit` passes, not state, so a paste then Enter is not lost. WARN: where the text cursor lands after → sets the value is unverified. |
| DiffScreen | `box`, `tab-select`, `scrollbox`, `diff` | `diff` takes `diff`, `view: "unified" \| "split"`, `filetype` (verified). WARN: whether `diff` scrolls by itself is unverified, hence the scrollbox. |
| HelpScreen | `box`, `scrollbox`, `text` | |
| GroupNameScreen | `box`, `input` | |
| MoveThreadScreen | `box`, `Clickable` rows | own rows, not `select`: `select` ignores the mouse |
| SettingsScreen | `box`, `scrollbox`, `input`, `Pane`, `Clickable` | own rows, not `select`: `select` ignores the mouse |
| Sidebar filter | `input` at the top of the sidebar | Shown after `/`. Case-insensitive match on the title; groups with no match are hidden; Esc clears it. |

`code` and `input` are not used: `markdown` renders fenced code itself, and the composer needs several lines.

## 7. State

```ts#src/state/types.ts
import type { AgentImage, ApprovalRequest, AgentEvent, AgentId, ToolCall } from "../agents/types";

export type Project = { id: string; name: string; path: string };

/** A folder of threads in the sidebar. Not tied to a project. One level deep. */
export type Group = { id: string; name: string; collapsed: boolean };

/** Where the sidebar cursor is. groupId null = the Ungrouped header. */
export type SidebarCursor =
  | { kind: "group"; groupId: string | null }
  | { kind: "thread"; threadId: string };

export type Message =
  | { role: "user"; text: string; at: number }                       // at: Date.now() when added (E-01)
  | { role: "thought"; text: string; streaming: boolean; at: number; ms: number | null } // ms: thinking time, null while streaming
  | { role: "agent"; text: string; streaming: boolean; at: number }
  | { role: "tool"; call: ToolCall }
  | { role: "image"; image: AgentImage }
  | { role: "plan"; entries: PlanEntry[] }                         // the agent's latest plan in this turn
  | { role: "error"; text: string }
  | { role: "turn-end"; reason: "end" | "cancelled" | "error"; ms: number }; // the turn footer; the running footer is drawn from turnStartedAt

export type Settings = {           // saved in ~/.config/likha/settings.json (state/settings.ts)
  notifyApprovals: boolean;        // alert when a background thread needs approval
  notifyTurnEnd: boolean;          // alert when a background thread finishes or fails
  defaultPermission: PermissionMode; // a new thread starts with it
  defaultPlan: boolean;            // a new thread starts in plan mode
}; // TODO: [phase 1] keyMode: KeyMode with step 5
// No message id: messages are append-only, so the array index is a stable React key.

export type ThreadStatus = "idle" | "running" | "waiting" | "error"; // waiting = approval pending

export type Thread = {
  id: string; title: string; agentId: AgentId; projectId: string;
  groupId: string | null; // null = Ungrouped; independent of projectId
  status: ThreadStatus;
  messages: Message[];
  approval: ApprovalRequest | null;
  draft: string;
  unread: boolean; // got events while it was not the active thread
  turnStartedAt: number | null; // set by user-message, cleared by done or error (E-02)
  plan: boolean;              // plan mode, Ctrl+O; sent with each prompt
  permission: PermissionMode; // per thread, "supervised" for a new one; UI only in Phase 1 (agents/types.ts permissionModes)
};

export type AppState = {
  projects: Project[]; threads: Thread[]; activeThreadId: string | null;
  groups: Group[];          // array order = sidebar order; Ungrouped is implicit and always last
  ungroupedCollapsed: boolean; // Ungrouped has no Group entry, so its fold state lives here
  sidebarCursor: SidebarCursor;
  sidebarFilter: string | null; // null = closed (E-05)
  settings: Settings;
  notice: string | null;        // one-line status bar message, e.g. "Copied", cleared after 2 s
  route: Route;
  focus: FocusPane;
};

export type Action =
  | { type: "route"; route: Route }
  | { type: "focus"; pane: FocusPane }
  | { type: "focus-cycle"; dir: 1 | -1 }
  | { type: "thread-select"; threadId: string }
  | { type: "plan-toggle"; threadId: string }               // the store sends it only for an agent with planMode
  | { type: "permission-cycle"; threadId: string } // TODO: [phase 1] replaces cyclePermission in app.tsx (step 1)
  | { type: "project-add"; project: Project }               // a folder opened on the new-thread screen
  | { type: "thread-create"; id: string; projectId: string; agentId: AgentId } // id made by the caller, the reducer stays pure; the group comes from the cursor
  | { type: "sidebar-move"; dir: number }                  // cursor over visible rows, clamped (Home/End pass ±rows); a thread row becomes active
  | { type: "sidebar-cursor"; cursor: SidebarCursor }      // ← on a thread moves the cursor to its group header
  | { type: "group-create"; id: string; name: string }
  | { type: "group-rename"; groupId: string; name: string }
  | { type: "group-delete"; groupId: string }              // its threads get groupId null, none are deleted
  | { type: "group-toggle"; groupId: string | null; collapsed?: boolean } // omit collapsed to flip; the cursor goes to the header
  | { type: "thread-move"; threadId: string; groupId: string | null }
  | { type: "draft"; threadId: string; text: string }
  | { type: "user-message"; threadId: string; text: string; at: number } // also sets status "running", the title and turnStartedAt
  | { type: "filter"; text: string | null }
  | { type: "settings"; settings: Settings } // the store also saves them to the file
  | { type: "notice"; text: string | null }
  | { type: "approval-resolved"; threadId: string }
  | { type: "agent-events"; threadId: string; events: AgentEvent[]; at: number }; // at: arrival time, for durations (the reducer stays pure)
```

How `agent-events` changes a thread:

- `text`: append to the last message if it is a streaming agent message, else add one. Ends a streaming thought.
- `thought`: append to the last message if it is a streaming thought, else add one.
- `image`: add an image message. Ends the streaming message.
- `tool-call`: replace the tool message with the same `call.id`, else add one. Ends the streaming message.
- `plan`: replace the plan message of this turn (after the last user message), else add one.
- `approval-request`: set `approval`, status `waiting`.
- `done`: status `idle`, clear `approval`, end the streaming message, add `turn-end` (`end` or `cancelled`).
- `done` and `error` mark tool calls still `pending` or `running` as `failed`, so no spinner outlives
  the turn (a lesson from T3 Code).
- A thought that stops streaming gets `ms` = arrival time minus its `at`.
- `error`: add an error message and `turn-end` `error`, status `error`, clear `approval`.
- Folding and the block cursor are view state in `Transcript` (useState), not here.
- Any event on a thread that is not active sets `unread`. `thread-select` clears it.
- A thread the user is not looking at (not active, or another screen is open): the store calls
  `renderer.triggerNotification(message, "likha")` (E-03; verified method) for `approval-request`
  ("<title> needs approval", if `notifyApprovals`), `done` with reason `end` ("<title> finished") and
  `error` ("<title> failed"), both if `notifyTurnEnd`. WARN: which terminals show it is unverified.
  No bell fallback: OpenTUI has no public method to write raw bytes, and a bell written to stdout
  could land inside the renderer's own output.
- `thread-create` takes `permission` and `plan` from `settings.defaultPermission` and `defaultPlan`.

Group rules:

- `thread-create` puts the new thread in the group of the sidebar cursor (the cursor's group, or
  the group of the thread under it); Ungrouped if there is none.
- `group-delete` sets `groupId: null` on its threads. If the cursor was on that group it moves to
  the Ungrouped header.
- Collapsing a group that holds the cursor's thread moves the cursor to the group header.
- Ungrouped is a header like the others: it collapses, but cannot be renamed, deleted or reordered.
  It is shown even when empty, so there is always somewhere to move a thread to.
- `thread-select` and `sidebar-move` onto a thread put the cursor on that thread; `group-create`
  puts it on the new header.
- `thread-move` and `thread-create` open the target group, so the thread just put there is visible.
- A cursor on a thread hidden in a collapsed group counts as being on that group's header.

```ts#src/state/sidebar.ts
import type { AppState, Group, Thread } from "./types";

export type SidebarRow =
  | { kind: "group"; group: Group | null; count: number; running: number; waiting: number; collapsed: boolean } // null = Ungrouped
  | { kind: "thread"; thread: Thread };

/** Groups in order, then Ungrouped; a collapsed group yields only its header row. No React.
 * The filter (E-05, done in SPEC-v1 step 7) hides threads whose title or project does not match, and groups left empty by it. */
export function sidebarRows(state: AppState): SidebarRow[];
export function cursorIndex(rows: SidebarRow[], cursor: SidebarCursor, threads: Thread[]): number;
export function cursorGroup(state: AppState): string | null; // the group a new thread joins
```

Where state lives: one `useReducer` in `AppProvider`, exposed through two React contexts (state, and
actions that never change identity). Reasons: no dependency, the reducer is a plain function tested
without a renderer, and it is the pattern you already know from web React. The whole tree re-renders
on each change, which is at most once per 30 ms while streaming and is fine at this size. Move to a
store with selectors (zustand) only if a profile shows re-renders cost frames.

```tsx#src/state/store.tsx
export function AppProvider(props: { agents: Agent[]; initialState?: AppState; children: ReactNode }): ReactNode;
export function useAppState(): AppState;
export function useActions(): {
  dispatch: (action: Action) => void;
  send: (threadId: string, text: string) => void;       // user-message, then agent.prompt through bufferEvents
  cancel: (threadId: string) => void;
  respond: (threadId: string, optionId: string) => void; // agent.respond, then approval-resolved
  copyLastReply: (threadId: string) => void;            // renderer.copyToClipboardOSC52 (verified method), then notice "Copied" (E-06)
  quit: () => void;
};
export function useAgents(): Agent[];             // for the new-thread list
export function useSyntaxStyle(): SyntaxStyle;         // created once per renderer, destroyed on unmount
```

`App` takes the same `agents` and `initialState` props and passes them on, so tests inject a fast mock.

Settings file (`state/settings.ts`): `index.tsx` calls `loadSettings()` before the first render and
puts the result in the initial state. A missing, unreadable or invalid file gives the defaults
and is never overwritten until the user changes a setting (`changeSettings` in the store, which
queues the writes so a fast second change is never overwritten by the first; `App`
gets `settingsPath` from `index.tsx`, and tests pass none, so they never write the user's file). Writes use
`Bun.write`. NOTE: the file is outside the project, so it is checked field by field, not trusted.

E-06 copy: WARN: OSC 52 works in most modern terminals but some (and tmux without `set-clipboard on`)
ignore it; the method returns `false` then, and the notice says "Copy not supported here".

## 8. Agents

The UI is built against this interface. Phase 2 adds `agents/acp.ts` implementing the same one.

```ts#src/agents/types.ts
export type AgentId = "mock" | "gemini" | "agy" | "claude" | "codex" | "opencode" | "omp" | "pi";
// "mock" in Phase 1; the others from Phase 2 (PLAN.md lists how each is driven).

export type Model = { name: string; contextWindow: string; tokens: string }; // ✓ exists, used from Phase 2
export type Provider = { id: AgentId; models: Model[] };                     // ✓ exists, used from Phase 2

export type ToolCall = {
  id: string;
  title: string;     // the target: a path, a command, a search pattern or a URL
  kind: "read" | "edit" | "search" | "execute" | "fetch" | "other"; // ACP's tool kinds; delete, move, think and switch_mode show as "other"
  status: "pending" | "running" | "done" | "failed" | "rejected";
  summary?: string;  // short result for the row, e.g. "84 lines", "6 matches", "exit 0 · 0:02"
  output?: string;   // full text output (execute, fetch, failures); the UI folds it, keeping the tail
  diff?: string;     // unified diff text, for kind "edit"
};

/** An image the agent shows. source is a file path or the image bytes (OpenTUI's ImageSource subset). */
export type AgentImage = { name: string; source: string | Uint8Array; width?: number; height?: number };

export type ApprovalOption = { id: string; label: string; kind: "allow" | "reject" };
export type ApprovalRequest = { id: string; toolCallId: string; title: string; options: ApprovalOption[] };

/** One step of the agent's plan (ACP's "plan" update). */
export type PlanEntry = { text: string; status: "pending" | "running" | "done" };

/** A command the agent offers; the composer suggests it after "/" and sends the text as typed. */
export type SlashCommand = { name: string; description: string; hint?: string };

export type AgentEvent =
  | { type: "text"; delta: string }
  | { type: "thought"; delta: string } // the agent's thinking, shown folded
  | { type: "image"; image: AgentImage }
  | { type: "tool-call"; call: ToolCall } // sent again with the same call.id when its status changes
  | { type: "plan"; entries: PlanEntry[] } // the whole plan, sent again when a step changes
  | { type: "approval-request"; request: ApprovalRequest }
  // NOTE: on "done" and "error" the UI marks tool calls still pending or running as failed, so no spinner outlives the turn.
  | { type: "done"; reason: "end" | "cancelled" }
  | { type: "error"; message: string; kind: "usage-limit" | "auth" | "other" }; // ends the turn; no "done" follows

export type PromptRequest = {
  threadId: string;
  cwd: string;
  text: string;
  permission: PermissionMode;
  plan: boolean; // plan mode: the agent proposes a plan and changes no files
};

export interface Agent {
  readonly id: AgentId;
  readonly label: string;
  /** The permission modes this agent enforces itself. The UI offers only these; likha never fakes one by answering approvals. */
  readonly permissions: PermissionMode[];
  /** Whether the agent has a plan mode. The UI hides the plan toggle otherwise. */
  readonly planMode: boolean;
  readonly commands: SlashCommand[];
  /** Runs one turn. Emits events, the last one is "done" or "error", then the promise resolves. Never rejects. */
  prompt(request: PromptRequest, emit: (event: AgentEvent) => void): Promise<void>;
  /** Answers the pending approval request of a thread. Ignored if requestId is not the pending one. */
  respond(threadId: string, requestId: string, optionId: string): void;
  /**
   * Stops the running turn of a thread; the turn then emits { type: "done", reason: "cancelled" }.
   * Safe at any time, also before the agent has registered the prompt (an early ACP cancel can strand a session).
   */
  cancel(threadId: string): void;
  /** Stops everything, without further events. Called once from quit(). */
  dispose(): void | Promise<void>;
}
```

The shape follows ACP as PLAN.md describes it (`session/prompt`, `session/request_permission`,
`session/cancel`). The ACP SDK is not installed, so WARN: the field mapping is unverified until Phase 2.

Buffered streaming:

```ts#src/agents/buffer.ts
/** Collects events and hands them over in batches. Neighbouring text deltas are merged into one event. */
export function bufferEvents(
  flush: (events: AgentEvent[]) => void,
  ms = 30,
): { push: (event: AgentEvent) => void; stop: () => void };
```

The first `push` starts a `setTimeout(ms)`; when it fires the batch goes to `flush` in the order
received. `approval-request`, `done` and `error` flush at once, so the end of a turn never waits.
`stop()` clears the timer and flushes the rest; `quit()` calls it. `store.send` makes one buffer per
turn, and its `flush` dispatches one `agent-events` action.

The mock:

```ts#src/agents/mock.ts
export function createMockAgent(options?: { id?: AgentId; label?: string; tickMs?: number }): Agent;
```

It emits one event every `tickMs` (default 20; tests pass 1). The script depends on the prompt text,
so manual runs and tests are repeatable:

| Prompt contains | Script |
|---|---|
| `edit` | A thought, text, a `search` tool call, a `read` tool call (running, then done), an `edit` tool call with a diff (pending), an approval request with Allow once / Always allow / Reject. Then it waits for `respond`. Allow: tool call done, a closing sentence, done. Reject: tool call rejected, a closing sentence, done. |
| `run` | An `execute` tool call (running, then done with 15 output lines, `exit 0`), then a short reply. |
| `image` | A short reply and an `image` event with `agents/fixtures/sample.png`. |
| `fail` | A few words, then `error`. |
| `demo` | Every block type of `docs/DESIGN-transcript.md` in one turn, including 5 tool calls in a row (one live tool-run row). For manual checks. |
| anything else | A thought, then a markdown reply word by word (a heading, a list, a fenced code block), then done. |

The mock also follows the request: with `permission` other than `supervised` the `edit` script applies
the edit without an approval request, and with `plan: true` it sends a `plan` event and no edit. It
enforces all four permission modes, has a plan mode, and offers two slash commands (`/compact`,
`/review`). A second prompt in a thread whose turn is still running gets an `error` event.

Lessons from T3 Code (`docs/internals/03_providers.md` in its repo) behind this interface: permission
mode and plan mode are separate settings; an agent lists only the modes it enforces, and likha never
fakes one by answering approvals; the UI hides plan mode when `planMode` is false; errors carry a
`kind` so a usage limit is not shown as a crash; cancel must be safe before the agent has the prompt;
every end of a turn settles open tool calls.

`cancel` clears the thread's timers and emits `done` with reason `cancelled`. `dispose` clears all timers
and resolves running turns without further events.

## 9. Theme and accessibility

```ts#src/theme.ts
export type ThemeMode = "dark" | "light";

export interface AppTheme {
  name: string;
  bg: { base: string; surface: string; overlay: string };   // overlay = selected list row
  text: { primary: string; muted: string; accent: string }; // accent = the likha amber, user messages
  border: { default: string; focused: string };
  status: { success: string; warning: string; error: string };
}

export const themes: Record<ThemeMode, AppTheme>; // ✓ "Midnight" (dark) and "Daylight" (light)

export const glyph = { idle: "○", running: "◐", waiting: "◆", error: "✕", done: "✓", rejected: "⊘", unread: "•", user: "┃", focus: "▸", image: "▣" };

export function createSyntaxStyle(theme: AppTheme, owner: NativeResourceOwner): SyntaxStyle; // ✓ owner: renderer.nativeScene
```

```ts#src/hooks/useTheme.ts
export function ThemeProvider(props: { children: ReactNode }): ReactNode; // ✓ the one "theme_mode" listener, dark if unknown
export function useTheme(): AppTheme;      // ✓ reads ThemeProvider's context; one listener per component passed Node's limit of 10
```

The look: warm amber on the terminal's own background, thin borders, one heavy amber frame on the
focused pane, no background fills except the selected list row. Components call `useTheme()` and
never use a hex value. When the terminal switches between dark and light, likha follows it.
`useSyntaxStyle()` makes a new `SyntaxStyle` when the theme changes and destroys the old one.
`SyntaxStyle.fromStyles(styles, owner)` takes `renderer.nativeScene!` as its owner (verified in the
React README). Tree-sitter highlights in a real run (verified: `keyword`, `number`, `comment`, …);
in `testRender` it fails to start and code falls back to plain text, which only logs a warning.

Accessibility:

- Focus never relies on colour: the focused pane has a heavy border (`borderStyle="heavy"`,
  verified value) and `▸` in its title.
- Status never relies on colour: each state has its own glyph, and the transcript title also spells
  the word (running, waiting, error).
- Errors and the approval bar start with a word ("Error:", "Approval needed").
- Every action has a key, listed in help (F1). The status bar always shows how to quit and get help.
- Both palettes keep text readable on their own background; the light one uses a darker amber.
- WARN: a terminal set to wide ambiguous characters draws the glyphs two columns wide and
  misaligns the sidebar. Not handled in Phase 1.

## 10. Tests

All with `bun test`. Timing: the mock runs with `tickMs: 1` and tests wait with
`waitForFrame(frame => …)` (verified in `TestRendererSetup`), not fixed sleeps.

No renderer:

- `reducer.test.ts`: each `agent-events` rule in section 7; focus cycle both ways;
  `thread-create` makes it active; title set from the first prompt; unread set and cleared.
- `buffer.test.ts`: neighbouring text deltas merge; order kept around a tool call; `done` flushes at
  once; `stop()` flushes the rest; nothing flushes after `stop()`.
- `sidebar.test.ts`: groups in order then Ungrouped; collapsed group shows only its header but
  still counts running and waiting threads; a group with threads from two projects lists both.
- `reducer.test.ts` (groups): deleting a group keeps its threads as ungrouped; moving a thread
  changes both groups' counts; a new thread joins the cursor's group; renaming to an empty name changes nothing.
- `settings.test.ts` ✓: missing file gives defaults and is not created; invalid JSON gives defaults
  and is left as it was; save then load round-trips into a new folder; a wrong type or unknown value
  gives the default; a switch flips and a choice wraps both ways.
- `reducer.test.ts` (enhancements): `user-message` stamps `at` and `turnStartedAt`; `done` clears
  `turnStartedAt`; `filter` hides non-matching threads in `sidebarRows`.
- `mock.test.ts`: plain prompt ends with `done`; `edit` waits for `respond`, then allow and reject
  each end as described; `fail` ends with `error`; `cancel` ends with `done` cancelled; `run`
  sends output and `exit 0`; `image` sends an image; `demo` sends every event type.
- `reducer.test.ts` (transcript): thought then text ends the thought; `done` adds `turn-end`;
  `error` adds an error and `turn-end` `error`.
- `app.test.tsx` (transcript): your prompt shows `┃`; `run` shows `exit 0` and `… 12 more lines`,
  Enter on it shows all lines; `]` then Enter unfolds a thought; 5 tool calls in a row show one
  row with the newest call and `· 5 calls`, and unfolding shows all 5;
  `fail` shows `✕ Error:` and the footer `✕ mock · error`.

With `testRender`, `mockInput`, `captureCharFrame`, in `app.test.tsx`:

- Prompt + Enter shows `› text` and the streamed reply (replaces today's first test).
- ✓ Sidebar hidden at 80x24 and the size message at 70x20 (both exist). Add: sidebar visible at 100x24.
- Tab moves `▸` to the Threads title, then the transcript title, then back to Prompt.
- Clicking `+ New thread` adds "New thread" and focuses the composer.
- An `edit` prompt shows "Approval needed"; Enter on "Allow once" shows `✓ edit`; Esc instead shows the rejected row.
- Esc while a reply streams stops it; the title no longer says running.
- Ctrl+N then Enter creates "New thread" in the first project with the composer focused; Tab, a
  temp folder path and Enter adds that folder as a project; a missing path shows the error.
- `projects.test.ts`: `~` and relative paths resolve; a file or a missing path is an error;
  `listFolders` filters by prefix, follows folder symlinks, hides dot folders until `.` is typed.
- In the new-thread screen ↓ → goes into a folder and Enter opens the highlighted one.
- F3 after an approved edit shows the diff screen; F1 shows help with "Ctrl+C"; Esc returns from both.
- In standard mode Ctrl+J adds a line and does not send; in both modes Alt+Enter does the same.
- In the sidebar: `a`, type a name, Enter shows the new group header; `m` on a thread, pick the
  group, Enter shows the thread under it; Enter on a group header hides its threads.
- Key modes: in Vim mode `j` moves the sidebar cursor and Ctrl+L focuses the transcript; in
  standard mode `j` does nothing in the sidebar; F2, choose Vim, Esc changes the help screen.
- Mouse (through `mockMouse` if the test renderer has it, WARN: unverified): clicking the sidebar
  moves `▸` to Threads; clicking a group header collapses it.
- With no threads the start text shows; `/` then a title shows only matching threads; `c` in the
  transcript shows "Copied" or "Copy not supported here".
- Ctrl+C destroys the renderer and calls `dispose` on a spy agent.

## 11. Build steps

Each step ends with `bun test` and `bun check` passing and `bun dev` running. Build one step at a
time, and one feature at a time inside a step.

0. ✓ **Layout.** `MainScreen`, `Pane`, `Sidebar`, `Transcript`, `Composer`, `StatusBar`, dark and
   light themes, size guard. Done before this spec was aligned.
1. ✓ **State.** (reducer and its tests; groups, filter, settings, notice and drafts come with
   steps 3, 5 and 6) Extend `state/types.ts` and `state/seed.ts` to section 7; add `state/reducer.ts`
   with its tests. The app is untouched.
2. ✓ **Agents.** Extend `agents/types.ts` to section 8; add `buffer.ts` and `mock.ts` with their
   tests. No UI change.
3. ✓ **Wire up.** (Screens keep getting data through props, the code's rule; `Screens` in `app.tsx`
   reads the store and passes it on. Drafts stay a ref in `app.tsx`, so typing never re-renders.) Add `state/store.tsx`. `app.tsx` keeps the layout but reads state from the
   provider and sends through the mock agent; remove the inline fake agent (`HACK:` in `app.tsx`).
   `MainScreen` reads the store instead of props. Update the existing tests.
4. **Split and style.** Add `MessageView`, `glyph` in `theme.ts`, `keys.ts` feeding the status bar,
   the three-pane focus cycle with `transcript`, Ctrl+B, Ctrl+N and `+ New thread`. Focus tests.
5. **Input: key modes, mouse, settings.** `state/settings.ts` with tests, `SettingsScreen`, F2,
   both keymaps in `keys.ts`, directional focus keys, F12 for logs and F3 for diff, kitty keyboard
   on, `useMouse: true` and `autoFocus: false`, `Pane` `onFocus` click. Key mode and mouse tests.
   Test Ctrl+H/J/L and Ctrl+arrows in your own terminal (WARNs in 5.1 and 5.3).
6. ✓ **Groups.** (the sidebar filter `/`, E-05, came in SPEC-v1 step 7) Group actions in the reducer and `state/sidebar.ts`, with tests first. Then the
   hand-built `Sidebar` with group headers and its keys, then `GroupNameScreen` and
   `MoveThreadScreen`. Seed data gets two groups and one ungrouped thread. Sidebar filter `/`
   (E-05), mouse on rows and headers.
7. **Rich transcript and composer.** The blocks of `docs/DESIGN-transcript.md`: prompt bar, thinking,
   markdown replies, tool rows with folded output, the live tool-run row, inline diff preview, images, errors,
   turn footer, block cursor and folding. `Composer`
   with the textarea, drafts per thread, Enter and new-line keys. Message times (E-01), turn timer
   (E-02), copy last reply (E-06).
8. **Approvals and cancel.** `ApprovalBar`, the Esc rules, notification for background approvals
   (E-03). Approval and cancel tests.
9. **Routes.** `NewThreadScreen` (✓ built early), `HelpScreen`, `DiffScreen`, F1, F3, start text when there
   are no threads (E-04). Route tests.
10. **Responsive and finish.** Narrow sidebar rule, size guard, status bar shortening, quit test (✓: quit waits up to 2 s for every `dispose()`, then closes the screen), then
   walk the checklist below at 80x24 and 120x32.

## 12. Acceptance

- [ ] `bun dev` starts on seed data with the composer focused; `bun test` and `bun check` pass.
- [ ] A prompt streams a markdown reply; the frame updates at most about every 30 ms.
- [ ] Two threads can run at once; the sidebar and status bar show which run and which wait.
- [ ] A prompt with `edit` asks for approval; allow and reject both finish the turn.
- [ ] Esc cancels a running turn; Esc never quits; Ctrl+C quits from every screen and leaves the terminal clean.
- [ ] Groups: create, rename, collapse, delete (threads survive), and move a thread between groups;
      a group can hold threads from different projects; a collapsed group still shows ◐ and ◆ counts.
- [ ] Every action works with the keyboard and with the mouse (section 5.5 table).
- [ ] Standard mode is the default; Vim mode is chosen in settings (F2), works at once, and is still
      chosen after a restart.
- [ ] Ctrl+arrows (and Ctrl+H/J/K/L in Vim mode) move focus to the pane in that direction.
- [ ] Enhancements E-01 to E-06 work as section 7 describes, or show their fallback.
- [ ] Ctrl+N and `+ New thread` create a thread; F3 shows a diff in unified and split view; F1 lists every key.
- [ ] Every key in the section 5 table works, and the help screen and status bar come from `keys.ts`.
- [ ] Focus is always visible without colour, and exactly one pane has it.
- [ ] Usable at 80x24 and 120x32; smaller shows the size message; resizing never crashes.
- [ ] No file under `components/` or `screens/` imports `agents/mock.ts`; `agents/` and `state/` have no React except `store.tsx`.
- [ ] No new dependency in `package.json`.

## 13. Decisions

Made while aligning the spec. Change any of them here first, then in the code.

1. **Split view** (two threads side by side, like Orca): not in Phase 1. It needs two real agents
   running at once to be useful, so it is planned after Phase 4 (see PLAN.md backlog). The state
   already allows it.
2. **Projects**: a new thread opens a real folder, chosen on the new-thread screen from the known
   projects or by typing its path (changed 2026-12-16, was seed data only). Projects are kept in
   memory; saving them, and a git worktree per thread, come in Phase 5. The seed project is the
   folder likha was started in.
3. **Keys**: Ctrl+N is new thread, Ctrl+B focuses the sidebar; diff is F3 (decision 11). There is no
   next / previous thread key (removed 2026-12-16): threads are picked in the sidebar. The cost: inside
   the composer Ctrl+N no longer moves the cursor emacs-style; arrow keys still do.
4. **Groups**: one level deep, and a new thread joins the group under the sidebar cursor.
5. **Colours**: amber accent, a dark and a light palette that follow the terminal; no manual toggle.
6. **Naming**: the coding-agent layer is called *agent* everywhere in code (`src/agents/`, `Agent`,
   `AgentId`, `agentId`); PLAN.md's word *harness* means the same thing.
7. **First real agent**: Claude Code, in Phase 2 (PLAN.md "Focus: Claude Code first"). Phase 1 stays
   on the mock, but the mock's events and approval options should feel like Claude Code's, so the
   swap in Phase 2 changes as little UI as possible.
8. **Vim mode**: a setting, standard keys by default. It changes navigation and focus keys (section
   5.3). Modal editing in the composer is later, because its Esc would collide with cancel and
   reject (section 5.4).
9. **Settings file**: settings are the one thing saved in Phase 1, to `~/.config/likha/settings.json`,
   because a key mode that resets on every start is useless. Threads still wait for SQLite in Phase 5.
10. **Mouse**: on by default, through the same `focus` and other actions as the keyboard.
11. **Key changes for Vim mode**: logs move from Ctrl+L to F12, diff from Ctrl+D to F3, and the
    group key from `g` to `a`, in both modes, so one keymap never means two things.
12. **Enhancements E-01 to E-06** are approved and in this spec (message times, turn timer,
    background-approval notification, start text, sidebar filter, copy last reply). E-03 uses
    `triggerNotification` instead of only the bell.
13. **New thread in the UI**: the sidebar's first line is `+ New thread  ^N`, a mouse target, so
   starting a thread is visible without knowing the key. It is not a cursor row. It and Ctrl+N open
   the new-thread screen.
14. **No agent choice yet**: the new-thread screen asks only for the folder. With the mock as the
   only agent an agent list is a wasted step; it comes in Phase 2 with Claude Code.
