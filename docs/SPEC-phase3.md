# likha Phase 3 spec: one background service, more agents, any terminal

Written 2026-12-21. Plan only: no step is built yet. Research: `docs/RESEARCH-service-design.md`.
Phase 3 also takes in the old Phase 4 of `docs/PLAN.md` ("More agents"), moved here by the user on 2026-12-21.

Goals:

1. Open likha in terminal A, send a prompt, open likha in terminal B, and see the same thread run live.
2. Run more agents than Claude Code and Codex: Antigravity CLI, pi and Gemini CLI. OpenCode is left out.
3. likha works well in the common terminals, not only in Ghostty.
4. Better typography, layout and key bindings, and settings for each of them.

Rules for each step (as in Phase 2): a failing test first, then the code, then a mutation check. One commit
for each step. The user runs the live checks. Each part (A to F) starts with its research, when it has an
open question.

## 1. Decisions

Decided by the user on 2026-12-21 (with the research in `RESEARCH-service-design.md`, sections 6 to 8):

| Topic | Decision | Source of the pattern |
|---|---|---|
| Transport | A WebSocket on a Unix socket (`ws+unix://`), one socket for commands and live events | T3 Code |
| Catch-up | Each event has a sequence number. The service keeps recent events in memory; a reconnect gets the missed events, or a snapshot if the gap is too large | T3 Code (`decideThreadResume`) |
| Stop | After an idle grace time, when no terminal is connected and no turn runs | tmux `exit-empty` |
| Scope | One service for each user, for all projects (as `~/.likha/likha.db` today) | tmux, OpenCode V2 |
| Start | The first `likha` starts the service. No launchd or systemd unit in Phase 3 | tmux, OpenCode V2 |
| Auth | Only the `0700` socket folder, with an owner check. No token, because there is no TCP listener | tmux |
| Standalone | No user-facing standalone mode. The tests use an in-memory link to the same service code | (likha's tests) |

NOTE: the service has a name, default `default`, like tmux `-L`. The tests and debug runs use another name,
so they never touch the user's real service.

## 2. Steps

| # | Step | Done when | Status |
|---|---|---|---|
| **A** | **Background service** | | |
| 1 | `src/protocol.ts`: the frame types (section 3), version 1, and a pure `decideResume` | unit tests: replay in the ring, snapshot after a gap, snapshot when the cursor is ahead | |
| 2 | The service core, with no socket: one reducer, sequence numbers, the event ring, command receipts, approvals answered once | tests on an in-memory link: two clients, one `commandId` runs once; two answers to one approval, one `ok: false` | |
| 3 | The agents, the queue, `delegate_task` and the database move from `store.tsx` into the service core | all app tests pass through the in-memory link | |
| 4 | The client side of `store.tsx`: UI actions stay local, domain actions become `command` frames | app tests: focus and cursor stay in each client; a prompt reaches the service | |
| 5 | The socket: `Bun.serve({ unix })` with WebSocket, the `0700` folder check, a version check on `hello` | test: a client with the wrong version gets a clear message; a folder with the wrong mode is refused | |
| 6 | Start and lock: connect, else lock, connect again, else start `likha --service` (detached); the SQLite `BEGIN EXCLUSIVE` lock | tests: two clients start at once and only one service runs; after `kill -9` the next `likha` starts a new one | |
| 7 | Stop: the idle grace time; SIGTERM cancels turns, saves, closes the database and removes the socket | test with a short grace time: no client and no turn, the service exits; a running turn keeps it alive | |
| 8 | `likha service status`, `likha service stop`, `likha service restart`, and `~/.likha/service.log` | app or CLI tests for each command | |
| 9 | Live check by the user: two terminals, one prompt, both show it live; close both, open one, the turn is still there | the user | |
| **B** | **More agents (the old Phase 4)** | | |
| 10 | Research: each agent's ACP command, install check, sign-in, modes, models and session load (section 4) | `docs/RESEARCH-more-agents.md` | ✓ 2026-12-21 |
| 11 | A registry: `catalog.ts` gets each agent's command, its sign-in check and an "is it installed?" check, with data from the ACP registry (D4); the new-thread screen shows the installed agents | unit test with a fake `PATH`; app test | |
| 12a | Make `createAcpAgent` general: mode ids become an agent option, and "no permission modes" is allowed (no `session/set_mode`, the picker is hidden, D3) | the Claude and Codex tests still pass; a fake agent with no modes gets no `set_mode`, and the app hides the picker | |
| 12b | Reopen a saved session with `session/load` when the agent cannot resume | fake-agent test: an agent with load and no resume keeps its history after a restart | |
| 12c | likha's MCP server (`delegate_task`) also on a local HTTP endpoint with a token (D5), not only the "acp" transport | fake-agent test: an agent that takes only HTTP MCP servers can call `delegate_task`; a call without the token is refused | |
| 13 | ~~OpenCode v2 (`opencode acp`)~~ left out of Phase 3 by the user on 2026-12-21 | | dropped |
| 14 | Antigravity CLI (`agy acp`) | fake-agent test; a probe by the user first (section 4) | |
| 15 | pi (through `pi-acp`, D2; no `delegate_task`) | fake-agent test; live check by the user | |
| 16 | Gemini CLI (`gemini --acp`, D7) | fake-agent test; live check by the user | |
| **C** | **Terminal support** | | |
| 17 | Research and a terminal table (section 5): what each terminal supports | the table in this spec, from each terminal's docs | |
| 18 | Read `renderer.capabilities` (OpenTUI) at start and keep it in the state | test with OpenTUI's test capabilities | |
| 19 | A fallback for each missing feature (section 5) | one app test for each fallback | |
| 20 | `likha doctor`: prints the terminal, its features, the agents found and the service state | test of its output with fake capabilities | |
| 21 | Live checks by the user in each terminal in the table | the user | |
| **D** | **Key bindings** | | |
| 22 | One keymap: every binding in `keys.ts` gets an action id; the key handlers read the keymap, not fixed keys | all app tests pass; `keyHelp` and the palette come from the keymap | |
| 23 | User bindings in settings (`keybindings`), with a conflict check | test: a user binding works; a conflict shows an error, and the default stays | |
| 24 | Warnings for keys that a terminal or multiplexer takes (for example Ctrl+B in tmux) | test with a fake multiplexer | |
| **E** | **Typography and UI/UX** | | |
| 25 | Research: how T3 Code, OpenCode and Claude Code show headings, code, lists, tables, spacing and states | notes in this spec | |
| 26 | A type scale for the terminal: one set of text styles (title, heading, body, muted, code, key) in the theme, used everywhere | app tests still pass; no raw `TextAttributes` outside the theme | |
| 27 | Glyphs: one glyph set, with `unicode` and `ascii` choices | test: the `ascii` setting shows no Unicode glyph | |
| 28 | The other UI/UX items that the user picks from the research (TODO E1) | one app test each | |
| **F** | **Settings** | | |
| 29 | Settings for parts C to E, and the service grace time (TODO F1) | `settings.test.ts` and app tests for each | |
| 30 | `PLAN.md` and the README describe Phase 3 | | |

## 3. The service protocol (from `RESEARCH-service-design.md` section 7.1)

- Frames are JSON, one in each WebSocket message. Each frame has `v: 1`.
- Client to service: `hello { v, clientId }`, `subscribe { afterSeq? }`, and `command { commandId, cmd }`.
  A `cmd` is a domain `Action` (`src/state/types.ts`), `respond { threadId, requestId, optionId, answer? }`
  or `cancel { threadId }`.
- Service to client: `welcome { v, serviceId, pid }`, `snapshot { seq, state }`, `event { seq, action }`,
  `synced`, and `ack { commandId, ok, error? }`.
- Rules:
  1. The service is the only writer. It applies an action, gives it the next `seq`, saves it, and then
     sends it to all clients.
  2. A client applies only `seq` = last + 1. After a gap or a reconnect, it sends `subscribe { afterSeq }`.
  3. The client makes each `commandId`. The service keeps recent IDs, so a repeat gets the first `ack` and
     does not run again.
  4. An approval is answered once. A second answer gets `ack { ok: false }`.
  5. A slow client (the send buffer passes a limit) is disconnected. It reconnects with `afterSeq`.
- Steps 2 and 3 use an in-memory link with the same frames, so the tests need no socket and no process.

WARN: `ws+unix://` for the WebSocket client works in Bun 1.4.3 on macOS, but the Bun docs do not include
it. Step 5 tests it on Linux too. If it fails, the fallback is HTTP + SSE on the same socket (research
section 8, option B).
WARN: a running turn now outlives the terminal. Step 7 must make sure that no agent process stays when
the service exits.
TODO: [phase 3] the grace time: the research suggests about 1 minute after the last client and the last turn. TEST: step 7.
TODO: [phase 3] the size of the event ring (T3 Code: 128 events or 1 MiB).

## 4. More agents (part B)

Agents decided by the user on 2026-12-21: Claude Code, Codex, Antigravity CLI, pi and Gemini CLI
(D7). omp (Oh My Pi) and OpenCode are left out (OpenCode: decided by the user on 2026-12-21;
its research stays below for a later phase). ("pstack" in the user's first list meant pi.)

Research: `docs/RESEARCH-more-agents.md` (2026-12-21, from each agent's docs and source). Summary:

| Agent | ACP command | Load / list / resume | Modes | Models, effort | likha's MCP server | Sign-in check | Maturity |
|---|---|---|---|---|---|---|---|
| OpenCode v2 | `opencode acp` | yes / yes / yes | OpenCode's agents, not permission modes | `model`, `effort` | stdio, http | `opencode auth list --format json` | open source |
| Antigravity CLI | `agy acp` | yes / yes / yes | default, accept-edits, auto, plan | `model`, `thought_level` | http (unverified) | `agy login --status` exit code | closed source |
| pi | `pi-acp` (runs `pi --mode rpc`) | yes / yes / resume not released | pi's thinking levels | `model`, `thought_level` | none (pi-acp does not pass them on) | none; `auth_required` on `session/new` | community adapter |
| Gemini CLI | `gemini --acp` | yes / no / no | default, autoEdit, yolo, plan | older `models` field; no effort | stdio, http, sse | none; `auth_required` on `session/new` | official |
| Claude Code, Codex | no change: 0.118.1 and 2.16.1 are still the current adapters | | | | | | |

What likha must change first (steps 12a to 12c):

1. likha serves `delegate_task` only over the "acp" MCP transport (`McpOverAcpProvider`,
   `src/agents/acp-agent.ts`). None of the new agents take that transport. Checked in likha's code 2026-12-21.
2. likha always sends `session/set_mode` with permission mode ids. pi-acp's modes are thinking levels and
   OpenCode's modes are its agents, so this is wrong for both.
3. likha reopens a thread only with `session/resume` (`acp-agent.ts`, the session setup). Gemini CLI has load
   but no resume, so its threads would forget their history. Checked in likha's code 2026-12-21.

Notes:

- NOTE: Antigravity's terms allow likha. Google's Additional Terms, section 6, allow "wrapping it with a
  third-party user interface (e.g., via agent client protocol)". Using agy's tokens outside agy is not allowed,
  and likha never reads them (SPEC-providers).
- NOTE: the ACP registry (`cdn.agentclientprotocol.com/registry/v1/latest/registry.json`) gives each
  agent's launch command, arguments and sign-in arguments. likha can read it as data and still run the
  agent that the user installed (TODO D4).
- WARN: there are two OpenCode products. The npm package `opencode-ai` (1.19.6) is the old v1. The current
  v2 is `@opencode/cli` (2.6.6), and it starts its own private `opencode serve`. They act differently over ACP.
- WARN: Antigravity's start-up reply, approval option ids, tool kinds, plan updates and question method are
  not verified (docs and registry only). TEST: a probe by the user before step 14.
- WARN: OpenCode v2 uses ACP SDK 1.6.0 and Gemini CLI uses 0.16.1; likha uses 2.15.0. All speak protocol
  version 1, but no one has tested them together.
- TODO: [phase 3] remove OpenCode from `catalog.ts` in step 11, so Settings › Providers no longer shows it
  as "Phase 4" (an app test checks the text).

Open decisions (from the research, section 10):

- D1 (OpenCode v2 only, or v1 too): no longer needed, OpenCode is left out of Phase 3.
Decided by the user on 2026-12-21:

- NOTE: D2: pi runs through `pi-acp` as it is, with `delegate_task` off for pi. A native `pi --mode rpc`
  client comes only if pi-acp stays a prototype.
- NOTE: D3: for an agent with no permission modes (pi), likha hides its permission picker. The agent uses
  its own approval rules, and likha still shows each approval request that it sends.
- NOTE: D4: likha reads the ACP registry as data only (names, launch arguments, sign-in arguments). It
  installs nothing, and it runs the agent that the user installed.
- NOTE: D5: likha also serves its MCP server on a local HTTP endpoint, for agents that take HTTP MCP servers
  (Antigravity, Gemini CLI). WARN: an HTTP endpoint is reachable by any local process, unlike the Unix
  socket of part A. It needs a random token in the URL or a header (the OpenCode V2 pattern). TEST: a call
  without the token is refused.
- NOTE: D7: Gemini CLI is a Phase 3 agent. It needs step 12b (load when it cannot resume) and has no effort option.
- NOTE: D8: no second accounts for the new agents in Phase 3; Claude and Codex keep them.
- TODO: [phase 3] D6: Antigravity's flags (`--sandbox`, `--process-per-session`) and its auto-update.
- TODO: [phase 3] D8: second accounts (instances, SPEC-providers step 7) for the new agents.

## 5. Terminal support (part C)

OpenTUI already detects the terminal's features: `renderer.capabilities` (`TerminalCapabilities` in
`@opentui/core/types.d.ts`) has `kitty_keyboard`, `kitty_graphics`, `sixel`, `rgb`, `ansi256`,
`hyperlinks`, `osc52`, `notifications`, `sync`, `bracketed_paste`, `focus_tracking`, `multiplexer` and
`terminal` (name and version). likha does not read it today.

Terminals for the table (step 17): Ghostty, iTerm2, Kitty, WezTerm, Alacritty, macOS Terminal, Warp, the
VS Code terminal, Windows Terminal, and each of them inside tmux and Zellij.

| Feature | Used by | Fallback when it is missing |
|---|---|---|
| Kitty keyboard protocol | Cmd/Ctrl+Enter for the other of steer and queue | a key that every terminal sends (TODO C1) |
| OSC 8 hyperlinks | Ctrl+click on links (Phase 2 step 24) | show the URL as text |
| Notifications (OSC 9, 777, 99) | Phase 2 step 15 | the terminal bell, or nothing (setting) |
| Truecolor | the themes | the nearest 256 colours |
| Kitty graphics or sixel | images in the transcript | the image's name and size, open on `o` |
| OSC 52 clipboard | copy | a message that says how to copy by hand |
| Synchronized output | no flicker | nothing; it still works |
| Inside tmux or Zellij | all of the above | pass-through where the multiplexer allows it; warnings for taken keys (step 24) |

- WARN: which terminals send Ctrl+G, Ctrl+B and Ctrl+click to the app is not verified outside Ghostty.
- TODO: [phase 3] C1: Ctrl+V for images on Linux and Windows (a Phase 2 WARN): add it here or leave it.

## 6. Key bindings (part D)

- Today the keys are fixed in the handlers (`app.tsx`, `Composer.tsx`, `Transcript.tsx`), and `keys.ts`
  only describes them for the help screen and the palette.
- Step 22 makes `keys.ts` the source: each entry gets an action id, and each handler asks the keymap.
- Step 23 reads `keybindings` from `settings.json`, for example `{ "git-diff": "ctrl+g" }`. A binding that
  is already in use in the same scope is refused with a message, and the default stays.
- TODO: [phase 3] D1: also offer a whole preset (for example vim-style keys in the transcript), or only
  single bindings.

## 7. Typography and UI/UX (part E)

- A terminal has one font and one size, set by the user. So typography in likha means: bold, dim, italic,
  underline, colour, spacing, alignment and glyphs.
- Step 26 puts one set of text styles in the theme, so each screen uses the same styles for the same roles.
- TODO: [phase 3] E1: the UI/UX list comes from the research in step 25. Candidates: markdown tables and
  headings in replies, a density setting (compact or comfortable), timestamps, empty states, the
  onboarding dialog and the stats cards from the `PLAN.md` backlog, split view (two threads side by side).

## 8. Settings (part F)

New settings, each in F2 and in `settings.json`, each with a default that keeps today's behaviour:

| Setting | Values | From |
|---|---|---|
| `keybindings` | action id → key | step 23 |
| `glyphs` | `unicode`, `ascii` | step 27 |
| `density` | `comfortable`, `compact` | TODO E1 |
| `notifyFallback` | `bell`, `none` | step 19 |
| `serviceGraceSeconds` | a number | step 7 |
| each agent's command and arguments | text | step 11 |

TODO: [phase 3] F1: the user picks which of these to keep.

## 9. Order

1. Part A (the service), because parts B to F change the state and the keys, and the service changes
   where they live.
2. Part B (more agents), because the service owns the agents.
3. Parts C, D and E in any order; part F with each of them.

TODO: [phase 3] the user confirms this order.
