# likha plan

likha is a terminal orchestrator for coding agents. It runs the harnesses the user already has
installed and signed in to (Codex, Claude Code, Gemini CLI, Antigravity, opencode, pi, omp, …),
several at once, each in its own git worktree, behind one UI.

likha never calls a model API itself. The harness owns the model, the tool loop, file edits and
login. likha owns threads, worktrees, the UI, approvals and diffs.

Research checked 2026-12-15. Package versions and flags move fast: re-check before each phase.

Words: an *agent* (PLAN.md also says *harness*) is a coding-agent CLI likha drives. In code it is the
`Agent` interface in `src/agents/`. Phase 1 is specified in detail in `docs/SPEC-phase1.md`.

## Approach: ACP first, native adapters where ACP falls short

Every harness on our list speaks ACP (Agent Client Protocol: JSON-RPC 2.0 over stdio), either
natively or through an official adapter. One generic ACP client therefore covers all of them:

| Agent | ACP command | Native protocol (Phase 7, only if ACP is not enough) |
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

## Focus: Claude Code first

Decided 2026-12-16: the first and, until it works well, only real agent is **Claude Code**. Other
agents wait until Claude Code works end to end (Phase 4).

How likha drives it:

- **Phase 2–3: through ACP**, with the official adapter `@agentclientprotocol/claude-agent-acp`
  (0.117.1 on 2026-12-15; it wraps the Claude Agent SDK and speaks ACP over stdio). likha spawns it
  and talks to it with the generic ACP client in `agents/acp.ts`. This keeps the path to the other
  agents open: adding Gemini or Codex later is a registry entry, not new client code.
- **Phase 7: natively**, with `@anthropic-ai/claude-agent-sdk` (0.3.347 on 2026-12-15) in
  `agents/claude.ts`, only if ACP is missing something we need. What the SDK offers directly:
  `canUseTool` for approvals, `query.interrupt()` for cancel, `resume` and `forkSession` for threads.
- The user runs their own installed, signed-in `claude` CLI or sets `ANTHROPIC_API_KEY`. likha
  never shows a Claude login, stores Claude credentials or proxies a subscription. See the first risk.

WARN: re-check both package versions and the adapter's ACP feature list (permissions, cancel,
session load/resume) before Phase 2. They release often.

## Architecture

```
src/
  index.tsx            start the renderer
  app.tsx              state provider, route switch, global keys, size guard
  theme.ts             dark and light AppTheme, glyphs
  keys.ts              the keymap: status bar hints and help screen
  hooks/               useTheme, ThemeProvider
  screens/             MainScreen, NewThreadScreen, DiffScreen, HelpScreen, group dialogs
  components/          Pane, Sidebar, Transcript, MessageView, Composer, ApprovalBar, StatusBar
  state/               types, seed, reducer, sidebar rows, store (React context)
  agents/
    types.ts           Agent + AgentEvent: the only thing the UI knows about agents
    buffer.ts          batches streamed text every ~30 ms
    mock.ts            scripted fake agent (Phase 1, then tests)
    registry.ts        which agents exist, their ACP commands, "is it installed?" (Phase 4)
    acp.ts             generic ACP client (@agentclientprotocol/sdk) -> AgentEvent (Phase 2)
  core/                (Phase 5)
    db.ts              threads, groups, messages in bun:sqlite
    worktrees.ts       git worktree create/remove per thread (Bun.$)
    processes.ts       track every spawned agent; stopAll() on quit
```

Rules:
- The UI never imports an agent file directly, only `agents/types.ts` and the registry.
- `agents/`, `state/` (except `store.tsx`) and `core/` contain no React (`.ts` only), so they are
  tested without the UI.
- Every agent maps to the same events: text delta, tool call, approval request, turn done, error.
- Streaming text is buffered and flushed to React state every ~30 ms.

## Phases

Each phase ends with something runnable and tested.

1. **TUI foundations.** The whole UI on a mock agent: threads, groups, streaming transcript,
   approvals, cancel, diff view, help, dark and light themes. Spec: `docs/SPEC-phase1.md`.
