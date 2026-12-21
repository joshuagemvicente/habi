# likha Phase 2 spec: Claude Code through ACP

Written 2026-12-17. Pinned: `@agentclientprotocol/sdk` 2.15.0 and `@agentclientprotocol/claude-agent-acp`
0.118.1 (the SDK version the adapter itself pins). Decisions: `docs/PLAN.md`, Phases 2 and 3.

Goal: a prompt in likha gets a real streamed answer from Claude Code; edits and commands are approved
or rejected in the approval bar; Esc cancels; quitting leaves no process.

Chain: likha → `claude-agent-acp` (child process, stdio, newline-delimited JSON-RPC) → Claude Agent SDK
→ the user's own `claude`.

Source references (`file:line`) are to the adapter's `dist/` folder in
`node_modules/@agentclientprotocol/claude-agent-acp/`. "Verified" means read in that source; live
behaviour is verified only by the probe (section 3), which the user runs.

## 1. Steps

One commit each. Each step is tested without a real `claude` (a fake ACP agent), except 2 and 9.

| # | Step | Done when | Status |
|---|---|---|---|
| 1 | Pinned packages, this spec, an in-memory SDK test | `initialize` works over `ndJsonStream`; `session/update` and `session/request_permission` reach the client | ✓ |
| 2 | `scripts/probe-claude.ts`, run by the user | the WARN rows below are verified or corrected | ✓ (runs 1 and 2) |
| 3 | Pure mapping functions in `src/agents/acp.ts` | one test per row of the tables in section 4 | ✓ (`acp-map.test.ts`) |
| 4 | `createAcpAgent`: sessions and streaming | fake-agent tests for each update kind, stop reason and error | ✓ (`acp-agent.test.ts`) |
| 5 | Approvals and Esc cancel | tests: allow, reject, two queued requests, cancel before and during a prompt | ✓ (`acp-agent.test.ts`) |
| 6 | Process start and stop | after `dispose()` no process of the group is left; a crash gives one `error` | ✓ (`acp-agent.test.ts`) |
| 7 | Agent choice on the new-thread screen (Claude Code first) | the app tests pass with an explicit choice | ✓ (`app.test.tsx`) |
| 8 | A `mode` event (the agent changed its mode) | the status bar shows the mode the agent is really in | ✓ (`acp-agent.test.ts`, `reducer.test.ts`) |
| 9 | Live check by the user | a streamed answer, an approved and a rejected edit, Esc, quit, `pgrep` | ✓ (by the user, 2026-12-18) |

## 2. The SDK client API (verified in the 2.15.0 `.d.ts` files)

There is no `ClientSideConnection` in 2.15.0. The client is a builder from the stable entry point
`@agentclientprotocol/sdk` (ACP v1):

```ts
import { client, ndJsonStream, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";

const connection = client()
  .onNotification("session/update", ({ params }) => { /* route by params.sessionId */ })
  .onRequest("session/request_permission", async ({ params }) => ({ outcome: { outcome: "selected", optionId } }))
  .connect(ndJsonStream(stdinOfChild, stdoutOfChild)); // or .connect(agentApp) in tests, no transport

await connection.agent.request("initialize", { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} });
const { sessionId, modes } = await connection.agent.request("session/new", { cwd, mcpServers: [] });
await connection.agent.request("session/set_mode", { sessionId, modeId: "default" });
const { stopReason } = await connection.agent.request("session/prompt", { sessionId, prompt: [{ type: "text", text }] });
await connection.agent.notify("session/cancel", { sessionId });
connection.close(); // rejects pending requests; connection.closed resolves
```

- `PROTOCOL_VERSION` is 1. likha sets `CLAUDE_AGENT_ACP_PROTOCOL=v1` too (`serve.js:6-17`).
- Notifications are dispatched in order, but async handlers can overlap: the update handler must not
  await before it applies an update.
- Node's `Readable.toWeb()` stream type differs from the global one; a double cast is needed
  (see `scripts/probe-claude.ts`).
- Tests: `src/agents/acp-sdk.test.ts` (renamed from `acp.test.ts`, REVIEW-acp C2). Fake agent on stdio: `src/agents/fixtures/fake-acp-agent.ts`.

## 3. Probe (step 2, the user runs it)

```sh
bun scripts/probe-claude.ts            # approve `touch probe.txt`
bun scripts/probe-claude.ts --reject   # reject it
bun scripts/probe-claude.ts --cancel   # cancel while the approval is open
bun scripts/probe-claude.ts --node     # the same, with the adapter under node
bun scripts/probe-claude.ts --resume   # SPEC-v1 step 4: session/resume in a second process
```

It starts the adapter as likha will (own process group, `CLAUDE_CODE_EXECUTABLE` = the `claude` on PATH,
`CLAUDE_AGENT_ACP_PROTOCOL=v1`) in a new empty temp folder, so no project file changes. It sends
`initialize`, `session/new`, `session/set_mode default`, the prompt "Reply with one word: pong", and the
prompt "Run `touch probe.txt` with the Bash tool. Do nothing else." Then it closes stdin and waits for the exit.
It prints a summary and writes every message to `.probe/claude-<answer>-<time>.jsonl` (ignored by git).
The two prompts are billed like any Claude Code prompt.

Checked against the fake agent (`--adapter "bun src/agents/fixtures/fake-acp-agent.ts"`): all three
answers give the expected stop reasons, and the fake exits on stdin EOF with nothing left in its group.

Run 1 (2026-12-17, Claude Code 2.1.351, adapter under bun):
- Pass: protocol 1, `authMethods` empty, `startMode` `auto`, all five modes, `setModeDefault` ok,
  `prompt1` "pong", exit 0 on stdin EOF. The adapter runs under bun, so `--node` is not needed.
- The probe asked for `echo hi`. Claude Code runs read-only commands without an approval, even in
  `default`, so no `request_permission` came and `--reject`/`--cancel` tested nothing. The prompt is now
  `touch probe.txt`.
- The `claude` child was still in the process group 500 ms after the adapter exited, and it ended
  later by itself. The probe now records `groupEmptyAfterMs`. Step 6 kills the group after the exit.
Run 2 (same day and versions, `touch probe.txt`):
- `request_permission` came in all three runs, with `allow-once` "Yes" and `reject` "No" only. The
  toolCall has `kind` `execute`, `title` the command, `rawInput.command`, `locations` and the description
  as text content.
