# likha V1 spec: a polished likha that people can use every day

Written 2026-12-18. Decisions by the user, 2026-12-18:

- Remove the demo (seed) data. Mock stays as the second agent, to compare expectation and reality.
- Save projects, groups, threads and messages in SQLite (`bun:sqlite`) in `~/.likha/`.
- Settings move to `~/.likha/settings.json`. likha copies the old `~/.config/likha/settings.json` once,
  and renames the old file to `settings.json.moved`. An existing new file is never overwritten.
- Rename and delete threads (not projects).
- Polish: a welcome screen in a new thread, the thread filter, mouse-wheel scroll, F1 help and a real
  Default agent setting.

Not in V1: git worktrees for each thread, project rename and delete, more agents (PLAN.md Phase 4).

## 1. Steps

One commit each. Each step is tested without a real `claude`, except 10.

| # | Step | Done when | Status |
|---|---|---|---|
| 1 | This spec | — | ✓ |
| 2 | Remove the seed data and its HACK; a first start is empty | the sample data is a test fixture only; a test for the empty start | ✓ (`app.test.tsx`) |
| 3 | Save and load in `~/.likha/likha.db`; settings move to `~/.likha` | restart in a test: everything comes back; open turns load as ended | ✓ (`db.test.ts`, `app.test.tsx`) |
| 4 | Resume the agent's session after a restart (`session/resume`) | fake-agent test; then a probe run by the user | ✓ (tests); probe: to run by the user |
| 5 | Welcome screen in a new, empty thread | app test | ✓ (`app.test.tsx`) |
| 6 | Rename and delete threads; delete asks first | reducer and app tests; the database row goes | ✓ (`reducer.test.ts`, `app.test.tsx`, `db.test.ts`) |
| 7 | Thread filter: a basic search on the title and the project name (E-05) | app test | ✓ (`reducer.test.ts`, `app.test.tsx`) |
| 8 | Mouse-wheel scroll in the transcript and the sidebar | app test with `mockMouse` | ✓ (`app.test.tsx`) |
| 9 | F1 help screen; a saved Default agent setting | app tests | ✓ (`app.test.tsx`, `settings.test.ts`) |
| 10 | Live check by the user | restart likha: threads come back and Claude remembers them | ✓ (user, 2026-12-18) |
| 11 | Right-click menu on sidebar rows | app tests with `mockMouse` right-click | ✓ (`app.test.tsx`, `reducer.test.ts`) |
| 12 | Queue follow-ups while a turn runs; Send now interrupts (section 7) | reducer and app tests with the mock agent | ✓ (`reducer.test.ts`, `app.test.tsx`) |
| 13 | Steer a running turn, only for agents that can (section 7) | fake-agent, reducer and app tests; `probe-claude.ts --steer` by the user | ✓ (real Claude checked by the user, 2026-12-18) |

Step 11, the right-click menu (researched 2026-12-18 in the OpenTUI 0.9.17 docs and types; built 2026-12-18):
- OpenTUI reports right-click as `event.button === MouseButton.RIGHT` (2); it has no click event, no context
  menu and no popup. The menu is a box with `position: "absolute"` in the thread list, one line below the
  click, moved left or up to stay inside the list; its rows are `Clickable`s, with ↑↓ (or j k) and Enter.
- Thread row: Rename, Move to group, Delete. Group header: Rename, Delete group. Ungrouped has no menu.
  Each item opens the screen that exists (rename, move picker, delete confirm), as the r, m and x keys.
- The menu is `AppState.sidebarMenu` (not saved), so the app's Esc closes it and keeps the focus. A click on
  another row, a cursor move, a route or a focus change to another pane closes it too (`closesMenu` in the
  reducer).
- `Clickable` takes the button from mouse-down: `onClick` is the left button only, `onRightClick` the right.
- Ghostty sends right-clicks to likha: checked by the user (2026-12-18). Shift+right-click is the
  terminal's own menu.
- Tests: `app.test.tsx` (right-click menu) and `reducer.test.ts` (sidebar-menu).

## 2. How T3 Code saves threads (checked 2026-12-18, DeepWiki on `pingdotgg/t3code`)

- One SQLite database in its home folder, WAL journal, `synchronous=NORMAL`, foreign keys on.
- Event-sourced, with projection tables written in the same transaction. likha does not need events:
  it saves the state that the reducer already has.
