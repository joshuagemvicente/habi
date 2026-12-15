# likha plan

likha is a terminal orchestrator for coding agents. It runs the harnesses the user already has
installed and signed in to (Codex, Claude Code, Gemini CLI, Antigravity, opencode, pi, omp, …),
several at once, each in its own git worktree, behind one UI.

likha never calls a model API itself. The harness owns the model, the tool loop, file edits and
login. likha owns threads, worktrees, the UI, approvals and diffs.

Research checked 2026-12-15. Package versions and flags move fast: re-check before each phase.

## Approach: ACP first, native adapters where ACP falls short

Every harness on our list speaks ACP (Agent Client Protocol: JSON-RPC 2.0 over stdio), either
natively or through an official adapter. One generic ACP client therefore covers all of them:

| Harness | ACP command | Native protocol (phase 3, only if ACP is not enough) |
|---|---|---|
| Gemini CLI | `gemini --acp` | — |
| Antigravity | `agy acp` | `agy -p` (headless) |
| opencode | `opencode acp` | `opencode serve` HTTP + SSE, `@opencode/client` |
| omp | `omp acp` | `omp --mode rpc`, `@oh-my-pi/pi-coding-agent` |
| Claude Code | `@agentclientprotocol/claude-agent-acp` | `@anthropic-ai/claude-agent-sdk` |
| Codex | `@agentclientprotocol/codex-acp` | `codex app-server` (JSON-RPC, typed TS via `generate-ts`) |
| pi | `pi-acp` (community MVP) | `pi --mode rpc`, `@earendil-works/pi-coding-agent` |

T3 Code and Orca both use native protocols for Codex, Claude, opencode and pi, and ACP for the
rest. We start ACP-only (one adapter instead of seven) and add a native adapter only when a
harness needs something its ACP path lacks, such as Codex's `turn/steer` or opencode's full
session replay.

Not doing: running harness TUIs in terminal panes (Orca's "PTY mode"). It works for any CLI but
gives a screen of text instead of events, so no approvals UI, no thread history, no diffs.
Revisit only for harnesses with no ACP path.

## Architecture

```
src/
  index.tsx            start renderer
  app.tsx              layout, focus, keys, current screen
  components/          ThreadList, ChatPane, Prompt, ApprovalPrompt, DiffView
  theme.ts
  agents/
    types.ts           Harness + HarnessEvent: the only thing the UI knows about agents
    registry.ts        which harnesses exist, their ACP commands, "is it installed?"
    acp.ts             generic ACP client (@agentclientprotocol/sdk) -> HarnessEvent
  core/
    threads.ts         thread + message store (bun:sqlite)
    worktrees.ts       git worktree create/remove per thread (Bun.$)
    processes.ts       track every spawned harness; stopAll() on quit
```

Rules:
- The UI never imports a harness file directly, only `agents/types.ts` and the registry.
- `agents/` and `core/` contain no React (`.ts` only), so they are tested without the UI.
- Every harness maps to the same events: text delta, tool call, approval request, turn done, error.
- Streaming text is buffered and flushed to React state every ~30 ms.

## Phases

Each phase ends with something runnable and tested.

1. **One real agent.** ACP client in `agents/acp.ts`, spawn `gemini --acp` (or whichever
   harness is installed), stream replies into the existing chat pane, Ctrl+C kills the process.
   Done when: a prompt gets a real streamed answer and quitting leaves no orphan process.
2. **Approvals and cancel.** Map `session/request_permission` to an approval prompt in the UI;
   Esc sends `session/cancel`. Done when: approving or denying a file edit works end to end.
3. **Many harnesses.** `registry.ts` lists every ACP command above, detects which are installed,
   and the user picks one per thread. Done when: two different harnesses run side by side.
4. **Worktrees and persistence.** Each thread gets its own `git worktree` and branch; threads and
   messages saved in SQLite and reloaded on start. Done when: restart likha and threads come back.
5. **Diffs.** `git diff` inside the thread's worktree, rendered with `<diff>`. Done when: you can
   review what an agent changed before merging.
6. **Native adapters, as needed.** Codex app-server and the Claude Agent SDK first, since they are
   the most used and have the richest native protocols.

## Risks

- **Claude login terms.** Anthropic does not allow third-party apps to offer Claude.ai login or
  route requests through subscription plans on users' behalf; the Agent SDK docs say to use API
  keys unless approved. Running the user's own unmodified, signed-in `claude` binary is a grey area.
  Do not build any Claude login flow, and do not name a feature "Claude Code". Re-read
  code.claude.com/docs/en/legal-and-compliance before shipping Claude support.
- **Other subscription terms** (ChatGPT login for Codex, Google login for agy/Gemini) are unconfirmed.
- **pi has no built-in approvals**; it runs tools without asking. Show that clearly in the UI.
- **opencode v2** is new and its ACP `session/resume` does not replay history.
- **agy -p** reportedly prints nothing without a TTY (unconfirmed); use `agy acp`.
- **Adapters drift** (claude-agent-acp and codex-acp release often): pin versions.
- **Native Windows** is untested for OpenTUI.

## Backlog (after Phase 1)

Ideas collected from the component TODOs, not scheduled yet:

- Messages: timestamps, copy a message, edit a sent message.
- Composer: steer a running turn or queue the prompt; plan composer for a harness's questionnaire tool.
- Models: pick a model per connected provider; show basic stats (context window, tokens used).
- Transcript minimap (check whether OpenTUI can draw one).
- Projects: create and select projects from the sidebar.
- Sidebar buttons: settings, usage/statistics, update available.
- Dialogs: settings and onboarding (`type: "settings" | "onboarding"`, a header message), an options
  dialog with sections of labelled items, cards for stats.
- Light theme is already in `src/theme.ts` and follows the terminal; a manual toggle is not.