- allow: `end_turn`, the file was made. reject: `end_turn`, Claude says the call was denied.
  cancel: likha sends `session/cancel` and answers `cancelled`; then `tool_call_update` `failed` and
  `stopReason` `cancelled`.
- No `current_mode_update` came: `set_mode default` before the first prompt took effect and stayed.
- The process group was empty about 3000 ms after the adapter exited (the `claude` child exits late).
- NOTE: `session/new` sends `_auth/status_update` and `auth/status_update` with the account email, and
  the adapter sends `quota/status_update` (plan usage) and `usage_update.cost`. The `.probe/` logs hold
  this data: do not share them.

Send back the printed summary of each run (and the log file if something failed). What to read in it:

| Summary field | Expected | If not |
|---|---|---|
| `claudeVersion` | 2.1.327 or newer | update Claude Code |
| `protocolVersion` | 1 | — |
| `startMode` | `auto` when no `permissions.defaultMode` is set (`session-mode.js:47-49`) | record the real value |
| `availableModes` | `default`, `acceptEdits`, `plan`, and `auto`, `bypassPermissions` when allowed | adjust the mode table |
| `setModeDefault` | `ok` | WARN row 1 fails |
| `prompt1` | `end_turn`, text "pong" | auth or start problem: read `error` and `stderrTail` |
| `permissionRequest` | `allow-once` "Yes", maybe `allow-with-updates`, `reject` "No" | adjust the approval table |
| `prompt2.stopReason` | `end_turn` (allow, reject), `cancelled` (cancel) | adjust step 5 |
| `modeUpdate` | absent (no mode change asked) | record it |
| `exitAfterStdinClose` | an exit code, not `still running` | step 6 must kill the group |
| `leftInProcessGroup` | `none` | step 6 must kill the group |
| `groupEmptyAfterMs` | a number (ms until the group is empty) | step 6 must kill the group |
| runs under bun | `prompt1` works without `--node` | likha starts the adapter with `node` |

## 4. Mappings

### session/update → `AgentEvent`

| ACP update | likha | Source |
|---|---|---|
| `agent_message_chunk`, text | `text` delta | `sdk-to-acp.js:195-205` |
| `agent_message_chunk`, image (`data`, `mimeType`) | `image` with decoded bytes; skipped if only a `uri` | `sdk-to-acp.js:207-216` |
| `agent_thought_chunk` | `thought` delta | `sdk-to-acp.js:221-231` |
| `tool_call` | `tool-call`; kept in a map by `toolCallId` | `tool-calls/renderer.js:144-157` |
| `tool_call_update` | merged into the kept call (updates carry only changed fields), then `tool-call` | `renderer.js:160-171` |
| `plan` | `plan`; entry `content` → `text` | `plans.js:26-28` |
| `available_commands_update` | kept; `agent.commands` returns it (`input.hint` → `hint`) | `slash-commands.js:36-56` |
| `current_mode_update` | `mode`: the reverse of the mode table; `plan` sets plan and keeps the permission; an unknown mode is ignored | `session-mode.js:267-272` |
| `usage_update`, `session_info_update`, `config_option_update`, `user_message_chunk`, others | ignored | |
| stop reason `end_turn` | `done` / `end` | `result-end.js:57-82` |
| stop reason `cancelled` | `done` / `cancelled` | `v1/acp-agent.js:1487` |
| stop reason `max_tokens`, `max_turn_requests`, `refusal` | `error`, kind `other`, "The turn stopped: …" | `result-end.js` |

Updates for a thread with no live turn are dropped.

### Tool calls

| ACP | likha `ToolCall` |
|---|---|
| kind `read`, `edit`, `search`, `execute`, `fetch` | the same |
| kind `think`, `switch_mode`, `delete`, `move`, `other` | `other` |
| status `pending`, `in_progress` | `running` (the adapter sends `in_progress` only on progress, `renderer.js:545-552`) |
| a permission request is open for the call | `pending` |
| the user chose a reject option | `rejected`; a later `failed` does not replace it |
| `completed` / `failed` | `done` / `failed` |
| `title` | `title` (Bash: the command, `reporters/bash.js:21`; Edit: `Edit <path>`) |
| content `text` | added to `output` (Bash output comes this way: likha has no terminal capability, `renderer.js:265-300`) |
| content `diff` (`path`, `oldText`, `newText`) | `diff`: old lines `-`, new lines `+`, one hunk (`reporters/file-edit.js:17-33`) |

### session/request_permission → `ApprovalRequest`

| ACP | likha |
|---|---|
| `toolCall.toolCallId`, `toolCall.title` | `toolCallId`, `title` |
| `options[].optionId`, `.name` | `id`, `label` |
| kind `allow_once`, `allow_always` / `reject_once`, `reject_always` | `allow` / `reject` |
| `respond(optionId)` | `{ outcome: { outcome: "selected", optionId } }` |
| cancel or dispose while open | `{ outcome: { outcome: "cancelled" } }` (`v1/acp-agent.js:7598-7609`) |

Option ids (`permissions/options/shared.js:1-25`): `allow-once` "Yes", `allow-with-updates` "Yes, and
don't ask again for …" (only when Claude Code suggests a rule: run 2 had none for `touch`), `reject`
"No"; for skills `allow-skill-exact` and `allow-skill-prefix`; ExitPlanMode: `exit-plan-auto`, `exit-plan-bypass`,
`exit-plan-accept-edits`, `exit-plan-default`, `reject` "No, keep planning". Two requests can be open at
once (parallel tools): likha shows them one at a time, because `Thread.approval` holds one.

### Permission mode and plan → session mode (`session/set_mode`)

| likha | Adapter mode | Source |
|---|---|---|
| `supervised` | `default` | verified |
| `auto-edits` | `acceptEdits` | verified |
| `auto` | `auto` (missing when settings turn it off; on a model without it, runs as `acceptEdits`) | `session-mode.js:197-224` |
| `full` | `bypassPermissions` (missing as root or when settings turn it off) | `permissions/modes.js:2-3` |
| `plan: true` | `plan`, over the permission mode | verified |

likha sets the mode before a prompt when it differs from the session's mode, because a new session can
start in `auto`. likha never answers an approval by itself.

When the agent changes its own mode (for example, it leaves plan mode after an `exit-plan-*` answer), the
`mode` event sets the thread's permission and plan, so the status bar shows the real mode. likha also keeps
the session's mode, so the next prompt sets the mode again when the thread's mode differs.