- A thread keeps: id, project, title, agent and model, runtime and interaction mode, branch and
  worktree, and the agent's own thread or session reference.
- After a restart, Claude continues with the SDK's `resume` option and the saved session id; Codex uses
  `thread/resume`. The transcript that T3 Code shows comes from its own database, not from the agent.

likha does the same: its own database shows the transcript, and the agent's session id resumes the
agent's memory (step 4).

## 2a. Resume (step 4)

- Just before `session/prompt`, when the session's id is not the thread's saved id, the agent emits
  `{ type: "session", sessionId }`; the reducer keeps it as `Thread.sessionId` and `threads.session_id`
  saves it. The store sends it in each `PromptRequest`. Not earlier: Claude Code keeps a session from its
  first prompt, so a session cancelled before it could not be resumed (review, 2026-12-18).
- Deleting a thread calls `agent.forget(threadId)`: the agent drops the thread's session and sends
  `session/close` when `initialize` advertised `sessionCapabilities.close`.
- A thread with a saved session and no session in the running adapter: if `initialize` advertised
  `sessionCapabilities.resume`, likha sends `session/resume` `{ sessionId, cwd, mcpServers: [] }`. The
  answer has no new id, only `modes` (its `currentModeId` is the session's mode, as after `session/new`).
- If resume fails or is not advertised, the agent emits `{ type: "notice", text }` ("Could not resume the
  earlier session (…). This is a new session; the agent does not remember this thread."), then makes a new
  session and emits `session`. A notice is a muted transcript line (`Message` role `notice`); it does not
  end the turn.
- Resume with the real adapter: checked by the user in the step 10 live check (2026-12-18).
  `bun scripts/probe-claude.ts --resume` checks it again (see `resumed` and `remembered` in the summary).

## 3. Files

| Path | What |
|---|---|
| `~/.likha/likha.db` | projects, groups, threads, messages |
| `~/.likha/settings.json` | the settings (the same JSON as before) |

`LIKHA_HOME` replaces `~/.likha`, for tests and for a second, separate likha.

## 4. Tables (step 3)

`PRAGMA user_version` is the schema version (1). A higher version than likha knows stops the start
with an error, so an old likha never damages a newer database.

| Table | Columns |
|---|---|
| `projects` | `id` PK, `name`, `path` UNIQUE |
| `groups` | `id` PK, `name`, `collapsed`, `position` |
| `threads` (in insertion order, `rowid`) | `id` PK, `project_id` → projects, `group_id` → groups (ON DELETE SET NULL), `title`, `agent_id`, `status`, `permission`, `plan`, `session_id` (the agent's, step 4), `updated_at` |
| `messages` | `thread_id` → threads (ON DELETE CASCADE), `seq`, `json`; PK (`thread_id`, `seq`) |
| `meta` | `key` PK, `value`: `active_thread_id`, `ungrouped_collapsed` |

A message is saved as JSON, because `Message` is a union of eight shapes. Image bytes are saved as
base64.

## 5. When likha saves

- A thread is saved when it changes and it is not running. A running turn is saved when it ends, so a
  streamed reply is not written for each piece of text.
- A thread's messages are written again in one transaction (delete, then insert).
  `shortcut: rewrites all messages of the thread, change to append-only if long threads get slow.`
- Projects, groups and the meta rows are saved when they change.
- On quit, likha saves every thread, also the running ones.

## 6. Loading

- A thread that was running or waiting loads as ended: open tool calls become failed, streaming
  messages end, the approval goes, and a `turn-end` footer with reason `cancelled` is added.
- The folder likha starts in becomes a project if it is not one already (Phase 1, decision 2).
- No threads: the main screen shows the empty state, and Ctrl+N opens the new-thread screen.

## 7. Queue and steer (steps 12 and 13)

Added 2026-12-18. Today Enter does nothing while a thread runs (the text stays in the composer) and Esc
cancels. Every other orchestrator we checked (T3 Code, Paseo, Orca, Conductor, Codex CLI, OpenCode, Zed)
lets you send a follow-up during a turn. Library or scratch: scratch. It is likha state plus the
`cancel` we already have; no library does this.

Words:
- **Queue**: the prompt waits, and likha sends it when the turn ends. Works with every agent.
- **Send now**: likha cancels the turn, then sends the prompt. Works with every agent.
- **Steer**: the agent takes the prompt into the running turn, without a cancel. Only some agents can.

Step 12, queue and Send now:
- Enter while the thread runs (or waits for an approval) adds the text to the thread's queue and clears
  the composer. When the thread is idle, Enter sends as today.
- The queue shows above the composer, one row each: the first line of the prompt, then `Send now`,
  `Edit` and `Delete` as `Clickable`s. Edit moves the text back to the composer and removes the row.
- Send now cancels the turn and sends that prompt when the turn reports `done` (`cancelled`).
- A turn that ends with `end` sends the first queued prompt; the rest wait for the next turn.
- A turn that the user cancels with Esc, or that fails, does not send the queue. The rows stay, and the
  user sends one with Send now.
- One queue for each thread, kept in memory like the drafts.
  The queue is saved in the `queue` table and comes back after a restart; it is not sent by itself
  (feedback.md E2, 2026-12-18).
- The composer title says `Prompt · agent is working · Enter queues · Esc cancel`.
- Built 2026-12-18 in `QueueList.tsx`, `store.tsx` (`queue`, `sendNow`) and the reducer (`queue-add`,
  `queue-remove`). The queue shows only with the composer, not while an approval waits.
- Keys (2026-12-18): ↑ from an empty prompt picks the last queued row (`AppState.queuePick`, not saved); ↑↓
  move, Enter sends it now, s steers it, e edits it, x deletes it, Esc goes back to the prompt and does not
  cancel the turn. Any other key goes back to the prompt too.
- Tests: queue two prompts with the mock agent and see them run in order; Send now cancels and sends;
  Esc keeps the queue; Edit and Delete; each thread has its own queue.

Step 13, steer (built 2026-12-18):
- claude-agent-acp 0.118.1 has a steering extension (its `v1/steering.js` and `v1/acp-agent.js:1966-2110`):
  `initialize` answers `_meta.steering.supported: true`, and the request `_session/steering`
  `{ sessionId, prompt, _meta: { steering: { idleBehavior: "promptRequired" } } }` answers
  `{ outcome: "injected" }` when a turn runs, else `{ outcome: "promptRequired" }` and starts nothing.
  Claude Code takes the message at its next tool boundary (`priority: "next"`), or after an open
  approval (`"later"`). The running `session/prompt` ends only after the steered work; its reply
  streams in the same turn.
- A steer while the turn still starts waits until likha has sent `session/prompt`, then tries again
  while the adapter answers `promptRequired` (it has not queued the prompt yet). Before this fix, a
  restarted thread (`session/resume` first) queued every follow-up (user report, 2026-12-18).
- `Agent` has `canSteer` (the ACP agent: true until `initialize` says otherwise; Mock: true) and
  `steer(threadId, text): Promise<boolean>`. Not taken: the store queues the prompt, or sends it if the
  turn ended meanwhile. Taken: the reducer's `user-steer` adds the prompt to the transcript; the turn goes on.
- UI, as T3 Code (checked 2026-12-18, DeepWiki on `pingdotgg/t3code`: `ChatComposer.tsx`,
  `TimelineUserMessageRow.tsx`, `contracts/src/settings.ts`):
  - F2 › Threads › "Follow-up" (`followUp`): Steer (default, as T3 Code) or Queue. Enter does it while a
    turn runs; Cmd+Enter or Ctrl+Enter does the other one. An agent that cannot steer always queues.
  - The keys need the kitty keyboard protocol (likha turns it on; Ghostty has it). Other terminals send a
    plain Enter, so there the `Steer` button on a queue row is the other way.
  - A steered prompt waits above the composer, stacked over the queue, as `Steer · waiting to be read`.
    When it is read, it moves into the transcript with the badge `Steer`, or `Steer · not read` when the
    turn is cancelled or fails first (user request, 2026-12-18).
  - WARN: T3 Code gets "read" from its provider (`steer.updated`); claude-agent-acp sends the client
    nothing when Claude Code reads a steer. likha guesses: read at the next finished tool call (Claude Code
    reads steers at tool boundaries) or when the turn ends well (`SteerStatus` in `state/types.ts`).
- Checked with real Claude by the user (2026-12-18). `bun scripts/probe-claude.ts --steer` (billed)
  checks it again; `steered: true` means it works.
- NOTE: the prompt shows in the transcript when the agent takes it, but Claude Code reads it only at the
  next tool boundary, so some text of the earlier reply can come after it.

