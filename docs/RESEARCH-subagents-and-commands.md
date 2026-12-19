# Research: `/` commands show nothing, and subagents open new threads

Date: 2026-12-19. Two problems the user found in a live run. Research only; no code is changed.

## 1. `/` commands show no options

### Cause (verified)

- claude-agent-acp sends `available_commands_update` right after a session is set up, before any prompt.
  A probe log (`.probe/claude-allow-…`, local only) shows: `session/new` → result → the list (431 commands)
  → `session/prompt`. The adapter code: "the work that follows a session setup response … the session's
  commands" (`dist/v1/acp-agent.js`, `sendAvailableCommandsUpdate`). codex-acp sends one too.
- likha sends `session/new` only when the first prompt goes out (`prompt()` in `src/agents/acp-agent.ts`).
  So before the first prompt in a likha run, `agent.commands` is empty and the popup shows only
  "… lists its / commands after its first answer." That is the "no options" the user saw.
- The list is kept per agent, not per thread, so once any thread has a session, every thread of that
  agent shows it. After a restart it is empty again.
- Fixed in PLAN-inline-subagents phase 1 (`Agent.onChange`). Before: when the list arrived, likha did not redraw: `acp-agent.ts` stores it and emits no event. The
  popup changes only at the next unrelated state change.

### Fix options

| Option | Cost | Note |
|---|---|---|
| A. Open the session when a thread opens (`session/new` with no prompt) | starts the adapter early; not billed | the list is there before the first prompt; the thread's session is ready sooner |
| B. Save the last list per agent (settings or SQLite) and show it at start | small | can be out of date until a session sends a new one |
| C. Emit an event (or bump a counter) on `available_commands_update` | tiny | needed with A or B |

WARN: Claude Code keeps a session only from its first prompt (NOTE in `prompt()`), so a session opened by
option A and never prompted cannot be resumed later. A new one is made then; nothing is lost.

## 2. A subagent becomes a new thread in the sidebar

### What likha does now

- A thread in the sidebar comes only from likha's own MCP tool `delegate_task` (SPEC-v2): the child is a
  real likha thread with `parentId`, shown under its parent with `└`.
- Claude's own subagent tool (Task / Agent) makes no likha thread. Its tool calls come over ACP with
  `_meta.claudeCode.parentToolUseId`, and likha ignores that field, so they show flat in the parent's
  transcript, mixed with the parent's own calls.

### What the other tools do

| Tool | Child has its own session? | In the session list? | How you open it |
|---|---|---|---|
| Claude Code | no: "Subagents work within a single session"; own context window; transcript in `{session}/subagents/agent-{id}.jsonl` | no | a tool row `name(task)` in the parent, a panel of running subagents under the prompt, `/tasks` → Enter shows its transcript |
| OpenCode | yes: a child session with `parentID` | no: the list asks for `parentID: null` (`dialog-session-list.tsx`) | keys: Down opens the child picker, ←/→ next and previous child, Up back to the parent (`config/keybind.ts`) |
| T3 Code | yes: a child thread, `relationshipToParent: "subagent"` | no: `isListedThreadLineage` hides it (`threadShell.ts`) | one lifecycle row in the parent with the child's status and a link (`V2LifecycleRow.tsx`) |

Sources: https://code.claude.com/docs/en/sub-agents; OpenCode and T3 Code files through DeepWiki
(WARN: DeepWiki can lag the live repos). Not verified: Claude Code's Ctrl+O transcript view, OpenCode's
exact task row.

Common pattern: the parent shows one row per subagent (name, task, status, timer); the child's own
conversation opens from that row or a key; a child is never a top-level row in the list.

### What the adapter offers (verified in our `node_modules`, claude-agent-acp 0.118.1)

- `_meta.claudeCode.parentToolUseId` on every update of a subagent (`dist/sdk-to-acp.js:9-16`,
  `stampParentToolUseId`). A client can group those calls under the parent's Agent tool call.
- Native subagent sessions: a client that sends a `subagents` object in `clientCapabilities`
  (`clientSupportsSubagents`, `dist/acp-subagents.js:65`) gets `subagent_update` notifications naming a
  child session. The client cannot prompt that child (`restrictedChild`). WARN: the shape of
  `subagent_update` is not read yet.

### Options for likha

| Option | What changes | For |
|---|---|---|
| A. Hide child threads from the sidebar; keep the task card in the parent as the way in (T3 Code, OpenCode) | `sidebar.ts` drops rows with `parentId`; Esc or a key goes back to the parent | likha's `delegate_task` children |
| B. Group Claude's own subagent calls under its Agent tool row, with `parentToolUseId`; the row unfolds to the child's calls (Claude Code) | `acp.ts` keeps the id on `ToolCall`; `transcript.ts` nests them | Claude's native Task tool |
| C. Native subagent sessions (`subagents` capability), each child a hidden thread | larger; protocol is a draft | both, later |

A and B are independent and small. Decision for the user: whether a `delegate_task` child keeps its own
thread (hidden, opened from the card) or becomes only a nested part of the parent's transcript.

## Terms

- **subagent**: a helper agent that the main agent starts (Claude Code's Task / Agent tool).
- **parallel subagents**: several at once (not "swarm").
- **inline (nested) subagent**: the child's work shows inside the parent conversation, not as a new thread.
- **child session / child thread**: the child's own conversation; **drill into** it from the parent.