Verified by the user's live check (step 9, 2026-12-18), in the app with real Claude Code:

- A streamed answer, an approved and a rejected edit, and Esc during an approval all work.
- After quit, `pgrep -fl claude-agent-acp` shows nothing.
- In plan mode, an edit gives the leave-plan approval. "Yes, auto-accept edits" gives auto-edits, "Yes, ask
  each edit" gives supervised, and "No, keep planning" keeps plan. The next prompt keeps that mode.

Verified by the probe (run 2): `set_mode` before the first prompt takes effect, and no mode update
follows. likha shows the options that the agent sends, so a list of two or three both work.

- WARN: unverified with the real adapter: an unavailable mode is rejected with `-32602`. likha does not
  depend on the code: any `set_mode` failure ends the turn with the agent's message (step 4 test).

### Errors

| Adapter | likha |
|---|---|
| `-32003`, `data.errorKind: "rate_limit"`, optional `data.resetsAt` (`quota-status.js:232-242`) | `error`, kind `usage-limit`, with the reset time |
| `-32000` auth required (`startup-failure.js:37-44`) | `error`, kind `auth`: "Not signed in. Run `claude`, then /login, and send again." |
| `-32603` with `data.errorKind` (`overloaded`, `billing_error`, …) | `error`, kind `other`, the adapter's message |
| process exit or closed connection | `error`, kind `other`, with the exit code and the last stderr lines |
| `session/new` answered (not a stream update) | `session` with the new `sessionId`; the thread saves it (SPEC-v1 step 4) | |
| `session/resume` failed or not advertised | `notice` "Could not resume the earlier session (…)", then `session/new` and `session` | SPEC-v1 step 4 |

## 5. Process

- Started at the first prompt: one adapter process for all threads, one session per thread.
- `initialize` with protocol 1 and no client capabilities (no fs, terminal or elicitation; the adapter
  then turns off AskUserQuestion, `v1/acp-agent.js:8341`).
- Command: `[process.execPath, <adapter>/dist/index.js]` (or `node`, if the probe says bun fails).
  Env: `CLAUDE_CODE_EXECUTABLE` = `Bun.which("claude")`, `CLAUDE_AGENT_ACP_PROTOCOL=v1`.
- `detached: true`: the adapter leads its own process group; quit kills the group. The adapter also
  exits on stdin EOF (`index.js`).
- stderr is piped and its last 20 lines kept; never inherited, because it would draw over the TUI.
- A crash gives an `error` to each live turn; the next prompt starts a new process and session.
- A command that cannot start gives an `error`; the next prompt tries again.
- Stop (`dispose`): close stdin, wait up to 1 s for the exit, SIGTERM the group, wait up to 0.5 s, then
  SIGKILL the group. This is less than the 2 s quit time (`store.tsx`).

## 6. Not in Phase 2

Codex and OpenCode (Phase 4), a terminal pane, nested subagent output. Saved sessions and resume were
built in SPEC-v1 steps 3 and 4. AskUserQuestion forms and slash commands moved to section 7.

## 7. Phase 2 enhancements (planned 2026-12-18, not started)

Requested by the user on 2026-12-18. Steps 15 to 23 are ideas from T3 Code, Paseo, Orca and Warp (checked
on the web on 2026-12-18; the T3 Code items come from a third-party cheat sheet, flaviocopes.com/t3-code-cheat-sheet,
because its own guide page returned 410). One commit each, as in section 1. Adapter facts are read in
claude-agent-acp 0.118.1 `dist/`, so live behaviour still needs a probe run by the user.

| # | Step | Done when | Status |
|---|---|---|---|
| 10 | UI/UX: the small items below | app tests for each | ✓ done 2026-12-20 (10a–10d below) |
| 11 | `/` commands: typing `/` in the composer lists the agent's commands; Tab or Enter picks one | app test with the mock's commands; probe: Claude's list shows | ✓ built 2026-12-19; probe pending |
| 12 | Image pasting: a pasted image goes in the prompt as an ACP `image` block | fake-agent test: the block reaches the agent; probe: Claude describes the image || ✓ built 2026-12-19, probe pending |
| 13 | Saved sessions: open an earlier Claude Code session in a new thread (`session/list`, then load it) | fake-agent test; probe: the old messages show | ✓ built 2026-12-20 (e6a391d), probe pending |
| 14 | The harness's questionnaire tool (Claude's AskUserQuestion): show its questions as a form, send the answers back | fake-agent test with a form elicitation; probe: Claude asks, the answer reaches it | ✓ built 2026-12-19 (09d36f3), probe pending |
| 15 | Notify when a turn ends or an approval waits, in a thread that is not shown | app test: the notifier gets one call each; live check by the user || ✓ built 2026-12-16 (042eda2), live check pending |
| 16 | Context and usage: the context window, tokens used and the limit reset time | fake-agent and reducer tests; probe: Claude's usage shows | ✓ built 2026-12-20 (f1c692f), probe pending |
| 17 | `@` file mentions: typing `@` in the composer lists the project's files | app test with a fixture folder | ✓ built 2026-12-20 (11d5631); probe pending |
| 18 | Model and effort picker for each thread (pulled forward from SPEC-v2 step 3) | fake-agent and app tests; probe: Claude lists its models | ✓ built 2026-12-20 (b28026c), probe pending |
| 19 | A large paste (32 KiB or more) becomes an attachment, not composer text | app test | ✓ built 2026-12-20 (3b363f4) |
| 20 | Quit guard: while a turn runs, quit needs a second press | app test | ✓ built 2026-12-19 (920ce35) |
| 21 | Undo a sidebar action (delete, move) for 5 seconds | reducer and app tests | ✓ built 2026-12-20 (d13dd47) |
| 22 | Pin threads to the top of the sidebar; saved | reducer, `db.test.ts` and app tests | ✓ built 2026-12-20 (2316c95) |
| 23 | Command palette: one key opens a filtered list of every action in `keyHelp` | app test | ✓ built 2026-12-20 (e9a73b9) |
| 24 | Links in agent replies open on Cmd+click (macOS) or Ctrl+click | app test with `mockMouse`; live check by the user in Ghostty | ✓ built 2026-12-19 (2483b09) (Ctrl+click; Cmd is not reported); live check pending |
| 25 | Context handoff: switch a thread to another agent in place; the new agent gets the earlier conversation | fake-agent test: the handoff block reaches the new agent; reducer, `db.test.ts` and app tests; probe: Codex answers about what Claude did | ✓ built 2026-12-20 (0020d71), probe pending |
| 26 | Collapse the sidebar: Ctrl+B hides it, and the main pane takes its width; Ctrl+B shows it again. Ctrl+B no longer moves the focus (Tab does) | reducer and app tests; saved in settings | ✓ built 2026-12-20 |
| 27 | Git diff pane: Ctrl+G opens the project's `git diff` in a pane at the right side of the terminal, each changed file in full | app test with a fixture repo; live check by the user || ✓ built 2026-12-20, live check pending |
| 30 | Thinking UX: an animated "Thinking" header and running line, the block opens while it streams, a show/hide setting | app tests (frames over time, Enter while streaming, the setting); live check by the user | ✓ built 2026-12-20, live check pending |
| 28 | Context window preview: the composer's bottom border shows, at the right, how full the thread's context window is | app test with a usage event; probe: Claude's and Codex's numbers show | ✓ built 2026-12-20, probe pending |
| 29 | Skill and plugin names in colour: in the composer and in the sent user message, a skill name has a purple background and a plugin command a blue one; in the composer each name is one block | composer and app tests; live check by the user || ✓ built 2026-12-20, live check pending |