2. **Claude Code.** ACP client in `agents/acp.ts` behind the same `Agent` interface, built on the
   official `@agentclientprotocol/sdk` (decided 2026-12-16, not hand-written JSON-RPC), spawning
   `claude-agent-acp`; a "claude" entry next to "mock" in the new-thread screen. Done when: a prompt gets a real streamed answer
   and quitting leaves no orphan process.
   Decided 2026-12-17 (plan: 9 steps, to go into `docs/SPEC-phase2.md` in step 1):
   - `@agentclientprotocol/claude-agent-acp@0.118.1` and `@agentclientprotocol/sdk@2.15.0` are pinned
     dependencies, not a global install.
   - The adapter runs the user's own `claude`: likha sets `CLAUDE_CODE_EXECUTABLE` to `Bun.which("claude")`
     (needs Claude Code 2.1.327 or newer); without it the adapter runs the Agent SDK's bundled binary.
   - Approvals (`session/request_permission`) and Esc (`session/cancel`) move into Phase 2: in default
     mode a turn waits forever for an answer. likha sets the session mode before the first prompt,
     because a new session can start in `auto` (`session-mode.js`).
   - `CLAUDE_AGENT_ACP_PROTOCOL=v1` pins the protocol (the old note's `..._EXPERIMENTAL_V2` does not exist).
   - Enhancements, planned 2026-12-18 (`docs/SPEC-phase2.md` section 7): UI/UX items, `/` commands,
     image pasting, saved sessions from outside likha, the harness's questionnaire tool, then ideas from
     T3 Code, Paseo, Orca and Warp: notifications, usage, `@` mentions, model and effort, large pastes,
     quit guard, undo, pinned threads and a command palette.
3. **Background service, more agents, any terminal.** Planned 2026-12-21: `docs/SPEC-phase3.md` (one likha
   service for many terminals, the agents of the old Phase 4, terminal support, key bindings, typography,
   settings). The old Phase 3 items below were done in Phase 2 (steps 8 and 9).
   Old Phase 3: **Live sign-off and mode sync, for Claude Code.** Approving or denying a real Claude Code file edit
   and Esc during a real turn, checked by the user; the plan-mode exit approval and a "mode changed"
   event, so the status bar shows the mode the agent is really in.
4. **More agents.** Moved into Phase 3 on 2026-12-21 (`docs/SPEC-phase3.md` part B). Only after Claude Code works end to end. `registry.ts` lists every ACP command
   above, detects which are installed, and the new-thread screen offers them. Done when: two different agents run side by side.
5. **Worktrees and persistence.** (Opening a folder as a project is already in Phase 1.) Each thread gets its own `git worktree`
   and branch; projects, groups, threads and messages saved in SQLite and reloaded on start.
   Done when: restart likha and everything comes back. Spec: `docs/SPEC-phase5.md` (2026-12-21); the
   SQLite half is already built (SPEC-v1), so the spec covers the worktrees.
6. **Real diffs.** `git diff` inside the thread's worktree replaces the mock diff in the diff
   screen. Done when: you can review what an agent changed before merging. Spec: `docs/SPEC-phase6.md`
   (2026-12-21): diff views per thread, then commit, merge, push and pull request.
7. **Native adapters, as needed.** The Claude Agent SDK first (our main agent), then Codex
   app-server. Spec: `docs/SPEC-phase7.md` (2026-12-21): only for a proven gap in ACP.

## V2: several agents in one thread

Proposed 2026-12-18, spec: `docs/SPEC-v2.md`. In one thread the user says "use GPT-6 Sol and Claude Opus
5.5 together to fix this issue". The thread's agent (Claude Code) starts a child agent on Codex with a
likha MCP tool, `delegate_task`, and reads its result. Each agent runs in its own harness on the user's
own subscription. This is how T3 Code (Orchestrator V2) and Paseo do it; no tool lets two models write
one reply.

- Needs Codex (pulled forward from Phase 4) and a model choice per thread (from the backlog).
- likha serves the tools over the existing ACP connection (`mcpServers` entry of type `acp`), which
  `claude-agent-acp` 0.118.1 supports. No extra process or port.
- A child is a saved thread with a `parentId`. Its approvals show in the parent; Esc in the parent stops
  it. Until Phase 5 worktrees, only one editing agent runs per folder at a time.

## Risks

- **Claude login terms (highest priority, since Claude Code is our first agent).** Anthropic does not allow third-party apps to offer Claude.ai login or
  route requests through subscription plans on users' behalf; the Agent SDK docs say to use API
  keys unless approved. Running the user's own unmodified, signed-in `claude` binary is a grey area.
  Do not name a feature "Claude Code". Re-read code.claude.com/docs/en/legal-and-compliance before
  shipping Claude support. Decided 2026-12-19 (docs/SPEC-providers.md): sign-in follows T3 Code, which
  runs the unmodified `claude auth login` and never reads, stores or sends Claude's credentials. This
  replaces the earlier rule "Do not build any Claude login flow"; the terms risk stays.
- **Other subscription terms** (ChatGPT login for Codex, Google login for agy/Gemini) are unconfirmed.
- **pi has no built-in approvals**; it runs tools without asking. Show that clearly in the UI.
- **opencode v2** is new and its ACP `session/resume` does not replay history.
- **agy -p** reportedly prints nothing without a TTY (unconfirmed); use `agy acp`.
- **Adapters drift** (claude-agent-acp and codex-acp release often): pin versions.
- **Native Windows** is untested for OpenTUI.

## Backlog (after Phase 1)

Ideas collected from the component TODOs, not scheduled yet:

- Messages: timestamps, copy a message, edit a sent message.
- Composer: steer a running turn or queue the prompt. Moved to SPEC-v1.md steps 12 and 13.
- Composer: plan composer for a harness's questionnaire tool. Moved to SPEC-phase2.md step 14.
- Models: pick a model per connected provider; show basic stats (context window, tokens used). The model
  choice moved to SPEC-v2.md step 3; the stats stay here.
- Transcript minimap (check whether OpenTUI can draw one).
- Split view: two threads side by side, like Orca (after Phase 4).
- Nested groups (add `parentId` to `Group`).
- Projects: rename and delete from the sidebar (adding by path is Phase 5).
- Sidebar buttons: settings, usage/statistics, update available.
- Dialogs: settings and onboarding (`type: "settings" | "onboarding"`, a header message), an options
  dialog with sections of labelled items, cards for stats.
- Light theme is already in `src/theme.ts` and follows the terminal; a manual toggle is not.
