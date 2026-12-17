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
| 10 | Live check by the user | restart likha: threads come back and Claude remembers them | To do |
| 11 | Right-click menu on sidebar rows (queued, after the live check) | app tests with `mockMouse` right-click | To do |

TODO: [phase 1] step 11, the right-click menu (researched 2026-12-18 in the OpenTUI 0.9.17 docs and types):
- OpenTUI reports right-click as `event.button === MouseButton.RIGHT` (2); it has no click event, no context
  menu and no popup. The menu is a box with `position: "absolute"`, `top`/`left` from the click, and a high
  `zIndex`; its rows are `Clickable`s, with ↑↓ Enter from the keyboard (`<select>` is keyboard-only).
- Thread row: Rename, Move to group, Delete. Group header: Rename, Delete group. Each item opens the screen
  that exists (rename, move picker, delete confirm). Esc or a click outside closes it; it moves left or up
  at the screen edge.
- FIX: `Clickable` ignores `button`, so a right or middle click on a row acts as a left click. Clicks must
  check `MouseButton.LEFT`.
- WARN: whether Ghostty sends right-clicks to an app with mouse reporting on is unverified; Shift+right-click
  is the terminal's own menu.
- Tests: `mockMouse.click(x, y, MouseButton.RIGHT)`.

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
- WARN: resume with the real adapter is unverified until the user runs
  `bun scripts/probe-claude.ts --resume` (a word in one process, `session/resume` in a second process,
  then it asks for the word; see `resumed` and `remembered` in the summary).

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