### Build order (proposed 2026-12-18; the user can change it)

Priority: **P0** a bug or a broken feature the user sees today; **P1** high value and small, the data is
already in likha; **P2** high value, more work or a probe first; **P3** nice to have, or most unverified.
Build in the order of the first column. A step that needs another one comes after it.

| Order | Step | Priority | Why here |
|---|---|---|---|
| 1 | 10a: the Send now FIX (a second Send now loses the first prompt) | P0 | loses the user's prompt |
| 2 | 24: open links on Cmd/Ctrl+click | P0 | found broken by the user |
| 3 | 14: the questionnaire tool | P0 | today Claude's question comes as an approval and its options are lost |
| 4 | 20: quit guard | P1 | stops a quit from killing a running turn; small |
| 4b | 25: context handoff to another agent | P1 | asked for by the user on 2026-12-19; the Ctrl+L picker already exists |
| 5 | 10b: a waiting steer above the composer | P1 | asked for by the user; state and UI only |
| 6 | 10c: steady streamed text | P1 | the reply looks frozen, then appears whole |
| 7 | 15: notifications | P1 | small; likha already knows when a turn ends or an approval waits |
| 7b | 26: collapse the sidebar (Ctrl+B) | P1 | asked for by the user on 2026-12-20; layout and state only |
| 8 | 11: `/` commands | P1 | `agent.commands` already exists; only the popup is missing |
| 9 | 16: context and usage | P1 | a probe first: which usage fields the adapter sends |
| 10 | 17: `@` file mentions | P2 | uses the popup of step 11, so it comes after it |
| 11 | 18: model and effort | P2 | a probe first; also closes SPEC-v2 step 3 |
| 12 | 12: image pasting | P2 | how a terminal pastes an image is unverified |
| 13 | 19: large paste as an attachment | P2 | uses the attachment row of step 12, so it comes after it |
| 13b | 27: git diff pane (Ctrl+G, full file context) | P2 | asked for by the user on 2026-12-20; comes after step 26, so the diff pane has room when the sidebar is hidden |
| 13c | 30: thinking UX | P1 | asked for by the user on 2026-12-20; UI only, the thinking text already reaches likha |
| 14 | 23: command palette | P2 | comes after the steps above, so it lists their keys too |
| 15 | 21: undo a sidebar action | P3 | the delete confirmation already protects threads with messages |
| 16 | 22: pin threads | P3 | needs a database column; small value with few threads |
| 17 | 13: sessions started outside likha | P3 | the most unverified adapter methods |
| 18 | 10d: update the README | P3 | last, so it describes everything above |

Steps 12, 13, 14, 16 and 18 each need a probe run by the user before the code; ask for it one step early.

Step 10, UI/UX items (found while the user tested steps 12 and 13 of SPEC-v1; the user can add more):
- 10b: ✓ done 2026-12-20: already built in 1e47de1 (SPEC-v1 step 13; `QueueList` steers, `Thread.steers`,
  test "steer: Enter steers by default…" in `app.test.tsx`). A steer that waits to be read shows above the
  composer, next to the queue rows; when the agent reads it, it moves into the transcript.
- 10c: ✓ built 2026-12-20 (291b3f8): each 30 ms tick gives at most an eighth of the waiting reply text (8 characters at
  least), so a burst shows over about 8 ticks; later events wait behind it; done, error and approvals flush at
  once (`buffer.ts`). Thinking is not paced (it shows one line). 10c was: streamed text shows steadily: Claude sends bursts (about 220 characters in 8 ms), so the 30 ms buffer
  (`src/agents/buffer.ts`) shows a whole reply at once. Release the text at an even rate instead.
- 10a: ✓ fixed 2026-12-19: a second Send now in the same turn lost the first prompt. NOTE: the first prompt now goes
  back to the front of the queue, so it runs after the second (T3 Code sends one prompt at a time and drops none).
- 10d: ✓ done 2026-12-20 (the commit "docs: the README describes phase 2 (SPEC-phase2 10d)"): Codex, saved
  threads and `~/.likha`, the main keys (F1 has all), queue and steer, and what a thread can do. 10d was: the
  README is out of date (saved threads, settings path, keys table, queue and steer).

Step 26, collapse the sidebar (asked for by the user on 2026-12-20):
- Ctrl+B hides the sidebar and gives its width to the main pane; Ctrl+B shows it again. Open or closed is
  saved in `settings.json`.
- Ctrl+B no longer moves the focus to the sidebar: Tab and the mouse do that (decided by the user on
  2026-12-20). Change `src/app.tsx` (the Ctrl+B line), `src/keys.ts`, the README keys table and SPEC-phase1's
  keys table.
- When the sidebar hides while it has the focus, the focus moves to the transcript. Tab skips a hidden sidebar.

Step 27, git diff pane (asked for by the user on 2026-12-20):
- A pane at the right side of the terminal shows `git diff` (with `git diff --cached`) of the shown thread's
  project folder: a file list with `+`/`-` counts, and the selected file's diff in an OpenTUI `diff`, as
  `DiffScreen.tsx` does for F3.
