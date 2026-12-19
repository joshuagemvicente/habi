# likha V1 enhancements: feedback and plan

Written 2026-12-18. Ideas from comparing likha with other orchestrators (T3 Code, Orca, Paseo, OpenCode,
Codex CLI, Claude Squad). The storage facts come from DeepWiki summaries of each repository, not from
reading their code. Each item: what we saw, what likha does now, the plan, library or scratch, tests.

| # | Item | Size | Status |
|---|---|---|---|
| E1 | SQLite write-ahead log (WAL): finish the setup | small | ✓ |
| E2 | Save the queue, so it survives a restart | small | ✓ |
| E3 | Save only new messages (append), not the whole thread | medium | Later, only if saves get slow |

Order: E1, then E2. One commit each. E3 waits for a real slow case.

## E1. Write-ahead log

Seen: T3 Code, Orca and Paseo turn on WAL (Orca with `synchronous=FULL`, T3 Code with `NORMAL`).

likha now: WAL is already on. `openDb` (`src/state/db.ts:15`) sets `journal_mode = WAL`,
`synchronous = NORMAL` and `foreign_keys = ON`. Two small gaps remain:

1. likha never closes the database. `quit` (`src/state/store.tsx`) saves, but does not call
   `db.close()`. On a clean close SQLite moves the log into `likha.db` and deletes `likha.db-wal`;
   without it, the log stays until the next start.
   Plan: `quit` calls `props.db?.close()` after the last save.
2. Two likha windows on the same `~/.likha/likha.db`: a write that meets the other's lock fails at
   once with `SQLITE_BUSY`, and that save is lost (it is only logged).
   Plan: `PRAGMA busy_timeout = 2000` in `openDb`, so a write waits up to 2 s for the lock.
   WARN: two likha windows still overwrite each other's threads (each saves its own state, the last
   write wins). Busy timeout only stops the lost saves. One likha at a time stays the rule for V1.

Library or scratch: scratch. Two lines in likha; WAL and busy timeout are SQLite settings.

Tests (`db.test.ts`): `PRAGMA journal_mode` returns `wal` and `PRAGMA busy_timeout` returns 2000 on a
temporary file database; after quit, `likha.db-wal` is gone (`app.test.tsx`).

Done 2026-12-18. NOTE: on macOS, SQLite keeps an empty `likha.db-wal` (0 bytes) after a clean close.
The log is still moved into `likha.db`, so the test checks "gone or empty".

## E2. Save the queue

Seen: Paseo keeps queued messages in SQLite tables, next to its timeline.

likha now: `AppState.queues` (thread id → prompts) is in memory only (SPEC-v1 step 12: "a restart
loses the queue"). Steers (`Thread.steers`) are not saved either.

Plan:
- Schema version 2: a new table, made by `CREATE TABLE IF NOT EXISTS` in `openDb`, so an old
  database gets it at the next start:
  `queue (thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE, seq INTEGER NOT NULL,
  text TEXT NOT NULL, PRIMARY KEY (thread_id, seq))`. Bump `version` to 2.
- `saveState`: when `prev.queues !== next.queues`, for each thread whose array changed, delete its
  rows and insert the new list (the same pattern as messages). A deleted thread's rows go by the
  cascade.
- `loadState`: read the rows into `queues`, in `seq` order.
- After a restart, a loaded queue is never sent by itself: the thread loads as ended, so the user
  sends with Send now (or Enter on a queued row). This is the same rule as after Esc.
- NOTE: the queue row needs its thread row first (foreign key). A thread is written when it is
  created (idle), so it exists; checked by db.test.ts ("a new thread that never had a turn keeps its
  queue", and "a queue of a thread not written yet does not stop the save").
- Not in E2: steers. An unread steer at quit is lost. NOTE: if users ask, turn unread steers into
  queued prompts on load.

Library or scratch: scratch. One table and about 15 lines in `db.ts`; `bun:sqlite` is already used.

Tests (`db.test.ts`): save two queued prompts, open the database again, both come back in order;
delete one, it stays deleted after a reopen; delete the thread, its rows go. App test: a restart
shows `queued 1` and `queued 2` and sends nothing until Send now.

Done 2026-12-18. The insert has `WHERE EXISTS` on the thread row: a queue of a thread that is not
written yet (a running thread in a test fixture) is skipped and does not stop the rest of the save.
A version 1 database gets the table at the next start (tested).

## E3. Save only new messages (later)

Seen: Codex appends each event to a JSONL file and never rewrites it; OpenCode keeps messages and
their parts in separate rows.

likha now: `writeThread` deletes and rewrites every message of a changed thread (a `shortcut:`
comment in `db.ts`). Fine for normal threads; slow only for very long ones.

Plan, when a save takes long enough to notice: insert only the messages after the last saved `seq`,
and update only the last message (the one that streams). Measure first: time `saveState` on a
thread with 2,000 messages.

Library or scratch: scratch.
