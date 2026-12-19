# Plan: `/` commands before the first prompt, and subagents inline

Source: `docs/RESEARCH-subagents-and-commands.md`. Each phase is one commit that builds and passes
`bun check` and `bun test`.

## Primary goal

A user who types `/` in any Claude or Codex thread sees the agent's commands at once, also before the first
prompt; and the sidebar lists only the threads the user made, while every subagent shows inside its parent
conversation, where the user can open it and come back.

## Phase 0: discovery (done 2026-12-19)

> **How this serves the primary goal:** it fixes the facts each later phase builds on, so no phase invents
> an API.

Allowed APIs and facts (all read in this repo or its `node_modules`):

- claude-agent-acp 0.118.1 sends `available_commands_update` right after `session/new` and
  `session/resume` answer, before any prompt (`dist/v1/acp-agent.js`, `sendAvailableCommandsUpdate`; probe
  log order: result of session/new → list → session/prompt).
- `src/agents/acp-agent.ts`: sessions are made only in `prompt()`; `commands` is one variable per agent,
  set in the `session/update` handler, with no event to the UI. The `session` event is emitted only once a
  prompt is sent (Claude Code keeps an unprompted session id only from its first prompt).
- The store builds the request in `start()` (`src/state/store.tsx:124`):
  `{ threadId, cwd, permission, plan, sessionId, model, tools: !thread.parentId }`.
- The adapter stamps `_meta.claudeCode.parentToolUseId` on every update of a subagent: tool calls, tool
  call updates and text chunks (`dist/sdk-to-acp.js:9-16`, uses at 169, 275, 462, 504, 599).
- `src/state/sidebar.ts:24-29` draws a child thread (`parentId`) under its parent.
- `ToolCall` (`src/agents/types.ts:9`) has no parent field; `mergeToolCall` (`src/agents/acp.ts`) builds it.

Anti-patterns: no `subagents` client capability (draft protocol, research option C); no new dependency;
never send a prompt to warm a session (billed).

## Phase 1: `/` commands before the first prompt

Status: done 2026-12-19.

> **How this serves the primary goal:** the command list exists as soon as a thread is open, and the popup
> redraws when it arrives.

What to implement:
- `Agent.open?(request)`: set up the thread's session without a prompt (copy the session part of
  `prompt()`: resume, else `session/new`; no `session` event, no notice). An `opening` map per thread, so a
  prompt during `open` waits for that session and makes no second one.
- `Agent.onChange?(listener)`: called when `commands` or `models` change; returns an unsubscribe.
- Store: when the active thread changes and has no running turn, call `agent.open` with the same request
  fields as `start()`; subscribe to `onChange` and redraw.

Verification: an acp-agent test: `open` then a prompt makes one session and `commands` is set before the
prompt; `onChange` fires. An app test: `/` lists the fake agent's commands with no prompt sent.

Anti-pattern guards: no prompt in `open`; no `session` event from `open`.

## Phase 2: delegated children leave the sidebar

Status: done 2026-12-19.

> **How this serves the primary goal:** the sidebar shows only the user's threads; a child opens from its
> card and goes back to its parent.

What to implement:
- `sidebar.ts`: no row for a thread with `parentId`. The cursor of a child maps to its parent's row.
- A child's transcript starts with a clickable row `‹ back to <parent title>`; Esc in a child with nothing
  to stop goes back to the parent (Esc still cancels a running child first).
- SPEC-v2: step 9 "as built" note: children are hidden from the list (T3 Code, OpenCode).

Verification: reducer test of the rows; app test: the card opens the child, the list has no `└` row, the
back row and Esc return to the parent.

## Phase 3: Claude's own subagents nest under their Task row

Status: done 2026-12-19. NOTE: a subagent's thinking is dropped; its text streams into the Task row until the
Task call's final content replaces it (ACP v1: content replaces the collection).

> **How this serves the primary goal:** a native subagent's tool calls and text sit inside its Task row, not
> mixed into the parent's reply.

What to implement:
- `ToolCall.parentId`, from `_meta.claudeCode.parentToolUseId` in `mergeToolCall`.
- `acp-agent.ts`: a text or thought chunk with a parent id becomes the parent call's `output` (appended),
  not reply text.
- `transcript.ts`: a tool call whose `parentId` names a call of the thread is no block of its own; the
  parent row shows `· N calls` and, unfolded, one line per nested call, then the subagent's text.
- Fake ACP agent: a `subagent` prompt that sends a Task call, two nested calls and a nested text chunk.

Verification: `acp-map` test of the parent id; acp-agent test: nested text is not reply text; transcript
test of the nesting; app test of the folded and unfolded Task row.

## Phase 4: verify

Status: done 2026-12-19: 285 pass three times and in a clean worktree; each new rule has a mutation that fails a test.

> **How this serves the primary goal:** it proves the three changes work together and break nothing.

- `bun check` and `bun test` three times, a clean worktree run, and a mutation check per new rule.
- `rg "(TODO|FIX|HACK|WARN|NOTE|TEST):" docs/PLAN-inline-subagents.md` lists only the live probe.
- TEST: live probe by the user: `/` in a new Claude thread; ask Claude for two parallel subagents.

Not now: saving the command list across restarts (the early `open` makes it unnecessary) · native ACP
subagent sessions · a subagent picker key like OpenCode's.