- Ctrl+G opens and closes it (no likha key uses Ctrl+G today). It reads git again when a turn ends, after
  an approved edit, and on `r`.
- Full context (the user's choice): each changed file shows whole, with the added and removed lines marked
  in place, not only the hunks with 3 lines around them. Run `git diff -U<lines of the file>` (or a large
  `-U`), so OpenTUI's `diff` gets one hunk that covers the whole file. Long runs of unchanged lines stay;
  the user scrolls, and `n` / `p` jump to the next or previous change.
- A new file that git does not track yet shows whole, as all added lines.
- NOTE: checked 2026-12-20: OpenTUI's `parseKeypress("\x07")` gives `ctrl` + `g`. TEST: the live check in Ghostty.
- PERF: a large file gives a large diff; render only what is on screen, or cap it, if it is slow.
- When the terminal is too narrow for three panes, the pane hides the sidebar (step 26) first.
- A folder that is not a git repo shows "Not a git repository" in the pane.
- NOTE: F3 stays: it shows one tool call's edit; this pane shows the whole working tree.
- Decided by the user on 2026-12-20: the pane takes half the terminal (at least 40 columns), unified view only.
- As built (2026-12-20): `workingDiff` (`src/state/gitdiff.ts`) runs `git diff -U1000000 HEAD` (staged and unstaged in
  one; before the first commit, against git's empty tree), and adds each untracked file (`git ls-files --others
  --exclude-standard`) as all added lines. `GitDiffPane` (`src/components/GitDiffPane.tsx`): a file list (at most 6
  rows, a click picks), then the picked file's diff. Ctrl+G opens it with the focus and closes it (the focus goes back
  to the prompt); Tab reaches it after the transcript; the palette has it too. `[` `]` pick the file, `n` `p` jump to
  the next or previous change (`changeRows`), `r` reads git again; it also reads git again when the thread's status
  changes or a tool call finishes. When the sidebar does not fit beside a 40-column main column and the pane, the
  pane hides it (not saved). NOTE: the diff does not wrap (`wrapMode: "none"`), so its box height and the `n` `p`
  rows stay right; a long line is cut at the pane's edge. NOTE: found on the way: `fileDiffs` named a deleted file
  `/dev/null`; it now uses the old name. F3's `DiffScreen` had the same wrap bug (a file's end was cut); it
  also uses `wrapMode: "none"` now, fixed 2026-12-21 (`DiffScreen.test.tsx`, unified and split).

Step 28, context window preview (asked for by the user on 2026-12-20):
- The composer's bottom border shows the context window at the right, for example
  `context 25% · 50k / 200k`, as T3 Code shows a context meter next to its composer. The data is there
  since step 16: the agent's `usage_update {used, size}` sets `Thread.usage`.
- Build it with OpenTUI's `bottomTitle` and `bottomTitleAlignment: "right"` on the box (`Box.d.ts`), passed
  through `Pane` (`src/components/Pane.tsx`); no new component and no new dependency.
- The status bar then stops showing the context (`ctx 25%`), so it does not show twice; it keeps the cost
  and the busiest limit (`usageText` in `StatusBar.tsx`).
- Before the first usage event (a new thread, or an agent that sends none) the border shows nothing.
- Numbers: tokens in thousands (`50k`), one decimal under 10k (`9.5k`), and `M` for a million or more.
- Warning thresholds (decided 2026-12-20): warning colour from 80%, error colour from 95%.
- Narrow degradation (decided 2026-12-20): under 52 cols drops the token counts (`context 25%`), under 32 cols hides the preview.
- WARN: whether codex-acp sends `usage_update` is unverified (step 16's probe); without it a Codex thread
  shows no preview.
- WARN: after a compaction claude-agent-acp sends the smaller `used` at once (`compaction.finish`); check
  that the preview drops then.
- TEST: app test: a thread with `usage {used: 50_000, size: 200_000}` shows `context 25% · 50k / 200k` on
  the composer's bottom border at the right, and the status bar no longer says `ctx`.

Step 29, skill and plugin names in colour (asked for by the user on 2026-12-20; researched in OpenTUI 0.9.17's
types and in OpenCode on DeepWiki on 2026-12-20):
- Which words: a whole word that starts with `/`, at the start of the prompt or after a space (the rule of the
  step 11 popup). `please run /deploy now` colours `/deploy`; `src/deploy/main.ts` colours nothing.
  - A skill (`/name`, `name` in `skillNames`, `src/state/skills.ts`): purple background.
  - A plugin command (`/plugin:name`, one of the agent's commands with a `:` and not `mcp:`, as `shownName`
    tells them apart): blue background.
  - Any other word, and a command the agent does not list, stays plain.
- Colours (decided 2026-12-20): fixed, not from the theme, so they are the same in all 10 themes. Purple
  `#7c3aed` and blue `#2563eb`, both with white text. NOTE: the text colour is fixed too, so the contrast is the
  same in every theme (white on either is above 4.5:1).
- Library or scratch: library. OpenTUI has it all, so no new dependency:
  - the textarea's `syntaxStyle` (`EditBufferRenderable.d.ts`); `SyntaxStyle.registerStyle(name, {fg, bg})`
    gives a style id (`syntax-style.d.ts`);
  - extmarks (`lib/extmarks.d.ts`, `createExtmarksController`): a marked range with a `styleId` that moves with
    edits and comes back with undo and redo.
  - NOTE: OpenCode (also on OpenTUI) colours `@file`, agent, paste and skill parts in its prompt the same way:
    extmarks with one style each (`extmark.skill` and the rest), and the textarea's `syntaxStyle`. Its colours
    come from its theme; likha's do not (the user's choice).
- One block (decided 2026-12-20, as OpenCode): each coloured name is a virtual extmark. Backspace or Delete
  next to it removes the whole name, and the cursor does not stop inside it.
  - A pick in the `/` popup marks the name at once.
  - A name typed by hand gets its mark when the word ends (a space or Enter after a known name).
  - A pasted text gets its marks after the paste. A draft restored from the database gets its marks when the
    composer opens.
  - Checked 2026-12-20 in a scratch test: Backspace right after a mark takes the whole name; Right from its start
    jumps to its end; Ctrl+W after it deletes the next word only. NOTE: Left from its end lands one cell before the
    name (OpenTUI's rule). WARN: a selection that covers half of a mark is not checked.
  - As built (2026-12-20): `commandSpans` (`src/state/skills.ts`) finds the words; the composer
    (`markCommands` in `Composer.tsx`) runs on each change. A mark stays while its text is still a whole known name
    (so deleting the space after `/deploy` keeps it), and a new mark comes only once a space or new line follows the
    name. NOTE: a restored draft that ends in a name gets no mark until a space follows it.
- The sent user message (decided 2026-12-20): its card in the transcript shows the same colours with text spans
  (no extmarks; the card is read-only). The words are found again with the same rule, so a reloaded thread also
  shows them.
- NOTE: the agent still gets plain text (`/deploy`); the colour is display only.
- TEST: composer test: a pick of a skill gives `/deploy` with the purple style id and a plugin command the blue
  one; one Backspace after it removes the whole name; `src/deploy/x` gets no mark.
- TEST: app test: a sent prompt with a skill and a plugin command shows both colours in the user card.

Step 30, thinking UX (asked for by the user on 2026-12-20; first written as step 28, renumbered because
the context window preview also took 28). Today: `● Thinking 0:12` with the newest line
under it, no animation, and the block opens only after the thinking ends (`MessageView.tsx`, case "thought").
What others do (T3 Code and OpenCode read through DeepWiki on 2026-12-20; Claude Code from memory):
T3 Code sweeps a shimmer across "Thinking" and shows a preview, folded by default (`TimelineWorkGroupRows.tsx`);
OpenCode shows a spinner, lets the block open while it streams, and has `session.thinking` hide/show
(`message-parts.tsx`, `spinner.tsx`); Claude Code shows an animated glyph and a shimmering verb.
- 30a: animate the header while streaming: a spinner glyph, and a shimmer that sweeps across "Thinking"
  (a brighter colour moves one character per frame, coloured `<span>`s). Keep the clock. No library: OpenTUI
  colours each character, and `props.now` already ticks.
- 30b: Enter or Space opens a streaming thinking block; open, it shows the whole text as it grows. Folded, it
  keeps the one-line preview of today.
- 30c: a setting in F2 › General, `thinking: hide | show` (default `hide`); `show` opens every thinking block.
- 30d: when the user turns motion off (F2 › General › Reduce motion, `reduceMotion`), the glyph is static
  and there is no shimmer.
- 30e (asked for by the user on 2026-12-20): the running line under the transcript (`✶ mock · 0:12`) uses the
  same turning glyph and shimmer, with the time kept. Built in `src/components/Working.tsx`, which ticks on
  its own (100 ms, or 1 s with reduce motion), so the transcript does not redraw 10 times a second.
- NOTE: the sidebar, status bar and task cards keep the still `◐`: animating them would redraw those panes
  10 times a second for every running thread.
- NOTE: subagent thinking stays dropped (`acp-agent.ts`), and how much of Claude's thinking the adapter
  sends (full or a summary) is unverified; a probe by the user can compare it with the `claude` CLI.

Step 11, `/` commands:
- likha already keeps the list: `acp-agent.ts` reads `available_commands_update` into `agent.commands`
  (`toCommands` in `acp.ts`), and the mock has commands. Only the composer UI is missing.
- The adapter also serves its own commands (`adapter-command.js`, `/mcp`, `/plugin`). WARN: which of
  them work through ACP is unverified.
- As built: the popup shows while the prompt is one `/word`; it lists the commands whose name holds the
  word (those that start with it first), at most 6 rows. ↑↓ choose, Tab or Enter fill in `/name ` (the
  next Enter sends it with its arguments), Esc closes it until the text changes, a click picks a row. An
  agent with no commands yet says that it lists them after its first answer (Claude sends
  `available_commands_update` once a session starts). TEST: the live probe: Claude's list shows, and
  `/compact` runs.

Step 12, image pasting:
- The adapter accepts images: `promptCapabilities.image: true` (`v1/acp-agent.js:574`).
- As built (2026-12-19): the textarea's `onPaste` (OpenTUI `PasteEvent`) checks whether the paste names image
  files (a dropped file pastes its path, quoted or with escaped spaces); if so, they become attachments above the
  prompt, not text. Ctrl+V on macOS reads the clipboard's image with `osascript` (as Claude Code does), because
  Cmd+V in a terminal pastes text only. The prompt sends the text block (if any), then one ACP `image` block
  each. While a turn runs, images wait in the composer: a queued or steered prompt is text only.
- WARN: Ctrl+V on Linux and Windows is not done (no clipboard reader); a dropped file works there.

Step 13, saved sessions:
- Resume of likha's own threads is done (SPEC-v1 step 4). This step is about sessions that likha did not
  start, for example ones from the `claude` CLI.
- The adapter has `listSessions` (`v1/acp-agent.js:1061`, from the Agent SDK) and `sessionCapabilities`
  (`:546`). Checked 2026-12-20: v1 advertises `loadSession: true` and `sessionCapabilities.list`; `session/list`
  gives `{sessionId, cwd, title, updatedAt}` (50 a page, only that cwd's sessions), and `session/load` replays the
  history as `session/update` notifications (user chunks too) before it answers (`loadAndReplay`).
- As built (2026-12-20), as Claude Code's `/resume`: a bare `/resume` (or the palette) lists the agent's earlier
  sessions of the thread's folder, newest first as the agent gives them, without the ones a thread has open. A pick
  makes a new thread with the session's title, loads the session (`Agent.load`) and shows the replay at once (one
  dispatch, not paced); replayed user chunks become `user` events only during a load, so a live turn's echo is not
  doubled. Then "The earlier session goes on here." and the next prompt goes on in that session. No prompt is taken
  while it loads. NOTE: the first page only (50 sessions). NOTE: the replay's tool calls show as the agent sends
  them; a replayed image is not kept (it never was in likha's own history either).
- WARN: codex-acp's list and load support is unverified; the probe checks both agents.

Step 14, the questionnaire tool:
- The adapter shows AskUserQuestion as an ACP form elicitation only when the client says it can
  (`clientCapabilities.elicitation.form`, `v1/acp-agent.js:7504`). likha sends `clientCapabilities: {}`
  (`acp-agent.ts`), so today the question comes as a normal approval and its options are lost.
- likha must send that capability, answer `createElicitation` with a form (single or multi select, and
  a free-text answer), and treat Esc as a withdrawn form.
- As built (2026-12-19): likha sends `elicitation: { form: {} }` and answers `elicitation/create`. Any form
  schema shows (`toFormRequest` in `acp.ts`): a string with `oneOf` or `enum` is a single pick, an array with
  `items.anyOf` a multi pick, a plain string a text row; number and boolean fields are not shown yet. The form
  waits in the approval queue and shows in place of the composer: Enter picks (a single pick goes on to the
  next question) or toggles, the Send row sends. NOTE: Esc answers `decline`, which claude-agent-acp turns into
  "the user skipped" and the turn goes on (`cancel` would stop the tool call); a stopped turn answers
  `cancel`. NOTE: no Ctrl+Enter to send: most terminals send it as a plain Enter. TEST: the live probe:
  Claude asks with AskUserQuestion, and the picked answer reaches it.

Steps 15 to 23 (the source of each idea, then what likha must find out):
- 15, notifications (Orca, Warp): the terminal bell, or an OSC 9 / OSC 777 desktop notification.
  WARN: which terminals show OSC notifications is unverified (Ghostty is the user's terminal).
  NOTE: found built on 2026-12-20 (`042eda2`, before this plan): `notify` in `store.tsx` calls OpenTUI's
  `renderer.triggerNotification` for a thread that is not shown: "<title> needs approval", "<title> finished",
  "<title> failed", each one behind a setting (`notifyApprovals`, `notifyTurnEnd`; Settings → Notifications).
  OpenTUI's native code picks the escape code for the terminal (OSC 99, OSC 777 or OSC 9), so likha writes none
  itself. A cancelled turn does not notify. Tests: the two notification tests in `app.test.tsx`.
  TEST: live check by the user: in Ghostty, a background thread's end shows a desktop notification.
- 16, usage (T3 Code thread details and Usage page, Orca usage and reset times): checked in the adapter's
  dist/ (2026-12-20): claude-agent-acp sends `usage_update {used, size, cost}` after each result and each
  compaction, and pushes the account's limits as `quota/status_update` (pools of meters with `usedPercent` and
  `resetsAt`, from Claude Code's rate-limit events and `/usage`; no client capability needed). As built: a
  `usage` event sets `Thread.usage` (not saved); the agent keeps `limits`; the status bar shows
  "ctx 25% · $0.42 · limit 62% · resets in 1h 30m" left of the model (the busiest limit only).
  NOTE: one line, no Usage page; T3 Code's page is a later step if the line is not enough.
  WARN: codex-acp's usage fields are unverified; the probe checks both agents.
- 17, `@` mentions (T3 Code `@thread`, `@project`): the same popup as step 11. The file list comes from
  `git ls-files` in the project folder, or a directory walk when it is not a git repo. Send the file as
  an ACP resource link. NOTE: checked 2026-12-20: claude-agent-acp turns a `file://` resource link into the
  text `[@name](file:///…)` (`prompt-to-claude.js`, `formatUriAsLink`).
  As built (2026-12-20): `projectFiles` and `matchFiles` (`src/state/files.ts`; git's tracked and new files, else a
  walk without node_modules and .git, at most 5000); a pick puts `@path ` in the prompt, as T3 Code. On send, each
  `@path` that names a file inside the folder also goes as a `resource_link` block (`mentionLinks` in
  `acp-agent.ts`). NOTE: found on the way: an `await` between the session event and `session/prompt` (the image
  blocks) could lose a cancel that came in between; the blocks are now built before the cancel check.
- 18, model and effort (T3 Code model and reasoning-effort pickers): SPEC-v2 step 3 is the same work;
  when it is done here, that step is done. Checked in the adapter's dist/ (2026-12-20): both are session config
  options, the model a select of category "model" and the effort a select of category "thought_level"
  (claude-agent-acp's `session-effort.js`: id "effort", "Default" then the model's levels low to max). The model
  picker was built in SPEC-v2 step 3 (Ctrl+L). As built: `/effort` (and the palette) opens the effort picker of
  the levels the agent last listed; `Thread.effort` is saved (`threads.effort`, schema 7) and set with
  `session/set_config_option` after the model, before each prompt; an effort the model does not offer gives a
  notice and the turn keeps the session's. The status bar shows "Model · Effort". A child task takes its
  parent's effort, as it takes its model.
  NOTE: no key for effort (the free Ctrl keys are few): `/effort`, as `/model`, and the palette.
  WARN: codex-acp's effort option is unverified; the probe checks both agents.
- 19, large paste (T3 Code: pastes of 32 KiB or more become file attachments): shares the attachment row
  of step 12. As built (2026-12-20): a paste of 32 KiB or more becomes "▤ pasted text N · size" in the
  attachment row (`PastedText`, `Attachment` in `types.ts`); the prompt sends it as an embedded text `resource`
  block with the uri `likha:paste/N`, which claude-agent-acp puts in a `<context ref="…">` block. WARN: whether
  codex-acp reads an embedded resource is unverified.
- 20, quit guard (T3 Code holds or double-presses Cmd+Q): Ctrl+C or q while any thread runs shows
  "Press again to quit; N agents are running". NOTE: built 2026-12-19 for Ctrl+C only (likha has no q key): while a thread runs or
  waits, the first press shows "Press Ctrl+C again to quit · N agents running" in the status bar for 3 s.
- 21, undo (T3 Code undoes a sidebar action within 5 s): the delete confirmation stays for a thread with
  messages; undo is for the cases without one. Keep the deleted thread in memory for 5 s before the
  database row goes. As built (2026-12-20): x on an empty thread (no messages, no children) deletes it at once;
  a group delete and a move are undoable too. The status bar shows "Deleted "…" · u undo" for 5 s; u (outside
  the prompt) runs the `undo` action, which puts back only the named groups and threads. NOTE: no delayed
  database delete: an undo writes the thread (and its messages) again.
- 22, pin (T3 Code): `Thread.pinned`, a new column in the threads table. As built (2026-12-20): p in the threads pane or the row menu
  pins or unpins; a pinned thread is first in its group's rows, marked ▴; saved in `threads.pinned` (schema 6).
  NOTE: pinned threads stay in their group, not in a section of their own, so folding and moving work as before.
- 23, command palette (T3 Code `mod+K`): built from `keyHelp` in `src/keys.ts`, so a new key shows in F1
  and in the palette. NOTE: checked 2026-12-20: Ctrl+K is the textarea's "delete to line end" (OpenTUI's default
  bindings), so the palette is F5, the next free function key (F1–F4 and F12 are taken). As built: the rows of
  `keyHelp` with an `action` (`PaletteScreen`); typing filters by label or key; Enter runs the key's own handler
  (`runAction` in `app.tsx`). NOTE: the palette's quit does not ask twice (picking it is on purpose).
- 24, links (found by the user on 2026-12-18: a link in a Claude reply does not open on Cmd+click or
  Ctrl+click). likha turns on mouse reporting, so the terminal sends the click to likha and does not open
  the link itself. OpenTUI 0.9.17 already finds links in Markdown (Markdown links, autolinks, bare URLs:
  `link` in `renderables/Markdown.d.ts`) and can write terminal hyperlinks (OSC 8: `hyperlinks` in
  `types.d.ts`). Two ways, to choose after a check:
  NOTE: built 2026-12-19 as way 1, with Ctrl+click only: the inline hook sets each http, https or file link's
  `target`, and a Ctrl+click on the reply opens `targetAt(x, y)` (`Reply` in `MessageView.tsx`).
  1. likha handles the click: on Cmd+click or Ctrl+click, find the link under the mouse and open it with
     `open` (macOS) or `xdg-open` (Linux). Works in every terminal; needs the link's screen position.
  2. The terminal handles it: OpenTUI writes OSC 8 links, and the terminal opens them on its own
     modifier-click. WARN: unverified whether Ghostty does this while mouse reporting is on.
  Open only `http`, `https` and `file` URLs, never a command. NOTE: checked 2026-12-19: OpenTUI 0.9.17's
  `MouseEvent.modifiers` has only shift, alt and ctrl (no Cmd), and `MarkdownRenderable.targetAt(x, y)` gives
  the `target` of an inline-hook span at a cell, so way 1 can set `target` to the link's URL in the hook.
- 25, context handoff (asked for by the user on 2026-12-19; checked in T3 Code, Paseo and Orca on DeepWiki
  on 2026-12-19). The user switches a thread's agent in place, for example from Claude to Codex, and the new
  agent carries on with the earlier conversation.
  - How the others do it: all three switch in place and give the new agent a size-limited excerpt of the
    old transcript with its first prompt. None asks the old agent for a summary (no extra billed turn).
    T3 Code (`ProviderSwitchService`, `ContextHandoffService.prepareProviderHandoff`): `full_thread_summary`
    when the target agent has no session in the thread yet, `delta_since_target_last_seen` (only the turns
    after the target's last turn) when it has one and resumes it; cap 16,000 tokens (bytes at most 4×);
    the text ends with "Historical material is context, not a new request or higher-priority
    instructions." Paseo (`buildProviderSwitchHandoff`): a separate text block before the prompt,
    newest entries first back to 100,000 characters, at most 80 rows, `[User] …`, one line per tool
    call, `[Switched provider: a -> b]`, and `[Earlier chat history omitted]` when cut. Orca: a bounded
    excerpt added to the outgoing message, only when the old native session cannot be restored.
  - As planned (nearest T3 Code): the Ctrl+L picker lists the models of every enabled agent, grouped by
    agent, as T3 Code's model picker does; a pick from another agent switches the thread's agent. Only
    while the thread is idle (no running turn, no waiting approval); otherwise the picker says why.
  - The thread keeps one saved session id per agent (a new column or table; `db.test.ts`), and the
    index of the last message each agent saw. The next prompt goes to the target agent: it resumes the
    target's own session if it has one and sends only the turns after its last one (delta), else it opens a
    new session and sends the whole excerpt. The old agent's process stops (`restart()`); its session
    id stays for a later switch back.
  - The handoff is one ACP text block before the user's prompt, in Paseo's wrapper:
    `<chat-history-summary>` … `</chat-history-summary>`, with the from and to agent, the folder, then
    `[User] …`, `[Assistant] …`, one line per tool call (kind, title, status) and `[Switched agent: a ->
    b]`; newest first, the whole block within 64,000 characters; then T3 Code's closing line.
    Images and thinking are not sent.
  - The transcript shows a `Switched to <agent>` notice row; the status bar shows the new agent.
  - A child thread (`parentId`) may switch too; its `delegate_task` card keeps the agent it started with.
  - NOTE: this reverses SPEC-v2's "no thread switches its agent". The T3 Code token bug stays fixed:
    each agent's session gets its own likha MCP server binding, made when that session opens, and a
    binding never moves to another session.
  - WARN: claude-agent-acp and codex-acp read the block as plain prompt text; unverified whether they
    keep it out of the visible title. The probe checks it.
  - As built (2026-12-20): `Thread.agentSessions` and `Thread.handoffFrom` (saved in `threads.handoff`, schema 5);
    the `thread-agent` action (reducer), `handoffText` (`src/state/handoff.ts`) and `PromptRequest.context`.
    NOTE: the old agent's process is not stopped: `restart()` would stop every thread of that agent, so its
    idle session just stays in it. NOTE: while a turn runs, Ctrl+L lists only the thread's own models.
    NOTE: a child's `delegate_task` card shows the child's current agent (it is drawn from the child's state).
  - Fixed after the audit of 2026-12-20 (`deedff5`, `020e56d`):
    - An agent's "seen" moves on only with a delivery: an agent left with a handoff still pending knows only the
      messages before it, and a target without a session gets the whole history.
    - The handoff stays pending until the agent emits `context-sent`, just before `session/prompt`. A failed
      start, a sign-in error or a cancel before the prompt keeps it for the retry.
    - On a switch back, the prompt carries both the delta (`context`) and the whole history (`fullContext`).
      A session that `session/new` made and has not prompted yet (`fresh`: the resume failed, also inside
      `open()`) gets the whole history.
    - A large paste goes in the handoff with its message; an image is named as not replayed.
    - A message too long for the cap keeps its beginning and its end, with `[… message shortened …]` between.
    - The cap counts the whole block: wrapper, separators and markers, in JavaScript characters (UTF-16 code
      units), and a cut never splits a surrogate pair. NOTE: this is not a token bound. A cap too small for the
      wrapper gives no handoff (null).
    TEST: the live probe: switch a Claude thread to Codex, ask "what did we just do?", and Codex answers from
    the handoff; switch back, and Claude resumes its own session.
