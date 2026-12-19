# likha Phase 1: features and enhancements

This document is written in ASD-STE100 Simplified Technical English style: short sentences, active
voice, one instruction in each sentence, and one meaning for each term.

The full specification is `docs/SPEC-phase1.md`. If this document and the specification do not
agree, the specification is correct.

## 1. Terms

| Term | Meaning |
|---|---|
| Agent | A coding-agent program that likha controls. In Phase 1, the agent is a mock. |
| Thread | One conversation with one agent in one project. |
| Turn | One prompt and the full reply of the agent to that prompt. |
| Approval | A request from the agent for permission before it edits or runs something. |
| Group | A folder of threads in the sidebar. A group is not related to a project. |
| Pane | One bordered area of the screen: the sidebar, the transcript or the prompt. |

## 2. Scope

Phase 1 makes the full user interface. It uses a mock agent and sample data.

Phase 1 does not:

- Start real agents.
- Create git worktrees.
- Save data to a database. All data is lost when likha stops.

## 3. Features

The status column shows the condition of each feature now:

- **Done**: the feature is in the code. F-02, F-03, F-04, F-07, F-13 and F-48 have tests now. Tests for the other
  done features are in section 10 of the specification.
- **Partial**: some of the feature is in the code.
- **To do**: the feature is not in the code.

The step column shows the build step in section 11 of the specification.

### 3.1 Screen and layout

| ID | Feature | Step | Status |
|---|---|---|---|
| F-01 | The screen has three panes and a status bar: sidebar, transcript, prompt. | 0 | Done |
| F-02 | The sidebar is 30 columns wide. It is visible when the terminal is 90 columns or wider. | 0 | Done |
| F-03 | When the terminal is smaller than 80x24, likha shows one message with the minimum size. | 0 | Done |
| F-04 | Below 90 columns, the sidebar uses the full width while it has the focus. | 10 | Done |
| F-05 | The status bar shows key hints and the number of running and waiting threads. | 4 | Done |

### 3.2 Focus and keys

| ID | Feature | Step | Status |
|---|---|---|---|
| F-06 | One pane has the focus at a time. The focused pane has a heavy border and the symbol `▸`. | 0 | Done |
| F-07 | Tab moves the focus to the next pane. Shift+Tab moves it to the previous pane. | 4 | Done |
| F-07a | Ctrl+arrow keys move the focus to the pane in that direction. | 5 | To do |
| F-08 | One file, `keys.ts`, contains all keys. The status bar and the help screen use this file. | 4 | To do |
| F-09 | Esc goes back, rejects an approval, or cancels a turn. Esc never stops likha. | 8 | Done |
| F-10 | Ctrl+C stops likha from all screens and restores the terminal. | 0 | Done |
| F-11 | F12 shows or hides the log panel. | 5 | Done |

### 3.3 Threads

| ID | Feature | Step | Status |
|---|---|---|---|
| F-12 | The sidebar shows all threads. Each thread shows its status symbol, title, project and agent. | 1–4 | Done |
| F-13 | The sidebar shows "+ New thread" at the top. A click on it starts a new thread. | 4 | Done |
| F-14 | Ctrl+N opens the new-thread screen. The path starts at `~/` and a list shows the folders in it. The user goes into folders with the arrow keys, types a path, or selects a known project. The new thread works in that folder. | 9 | Done |
| F-15 | The first prompt gives the title of a new thread (the first 40 characters). | 1 | Done |
| F-16 | A thread that gets new events in the background shows the symbol `•` (unread). Selecting it clears the symbol. | 1 | Done |

### 3.4 Groups

| ID | Feature | Step | Status |
|---|---|---|---|
| F-17 | The sidebar shows groups as folders. Threads without a group are under "Ungrouped". | 6 | Done |
| F-18 | Press `a` in the sidebar to add a group. Press `r` to change the name of a group. | 6 | Done |
| F-19 | Press Enter or Space on a group to collapse or expand it. | 6 | Done |
| F-20 | A collapsed group shows the number of running and waiting threads in it. | 6 | Done |
| F-21 | Press `m` on a thread to move it to a different group. | 6 | Done |
| F-22 | Press `x` on a group to delete it. The threads in the group stay. They go to "Ungrouped". | 6 | Done |

### 3.5 Prompt and transcript

| ID | Feature | Step | Status |
|---|---|---|---|
| F-23 | The prompt accepts more than one line. Enter sends. Ctrl+J or Shift+Enter starts a new line. | 7 | Done |
| F-24 | Each thread keeps its own draft prompt. | 7 | Done |
| F-25 | The agent reply streams into the transcript as markdown, with code blocks. | 7 | Done |
| F-26 | The transcript shows each tool call on one line: status, kind, file and changed lines. | 7 | Done |
| F-27 | The transcript shows errors on a line that starts with "Error:". | 7 | Done |
| F-52 | Your prompts have a bar on the left. The agent's thinking, its tool calls and their output fold and unfold with `[`, `]` and Enter, or a click. Images show in the transcript. See `docs/DESIGN-transcript.md`. | 7 | Done (look; live data in steps 2–3) |
| F-53 | Each thread has a permission mode: Supervised (ask before commands and file changes), Auto-accept edits (auto-approve edits, ask before other actions), Auto (supported providers approve routine actions; others still ask), Full access (no prompts). The status bar shows it; Ctrl+P or a click changes it. | 1 | Done (look; passed to agents in Phase 2) |
| F-28 | likha collects streamed text and updates the screen not more than one time in 30 ms. | 2 | Done |

### 3.6 Mock agent

