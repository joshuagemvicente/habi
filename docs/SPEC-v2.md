# likha V2 spec: several agents in one thread

Written 2026-12-18. The user accepted the section 3 decisions on 2026-12-19.

Goal: in one thread, the user asks the thread's agent to work with another agent, for example:

> I want you to use GPT-6 Sol and Claude Opus 5.5 together to fix this issue.

The thread runs on Claude Code (Opus 5.5). Claude Code starts a **child agent** on Codex (GPT-6 Sol)
with a likha tool, gives it a task, and reads its result. Each agent runs in its own harness with the
user's own signed-in subscription (Claude plan, ChatGPT plan). likha passes the task and the result
between them; it never calls a model API and proxies no login.

What V2 is not: two models writing one reply, or one harness talking with another harness's account.
No orchestrator we checked does that (section 2).

## 1. Steps

One commit each. Each step is tested without a real `claude` or `codex` (fake ACP agents and the mock),
except the probes and the live check.

| # | Step | Done when | Status |
|---|---|---|---|
| 1 | This spec | — | ✓ |
| 2 | Codex through ACP: `src/agents/codex.ts` runs the pinned `@agentclientprotocol/codex-acp` 2.16.1 (a dependency, as claude's adapter), with the user's `codex` as `CODEX_PATH`; its own mode ids (`codexModes`); no plan mode | fake-agent tests; `bun scripts/probe-claude.ts --codex` (and `--resume`, `--steer`) run by the user | code ✓; probe `--resume` ✓ (user, 2026-12-18); default and `--steer` wait |
| 3 | Model choice per thread (backlog item "Models"): the agent lists its models (ACP config option of category `model`), the thread keeps one (`Thread.model`, schema 3); Ctrl+L picks it from a list, filled after the thread's first turn; `session/set_config_option` sets it before each prompt | fake-agent and app tests; probe: `claude` and `codex` list their models (the probe's `models` field) | code ✓, probes wait |
| 4 | Child threads in the state: `Thread.parentId`, `Thread.task`; saved in schema 4. At load, a child whose turn ran at quit is `failed` ("stopped by quit"), and that result is queued to its parent (section 6) | reducer and `db.test.ts` tests; a restart keeps the tree | ✓ (`Thread.parentId`, `Thread.task` = title, mode, status, result; `taskReport` in `src/state/tasks.ts`; no foreign key on `parent_id`, so a child can be written before its running parent; deleting a parent deletes its children and stops their turns) |
| 5 | The likha MCP server (section 4), served over the ACP connection (section 5) | in-memory SDK test: the agent lists the tools and calls `list_agents`; both `session/new` and `session/resume` declare the `likha` server (today both pass `mcpServers: []`, `acp-agent.ts`), so a resumed parent keeps its tools | code ✓ (`list_agents`); probe `--tools` waits |
| 6 | `delegate_task` (async, the default): start a child, stream it; a finished child wakes the parent (section 6) | fake-agent test: parent on fake A, child on fake B, the wake-up prompt reaches A | ✓ (app test: parent on the fake ACP agent, child on the mock) |
| 7 | `wait: true` (at most 45 s, `review` only), `task_status`, `cancel_task` | reducer and fake-agent tests; probe by the user: Claude Code's MCP tool timeout is above 45 s | code ✓ (app tests); probe `--wait` waits |
| 8 | Approvals of a child in the parent thread, in a list (section 7); Esc in the parent cancels its children | app tests with the mock: two approvals at once both reach the user | ✓ (app tests) |
| 9 | UI: a child card in the parent's transcript; the child under its parent in the thread list | app tests | ✓ (app and reducer tests) |
| 10 | One editing agent per folder until worktrees exist (section 7) | reducer test: a second `edit` child waits | ✓ (app tests: the store holds the line, not the reducer) |
| 11 | Live check by the user: the prompt above in a real thread | Codex and Claude both work on the fix; quit leaves no process | |

After step 11: provider connection in a dialog (status, sign-in, API keys), `docs/SPEC-providers.md`.

Step 2 probe `--codex --resume` (user, 2026-12-18, under bun, codex-cli 0.177.4):
- Resume in a new process works; the session kept its mode (`read-only`) and remembered the word.
- Quit is clean: the adapter exits 0 on stdin close, and its process group is empty in about 30 ms.
- A new session starts in `agent`; likha sets the thread's mode before each prompt, as for Claude.
- NOTE: Codex starts the user's own MCP servers from `~/.codex/config.toml` in each session. Their errors
  (a server that needs a login, a startup tool call that fails) only reach stderr, which likha keeps
  out of the screen. An `AppServerUnavailableError` at quit is the adapter loading commands while it
  stops; the exit code is still 0.
- WARN: the user's codex-cli 0.177.4 runs as `CODEX_PATH`, while the adapter pins `@openai/codex`
  ^0.178.0. It works now; an adapter update can need a newer CLI.
- likha drops `config_option_update` and `session_info_update`, as it does for Claude.

## 2. How other orchestrators do it (checked 2026-12-18, in their source)

Both use the same flow, and so does likha:

```
user prompt ─▶ parent agent reads it ─▶ calls a "list" tool (valid agents and models)
            ─▶ calls the delegate tool (agent, model, task) ─▶ orchestrator starts a child thread
            ─▶ tool returns at once ─▶ child runs on its own harness and subscription
            ─▶ child ends ─▶ orchestrator posts "task finished: <result>" into the parent's conversation
            ─▶ parent starts a new turn, reads the result, continues
```

Neither tool reads the user's prompt itself: the parent agent picks the provider and model in the tool
arguments. Both serve the tools from their own MCP server.

| | T3 Code (`pingdotgg/t3code`) | Paseo (`getpaseo/paseo`) |
|---|---|---|
| Server | MCP `t3-code`, streamable HTTP on `127.0.0.1:<port>/mcp` (`McpSessionRegistry.ts`) | MCP `paseo`: in-process SDK server for Claude, HTTP on loopback for Codex and OpenCode (`runtime-mcp-config.ts`) |
| Who is calling | a random bearer token per provider session, scoped to thread and provider (24 h idle) | a random bearer token per agent, plus `PASEO_AGENT_ID` in the env (`mcp-token-registry.ts`) |
| List tool | `orchestrator_capabilities`: providers, models, options, modes | `list_providers`, `list_models`, `inspect_provider`, `list_profiles` (profiles have "when to use" notes) |
| Delegate tool | `delegate_task { task, target?{providerInstanceId, model, …}, title?, role?, isolation?: shared\|worktree, mode?: async\|wait, timeoutMs? }`; no `target`: the parent's provider and model | `create_agent { title, provider: "codex/gpt-5.4", initialPrompt, settings?, workspaceId? }` |
| Default | `async`: returns at once, "Completion wakes this thread. Do not wait on it or poll it" | always returns at once |
| Waiting | `wait` blocks at most 45 s, then falls back to async | a wait helper, at most 30 s (provider tool timeout is about 60 s) |
| Wake-up | a queued user message with the result starts a new parent turn | a queued message (`steer` by default): "Agent X finished" + last reply, cut at 4000 chars, then `get_agent_activity` |
| Child context | only the task text (+ role prefix): "No parent history" | only `initialPrompt` (+ optional system prompt) |
| Approvals | answered in the child thread, shown through the parent; an agent never grants one | sent to the parent agent, which may answer with `respond_to_permission` |
| Modes | a child's mode is never wider than the parent's | set by the parent |
| Files | `shared` (default, same folder, no lock) or `worktree` from the parent's HEAD | same workspace by default (no lock), or a worktree made first |
| Other tools | `task_status`, `task_cancel`, `t3_thread_wait/send/read` | `send_agent_prompt`, `cancel_agent`, `archive_agent`, `get_agent_status` |
| Depth | nesting allowed (no limit found) | no limit found |