| ID | Feature | Step | Status |
|---|---|---|---|
| F-29 | The mock agent uses the same `Agent` interface as the real agents in Phase 2. | 2 | Done |
| F-30 | A prompt with the word `edit` gives tool calls and an approval request. | 2 | Done |
| F-31 | A prompt with the word `fail` gives an error. Other prompts give a markdown reply. | 2 | Done |
| F-32 | The events and approval options of the mock agent are the same as those of Claude Code. | 2 | Done (approval ids and labels of claude-agent-acp 0.118.1; commands ask in Supervised and Auto-accept edits; the plan-mode exit approval waits for Phase 2) |

### 3.7 Approvals and cancel

| ID | Feature | Step | Status |
|---|---|---|---|
| F-33 | When the agent asks for approval, the approval bar replaces the prompt. | 8 | Done (look; the mock answers it in step 8) |
| F-34 | The approval bar has three options: Allow once, Always allow, Reject. | 8 | Done |
| F-35 | Esc on the approval bar rejects the request. | 8 | Done |
| F-36 | Esc while a turn runs cancels the turn. | 8 | Done |

### 3.8 Other screens

| ID | Feature | Step | Status |
|---|---|---|---|
| F-37 | F3 shows the diff of the last edit, in unified or split view. | 9 | Done (2026-12-19: the edit at the block cursor, else the one waiting for approval, also a child's, else the latest; one view per file; ←→ or Tab switch the view) |
| F-38 | F1 shows the help screen with all keys. | 9 | To do |
| F-39 | Esc on any screen goes back to the main screen. | 9 | To do |

### 3.9 Keyboard modes, mouse and settings

| ID | Feature | Step | Status |
|---|---|---|---|
| F-43 | likha has two keyboard modes: standard and Vim. Standard is the default. | 5 | To do |
| F-44 | F2 opens the settings screen. The user selects the keyboard mode there. | 5 | Partial (screen done; key mode with step 5) |
| F-45 | likha saves the settings in `~/.config/likha/settings.json`. The settings stay after a restart. | 5 | Done |
| F-46 | In Vim mode, j and k move, gg and G go to the top and bottom, h and l collapse and expand. | 5 | To do |
| F-47 | In Vim mode, Ctrl+H, Ctrl+J, Ctrl+K and Ctrl+L move the focus to the pane in that direction. | 5 | To do |
| F-48 | A mouse click on a pane gives the focus to that pane. | 5 | Done |
| F-49 | A mouse click selects threads, collapses groups, opens diffs and chooses approval options. | 6–9 | Partial (threads, group headers, approval options; diffs with F3 later) |
| F-50 | The mouse wheel scrolls the sidebar, the transcript, the help screen and the diff. | 5 | To do |
| F-51 | A click on "F1 help" or "F2 settings" in the status bar opens that screen. | 5 | To do |

WARNING: Some terminals send the same signal for Ctrl+H and Backspace, and for Ctrl+J and Enter.
likha turns on the kitty keyboard protocol to prevent this. macOS Terminal does not support this
protocol. Test these keys in your terminal.

WARNING: macOS uses Ctrl+Left and Ctrl+Right for Mission Control. The terminal does not get these
keys. Use Tab, Ctrl+B or the mouse, or turn off the macOS shortcut.

### 3.10 Theme

| ID | Feature | Step | Status |
|---|---|---|---|
| F-40 | likha has a dark and a light theme. It uses the theme of the terminal. | 0 | Done |
| F-41 | Code blocks have syntax colours that agree with the theme. | 7 | Done |
| F-42 | Status and focus never use colour only. Each status has its own symbol. | 4 | Done |

## 4. Enhancements

These enhancements are approved (2026-12-16). They are in the specification, in sections 4, 5
and 7. The step column shows the build step.

Size: **S** is less than one hour. **M** is a half day or less.

| ID | Enhancement | Why it helps | Size | Step |
|---|---|---|---|---|
| E-01 | Show the time of each message. | You can see when the agent replied. Step 1 adds the time field to `Message`. Step 7 shows it. | S | 1, 7 |
| E-02 | Show the time that the current turn has run, in the transcript title. | You can see a turn that has stopped. | S | 7 |
| E-03 | Show a terminal notification when a thread that is not active asks for approval, finishes or fails (each can be turned off in settings). Done; no bell fallback (see the spec, section 7). | An orchestrator runs many threads. You must know when one waits for you. | S | 8 |
| E-04 | Show a short help text when no thread exists: "Ctrl+N starts a thread. F1 shows all keys." | A new user knows what to do first. | S | 9 |
| E-05 | Press `/` in the sidebar to filter threads by title. | With many threads and groups, you find a thread quickly. | M | 6 |
| E-06 | Copy the last agent reply to the clipboard. | You can paste the reply into another program. | M | 7 |

WARNING: E-03 and E-06 use OpenTUI functions that exist (`triggerNotification` and
`copyToClipboardOSC52`). Some terminals do not support them. For E-06 likha shows the text "Copy not
supported here". E-03 has no fallback: OpenTUI cannot write a bell safely.

## 5. Start Phase 1

Do these steps in sequence. After each step, do a check: `bun test` and `bun check` pass, and
`bun dev` starts.

1. Do step 1 of the specification: extend `src/state/types.ts` and `src/state/seed.ts`. Add
   `src/state/reducer.ts`.
2. Write `src/state/reducer.test.ts` before or with the reducer.
3. Do steps 2 to 10 in sequence. Do one feature at a time.
4. At the end, examine all items in section 12 of the specification.