Known T3 Code bugs to avoid: a provider switch inside a thread keeps an MCP token scoped to the old
provider, and `delegate_task` then fails with `parent_not_active` (issues #16565, #18852, #22748).

What likha takes: T3 Code's tool shape and child threads, async by default with a short `wait`, the
wake-up message, a child never wider than its parent, and approvals that only the user grants (not
Paseo's agent-answered permissions). What likha does differently: the tools travel over the ACP
connection (section 5), so likha needs no HTTP port and no token; and depth is 1.

## 3. Decisions

- Decided: the thread's own agent leads. likha does not split the prompt itself; the parent
  agent reads "use GPT-6 Sol and Opus together" and calls `delegate_task`. No new key or screen is needed
  to start it.
- Decided: a child gets only the task text the parent writes, and the folder. It gets no
  copy of the parent's transcript, so its answer is independent (a real second opinion).
- Decided: a child is a normal likha thread with `parentId`. It is saved, it resumes after a
  restart like any thread, and the user can open it and read it. The user sends messages to the parent,
  not the child (as T3 Code).
- Decided: no thread switches its agent. NOTE: reversed on 2026-12-19 by SPEC-phase2 step 25 (context handoff); each session still gets its own binding. Delegation replaces switching, so the T3 Code token
  bug (section 2) cannot happen: each session's MCP server is bound to that session and never moves.
- Decided: a child may not delegate again in V2 (depth 1). The tools are not offered in a
  child's session.

## 4. The likha MCP server

Name `likha`. Claude Code sees the tools as `mcp__likha__<tool>`.

| Tool | Input | Result |
|---|---|---|
| `list_agents` | — | each installed and signed-in agent: id, label, models (id, name), default model, permission modes |
| `delegate_task` | `agent?`, `model?`, `title` (cut at 60 characters), `prompt`, `mode: "review" \| "edit"`, `wait?: boolean` (default false; only for `review`) | `{ taskId, status }`; with `wait` and a child that ends within 45 s, also the result |
| `task_status` | `taskId` | `running`, `waiting-approval`, `done` (with the result), `failed` (with the error), `cancelled`; `waiting-approval` comes from the child thread's status, not from `Task.status` |
| `cancel_task` | `taskId` | the status after the cancel |

- No `agent` or `model`: the parent's own (as T3 Code).
- `mode: "review"` starts the child in plan mode (no file changes); Codex has no plan mode, so a Codex
  child starts in `read-only`. `mode: "edit"` starts it with the
  parent thread's permission mode, never a wider one.
- A result is the child's last reply, cut at 4000 characters with a note to read the child thread
  (as Paseo).
- An unknown `agent` or `model` is a tool error that lists the valid ids, so the parent can retry.
- WARN: the model ids ("gpt-6-sol", "claude-opus-5-5") are whatever each harness reports in step 3.
  likha never hard-codes them.

## 5. Serving the tools over ACP

ACP lets a client serve MCP servers over the same connection: the session declares
`{ type: "acp", name: "likha", serverId }` in `mcpServers`, and the agent sends each MCP request back as an
`mcp/message` request. No extra process, port or token.

Verified in the installed packages (read in source, not run):
- `claude-agent-acp` 0.118.1 advertises `mcpCapabilities: { http: true, sse: true, acp: true }`
  (`dist/v1/acp-agent.js:578-583`) and maps an `acp` server to Claude Code's MCP config
  (`dist/mcp-servers.js:57-90`).
- `@agentclientprotocol/sdk` 2.15.0 has the server side in `experimental/mcp-server` (`fromMcpServer`,
  `McpOverAcpProvider.registerServer`), and a loopback HTTP bridge in `experimental/mcp-http`
  (`McpOverAcpHttpBridge.toHttp`) for agents that accept only URLs.
- `fromMcpServer`'s second argument gives the request's `sessionId` and `toolCallId`. likha uses
  `sessionId` to find the parent thread; `admit` rejects a session that is not a live parent.

- Step 5 (done in code): `src/agents/likha-mcp.ts` builds the server with `fromMcpServer` and
  `@modelcontextprotocol/server` 2.6.0 (pinned, with `zod` 4.6.7). `createAcpAgent`'s `servers` option
  registers it on each connection with `McpOverAcpProvider`; its `admit` lets discovery through and
  rejects a `tools/call` whose session was not declared the server. Only Claude Code gets it (`index.tsx`).
- NOTE: `acp-agent.ts`, `acp.ts` and the fake agent import from `@agentclientprotocol/sdk/unstable`: only its
  types have `mcp/message` and `acp` servers. WARN: the API is unstable and experimental; the SDK is
  pinned (2.15.0); re-check on each update.
- WARN: `claude-agent-acp` serves an `acp` server to Claude Code through a loopback HTTP bridge, and
  Claude Code must discover it with `server/discover` (`mcp-servers.js:148-160`). With
  `MCP_PROTOCOL_NEGOTIATION=legacy` it sends `initialize` and the server fails. The user's probe
  `bun scripts/probe-claude.ts --tools` checks the real path (`toolCalled`, `listedMock`).
- NOTE: `list_agents` lists an agent's models only after it has run a turn in likha (step 3). Step 6
  passes an unknown model to the child, whose session then says it is not offered (a notice).
- NOTE: `fromMcpServer` imports `@modelcontextprotocol/server`, which was not installed. Step 5 added it,
  pinned at 2.6.0 (package.json); acp-agent.test.ts ("a session with tools lists them and calls list_agents") runs it.
- WARN: `codex-acp` 2.16.1's README lists MCP-over-ACP ("Client-provided MCP servers over stdio, HTTP,
  or the existing ACP connection"); not run. Codex is a child in V2 and gets no likha tools, so this
  matters only when Codex leads.

## 6. Turns and waking the parent

- Default (`wait: false`): the tool returns at once with the `taskId`; the parent can start more
  children and keep working. Its description says: "Completion wakes this thread. Do not poll." The
  parent's transcript shows each child as a card (agent, model, title, live status, elapsed time).
- When a child ends, likha sends the parent a wake-up prompt: "Task `<title>` on `<agent>/<model>`
  finished: <result>".
  - The parent is idle: likha sends it at once, as Send now does. The queue alone is not enough: it is
    sent only when a turn ends with "end" (`store.tsx`), so an idle parent would never wake.
  - The parent's turn runs: likha steers it in when the agent can steer (SPEC-v1 step 13), and queues
    it otherwise (SPEC-v1 step 12: visible, editable, saved).
  - A wake-up still in the queue after Esc or a restart is not sent by itself, as any queued prompt.
- `wait: true`: the call blocks at most 45 s (T3 Code's limit; Paseo uses 30 s), so it stays under the
  agent's MCP tool timeout. A child that ends in time returns its result and sends no wake-up; a child
  still running returns `running`, and the wake-up comes later as above.
- `wait` is for `review` children only. An `edit` child waits for the folder while the parent's turn
  runs (section 7), and the parent's turn runs for the whole call, so a waited `edit` child would always
  time out. `wait: true` with `mode: "edit"` is a tool error.
- WARN: the 45 s limit is T3 Code's, set under its harness's timeout. Claude Code's own MCP tool timeout
  is not checked; step 7 confirms it with a probe run by the user.

Step 6 as built (`src/state/store.tsx`, `src/agents/likha-mcp.ts`):
- The store fills `TaskHost.delegate`. It finds the parent by the calling session (a map filled as the
  `session` event comes, since the tool call can come before that state has rendered), checks the agent
  and model ids, and adds the child (`task-start`, not selected) in the parent's project and group.
- A child's permission is the parent's when its agent has that mode, else `supervised`. A `review` child
  of an agent without plan mode (Codex) runs `supervised` (read-only); a parent in plan mode only starts
  `review` children.
- The result is the child's last reply: the text after its last tool call that started. An error turn's
  result is the error message.
- Every end wakes the parent, except `cancelled` (step 8).
- A child that ends while it is not the open thread gives a desktop notification, like any thread.

Step 7 as built:
- `TaskHost` has `wait`, `status` and `cancel`; `startingHost` answers them with an error until the
  store fills them (and in the probe and tests).
- A waiting call (`wait`, `cancel_task`) "claims" the child's end: it gets the result, and the parent
  gets no wake-up. When the wait ends at the limit, the claim goes, so a later end wakes the parent (also
  into a turn that still runs). When the parent's turn ends during the wait (Send now, an error), its
  claims go too, so the child's later end wakes the parent, also into the next turn.
- `cancel_task` cancels the child's turn and waits for its end (at most 10 s) before it answers.
- `task_status` reads the state as rendered, so a status asked in the same moment as the end can still
  say `running`.
- The probe `bun scripts/probe-claude.ts --wait` makes Claude call `delegate_task` with `wait: true`,
  and its pretend child ends after 47 s. `waitResultSeen: true` means Claude's MCP tool timeout is above
  45 s; `false` with a `waitedMs` means Claude gave up first, and likha's limit must go down.

## 7. Approvals, cancel and the folder

- A child's approval request shows in the parent thread's approval bar, labelled with the child's agent
  and title. The child's thread shows it too.
- Approvals wait in a list, and the bar shows the first. Today `Thread.approval` holds one, so a second
  request (the parent's own and a child's at the same time) would replace the first; step 8 changes it.
- Esc in the parent cancels the parent's turn and every running child. When the parent is idle and
  children still run, Esc cancels the children. Deleting a parent asks first, and cancels and deletes
  its children.
- Until Phase 5 (a worktree per thread), all agents of a thread share one folder. Only one turn that can
  edit runs per folder at a time: an `edit` child waits while the parent or another `edit` child edits,
  and its card says "waiting for the folder". `review` children run in parallel.
- NOTE: when worktrees land, an `edit` child gets its own worktree and branch, and the parent merges or
  reviews its diff. That is the T3 Code and Paseo pattern; it is out of V2.

Step 8 as built:
- No new state: each thread still holds one approval (the agent asks one at a time per session). The
  parent's view lists its own approval first, then each child's that waits; the bar shows the first, with
  the child's agent and task title and "N more waiting", and answers it in the thread it belongs to.
- While a child's approval shows, the parent's composer is hidden, as for the parent's own approval.
- Esc in the parent: a shown approval takes it (reject), as before. Else Esc cancels the parent's running
  turn and each running child.
- Decided in step 8: a cancelled child wakes no thread, whoever cancelled it (Esc in the parent or in the
  child, or `cancel_task`). The user or the parent stopped it; its thread keeps the status.
- The delete confirm names the child threads: "Delete this thread, its messages and its N child threads?
  Running children are stopped."

Step 9 as built (changed 2026-12-19 by PLAN-inline-subagents phase 2: a child has no row in the list, as in
T3 Code and OpenCode; it opens from its card, and its transcript starts with `‹ back to <parent>`; Esc in a
child with nothing to stop goes back; the group counts still take children, so their ◐ and ◆ show):
- `task-start` also adds a `{ role: "task", threadId }` message to the parent, so the card sits where the
  child started. The card reads the child thread live: `⧉ task <title>  <Agent>/<model> · <mode>`, then
  its state (running with a timer, waiting for approval, done, failed, cancelled), then the first line of
  its result. A click on the card opens the child thread. A card whose child was deleted says so.
- In the thread list a child follows its parent, marked `└`. A child moved to another group, or whose
  parent the filter hides, stands alone.
- The elapsed time shows while the child runs; an ended card shows no time.

Step 10 as built (`src/state/store.tsx`):
- The store keeps the folder of each running turn that can edit: a turn not in plan mode and not a
  `review` child. An `edit` child whose folder is busy waits in a line (no state: its task is `running`
  and its thread `idle`, and the card says "waiting for the folder"). Each turn end starts the waiting
  children whose folder is free, in order.
- A `review` child never waits and never holds the folder, also on an agent without plan mode (Codex
  runs it `supervised`).
- The line holds only children. A prompt the user sends to any thread starts at once, as before: the
  user decides. NOTE: so the parent can still edit while its `edit` child runs, when the user prompts it.
- `cancel_task`, Esc in the parent, and Esc in the child take a waiting child out of the line; it ends
  `cancelled` without a turn. A deleted child leaves the line. A child that waits at quit loads as
  `failed` ("stopped by quit"), as any running task.

## 8. Risks

- Each child uses the user's own subscription and counts against its limits. The child card shows a
  usage-limit error like any thread (`error` kind `usage-limit`).
- Subscription terms (PLAN.md, Risks): Claude login and ChatGPT login inside a third-party app are both
  unconfirmed. likha still only starts the user's own signed-in CLIs.
- Two agents in one folder can still collide through the parent: the parent may edit while a `wait: false`
  `edit` child waits. Section 7 serialises it; worktrees fix it.

## 9. Not in V2

A child that delegates again, a worktree per child, merging a child's diff, a "delegate" key or slash
command for the user, agent profiles with notes (Paseo), Codex or another agent as the parent (works
only if section 5's WARN passes), switching a thread's agent.
