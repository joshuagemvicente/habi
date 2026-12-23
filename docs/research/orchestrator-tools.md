# Orchestrator tools: what Habi needs

Written 2026-12-23 against Habi v0.3.0 (`f0c69f6`). Status: **research and proposal for review**. This report records the original research proposals. The seven-tool foundation and initial skill shipped in v0.4; see [Delegation](../../web/content/docs/delegation.mdx). Other recommendations remain unassigned. Nothing in this report is implemented merely by inclusion.

Companion: [Habi skills proposal](habi-skills-proposal.md).

## 1. Recommendation

**Build a small, honest delegation layer first. Leave files, shell, search, web and browser to the agents Habi runs.**

Habi has four agent tools today: `list_agents`, `delegate_task`, `task_status` and `cancel_task`. The shape is right, but an agent cannot fully trust or recover what they report. The proposed order:

1. **Correct the existing four.** A queued task reports `running`, a review task on some agents gets no instruction to leave files alone, and a repeated call starts a second task.
2. **Add three tools:** `get_context`, `list_tasks` and `send_to_task`. With these an agent can learn its limits, find its work after losing context, and continue a child instead of starting over.
3. **Then expose workspaces**, on top of the draft worktree spec, not beside it.
4. **Then consider** pull request wake-ups, one shared MCP server list, and file sharing.

That gives a **minimum foundation of seven tools**. For comparison, Paseo documents 71 built-in tools and T3 Code's source registers 101. Every tool costs context in every session, and in supervised modes it can cost an approval prompt too.

Three rules hold throughout:

- **Only the user approves.** No agent tool answers an approval.
- **Harness first.** Habi adds a tool only when it owns state that the agent cannot reach: threads, tasks, workspaces, wake-ups.
- **Every changing call is safe to retry**, or says that its outcome is unknown.

## 2. Evidence

| Mark  | Meaning                                                          |
| ----- | ---------------------------------------------------------------- |
| **D** | Stated in official documentation                                 |
| **S** | Read in source at the pinned commit                              |
| **O** | Observed by running Habi's own code with a fake in-memory agent  |
| **–** | Not found in the material read. This does not prove it is absent |

| Product  | Official repository                                                                         | Pinned version                                                                                                                                |
| -------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| T3 Code  | [pingdotgg/t3code](https://github.com/pingdotgg/t3code)                                     | [`5af8b66`](https://github.com/pingdotgg/t3code/tree/5af8b66ed9dac8aebff33296b86fed2af09971b7), 2026-12-23; packages say 0.1.17               |
| OpenCode | [anomalyco/opencode](https://github.com/anomalyco/opencode) (`sst/opencode` redirects here) | [v2.6.7, `e78283a`](https://github.com/anomalyco/opencode/tree/e78283a2217c8c7501c5b45a4687ab1781f8e8c2), 2026-12-22                          |
| Orca     | [stablyai/orca](https://github.com/stablyai/orca)                                           | [`0079f43`](https://github.com/stablyai/orca/tree/0079f438a7097e0769812c5f1bfb21c8807970e3), 2026-12-23; latest release that day was v1.4.320 |
| Paseo    | [getpaseo/paseo](https://github.com/getpaseo/paseo)                                         | [v0.22.4, `c0accf5`](https://github.com/getpaseo/paseo/tree/c0accf5796c054f3c5a7efb20db2e85ea9af049e), 2026-12-22                             |

**None of the four products was run.** Their behaviour below is documented or source-read, never observed. T3 and Orca are pinned to development commits, so a released build can differ.

OpenCode is a different kind of product: a coding agent that Habi runs. It is useful here mainly for showing what a harness already provides.

## 3. Five layers that are easy to confuse

| Layer                  | Who uses it                                  | Habi example                                 | Rule                                    |
| ---------------------- | -------------------------------------------- | -------------------------------------------- | --------------------------------------- |
| **Agent tool** (MCP)   | A model                                      | `delegate_task`                              | Small, structured, permission-aware     |
| **CLI**                | A person, a script, or an agent with a shell | `habi doctor`                                | Has no agent or thread commands today   |
| **UI action**          | A person                                     | Approve, cancel, `Ctrl+G` diff, change model | May do things that no agent tool may do |
| **Harness capability** | The agent itself                             | Read, edit, shell, web, own subagents        | Habi does not rebuild it                |
| **Integration**        | Habi or the harness                          | `gh`, an MCP server, a browser               | Reuse its existing sign-in              |

A **skill** is none of these. It is text that teaches an agent when and how to use tools. See the companion document.

### Why MCP before CLI for agents

T3, Orca and Paseo all offer a CLI that agents can use. Habi should still start with MCP:

- **Identity.** An MCP call is tied to a session, so Habi knows which thread is calling ([http-server.ts](../../src/agents/mcp/http-server.ts)). One adapter process serves several threads of an agent ([client.ts](../../src/agents/transports/acp/client.ts)), so an environment variable could not name the caller. Paseo's CLI relies on such a variable, `PASEO_AGENT_ID`.
- **Version.** The MCP server is the running service. A `habi` found on PATH can be a different version.
- **Approval.** A CLI call is a shell command, so it brings shell approval prompts.

The cost is Pi. Its adapter does not forward MCP servers, so Pi can receive tasks but cannot start them ([pi/acp.ts](../../src/agents/providers/pi/acp.ts)). Paseo documents a native, in-process route for its tools in Pi, so a separate Pi bridge may be possible. It was not investigated.

## 4. Habi today

### 4.1 Agent tools that exist

All four are in [habi-server.ts](../../src/agents/mcp/habi-server.ts), with behaviour in [engine.ts](../../src/core/engine.ts).

| Tool            | Input                                                                                                   | Returns                                                          |
| --------------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `list_agents`   | none                                                                                                    | Agent id, label, models, efforts, permission modes, plan mode    |
| `delegate_task` | `title`, `prompt`, `mode` (`review` or `edit`); optional `agent`, `model`, `effort`, `worktree`, `wait` | `taskId` and `running`, or the result if `wait` finishes in 45 s |
| `task_status`   | `taskId`                                                                                                | Status, and the full result when it ended                        |
| `cancel_task`   | `taskId`                                                                                                | Status after the cancel                                          |

**Already good, and worth keeping:**

- Completion wakes the parent, so there is no polling.
- A child starts with only its prompt. A child cannot delegate.
- A child gets the parent's permission mode, or Supervised if its agent lacks that mode.
- A task can be read or cancelled only by the thread that started it.
- Delegated edits in one folder run one at a time.
- A `worktree` path must belong to the project's repository.

### 4.2 Gaps in those tools

"Observed" means a probe drove the real engine and MCP server at `f0c69f6` with a fake agent.

| #   | Finding                                                                                                                                                                           | Evidence            | Consequence                                                                                                                                |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| G1  | An edit task that waits for the folder reports `running`, although its agent never started                                                                                        | O                   | The parent cannot tell "working" from "blocked by my own turn"                                                                             |
| G2  | The prompt of that queued task is only in memory; its thread has no messages                                                                                                      | O; restart effect S | After a restart the task shows as failed and its instructions are gone                                                                     |
| G3  | On an agent without plan mode, such as Codex, a `review` child receives exactly the caller's prompt. Habi adds no "do not change files" text                                      | O                   | The delegation docs say the child "is told to work without file changes". Supervised mode still asks, but the child does not know the rule |
| G4  | The same `delegate_task` call sent twice starts two tasks                                                                                                                         | O                   | A retry after a lost reply duplicates work                                                                                                 |
| G5  | There is no limit on concurrent children: 42 review children started together                                                                                                     | O                   | One bad loop can use up an account's quota                                                                                                 |
| G6  | If the user continues a finished child, `task_status` still says `done` with the old result while it runs. The parent is woken again when that turn ends                          | O                   | Follow-ups need a separate record for each run                                                                                             |
| G7  | The wake-up cuts a result at 4,000 characters and says to read the rest "in the thread". The agent cannot open a thread, but `task_status` returns the full text (9,000 of 9,000) | O                   | The fix is one sentence                                                                                                                    |
| G8  | If the child's agent ignores a cancel, `cancel_task` returns `running` after 10 s                                                                                                 | O                   | It looks as if the cancel did nothing                                                                                                      |
| G9  | There is no way to list tasks                                                                                                                                                     | O                   | After compaction, a parent that lost a `taskId` cannot recover it                                                                          |
| G10 | There is no way to send a follow-up to a child                                                                                                                                    | O                   | Every correction pays for a new agent with no context                                                                                      |
| G11 | `list_agents` leaves out usage limits and sign-in state, though Habi holds limits and can check sign-in                                                                           | O; auth S           | A parent can choose an account at 97% of its limit                                                                                         |
| G12 | The MCP server reports version `1.0.0`, not Habi's version                                                                                                                        | O                   | A skill cannot tell which contract it has                                                                                                  |
| G13 | No tool declares annotations or an output schema                                                                                                                                  | O                   | Clients cannot separate a read from a change                                                                                               |

G2 also contradicts the comment in [types.ts](../../src/state/types.ts) that the task's prompt is the child's first message.

### 4.3 What only people can do in Habi today

Start, delete, move and rename threads; switch agent, model and effort; approve and answer questions; steer and queue; resume earlier sessions; view the working diff; reference open pull requests; manage accounts and sign-in; install agents; control the service.

Most of these should stay with people.

## 5. Capability matrix

Sources for each column are in section 13.

### 5.1 Foundation

| Capability                         | T3 Code                                            | OpenCode v2                             | Orca                                          | Paseo                                      | Habi v0.3                                     |
| ---------------------------------- | -------------------------------------------------- | --------------------------------------- | --------------------------------------------- | ------------------------------------------ | --------------------------------------------- |
| Delegate to another vendor's agent | Yes D S                                            | Own subagents, any configured model D S | Yes D                                         | Yes D S                                    | Yes O                                         |
| Discover agents, models, effort    | `orchestrator_capabilities` S                      | `models` S                              | `agent installed` D                           | Providers, models, profiles with notes D S | `list_agents`; models known after first use O |
| Task states                        | Queued, starting, running, waiting, 4 end states S | Background result on idle D             | Task, dispatch and worker are separate D      | Status, `waitingOn`, pending permissions D | Running, waiting-approval, 3 end states O     |
| Wait                               | Wake-up; wait up to 45 s S                         | Wake-up D                               | Wake-up; `check` D                            | Durable subscription D                     | Wake-up; review wait up to 45 s O             |
| Cancel                             | Also stops the child's delegates S                 | `cancel`, `interrupt` S                 | Stop; says when unproven D                    | Cancel, archive or kill D S                | Yes, with G8 O                                |
| Follow up with a child             | `t3_thread_send` S                                 | Pass `sessionID` D S                    | `send --to dispatch:` D                       | `send_agent_prompt` D                      | User only                                     |
| Safe retry                         | `clientRequestId` S                                | –                                       | Request ids, unknown outcomes D               | –                                          | None for tools. UI commands have receipts S   |
| Nested delegation                  | Child-of-child state exists S                      | Depth 1 by default D                    | Depth 4 by default D                          | –                                          | Depth 1 O                                     |
| Who approves a child               | User; a child never exceeds its parent's mode D    | User, by rules D                        | User. Coordinator can deny; allow is opt-in D | User, or an agent for its descendants D    | User only S                                   |
| Context sent to a child            | Only the task S                                    | Only the prompt S                       | Task spec plus worker preamble D              | Only the prompt D                          | Only the prompt O                             |
| Switch agent in one thread         | Budgeted handoff D                                 | Model change, same harness              | –                                             | Handoff skill starts a new agent D         | Up to 64,000 characters S                     |

### 5.2 Workspace, Git and review

| Capability                    | T3 Code                                | OpenCode v2                      | Orca                              | Paseo                              | Habi v0.3                           |
| ----------------------------- | -------------------------------------- | -------------------------------- | --------------------------------- | ---------------------------------- | ----------------------------------- |
| Create a worktree             | UI and tool D S                        | UI plugin, tool D S              | UI and CLI D                      | UI, CLI and tool D                 | None. Accepts an existing path S    |
| Remove a worktree             | UI D                                   | Tool; force needs user consent S | UI and CLI with checks D          | Archive returns warnings first D   | None                                |
| Prepare a new worktree        | `t3.json` scripts D                    | Plugin strategies D              | `orca.yaml`, `.worktreeinclude` D | `paseo.json`, `.worktreeinclude` D | None                                |
| Diff review                   | Turn and branch D                      | File changes and undo D          | Against the start ref D           | Against the base D                 | Working tree against HEAD S         |
| Commit and push               | UI; agents by shell D                  | Shell                            | UI D                              | Terminal or agent D                | Agent shell only                    |
| Pull request tools for agents | Create, read, review, merge, CI logs S | –                                | Mostly UI; `gh` by shell D        | Watch only D S                     | None. User can reference open PRs S |
| Wake on PR checks             | Yes D S                                | –                                | –                                 | Yes D S                            | None                                |
| Issues                        | Tools and UI D S                       | –                                | UI; Linear and Jira CLI D         | –                                  | None                                |

### 5.3 Execution, evidence and operations

| Capability                         | T3 Code                                 | OpenCode v2                | Orca                                  | Paseo                             | Habi v0.3                                                   |
| ---------------------------------- | --------------------------------------- | -------------------------- | ------------------------------------- | --------------------------------- | ----------------------------------------------------------- |
| Terminals agents can use           | User terminals D; no agent tool found S | `shell`, with background D | Full terminal CLI D                   | Create, capture, send keys D S    | Harness shell only                                          |
| Project scripts and services       | `t3.json` actions D                     | –                          | Setup and default tabs D              | Start and stop named scripts D    | None                                                        |
| Browser                            | `preview_*` tools S                     | Desktop app browser D      | Built-in browser CLI D                | Desktop browser, off by default D | None. Shows images from agents S                            |
| Computer use or devices            | Device tools S                          | –                          | Desktop, iOS, Android D               | –                                 | None                                                        |
| Share output                       | HTML, attachments S                     | Artifacts S                | Public links D                        | –                                 | None                                                        |
| One MCP server list for all agents | Yes D                                   | Own config D               | Yes D                                 | –                                 | None                                                        |
| Accounts                           | Several per provider D                  | Credential switch S        | Switch account by CLI D               | Custom provider entries D         | Several Claude and Codex accounts S                         |
| Restart behaviour                  | Workflows resume from checkpoints D     | –                          | Agents survive app quit, not reboot D | Optional resume, off by default D | Turns end; children fail; the parent gets a queued notice S |
| Notifications                      | Desktop and mobile D                    | –                          | System, sound, badge D                | Desktop and mobile D              | Terminal notification or bell S                             |
| Schedules and workflows            | Yes D S                                 | Automations S              | Yes D                                 | Schedules, heartbeats D S         | None                                                        |
| Remote machines                    | Yes D                                   | `machine` tools S          | Yes D                                 | Yes D                             | None                                                        |
| Control by outside agents          | OAuth MCP server D                      | Server API S               | CLI                                   | Optional MCP server D             | None                                                        |

### 5.4 What the comparison shows

- **All three orchestrators converge on the same core:** discover, start, wake, follow up, cancel, inspect. Habi lacks follow-up and proper inspection.
- **T3 and Paseo tell agents to end the turn instead of polling**, as Habi already does.
- **They differ most on pull requests.** T3 gives agents the full set. Paseo gives agents only the watch, and shell does the rest. Paseo's split suits Habi better, because only waking a thread needs an orchestrator.
- **They differ on approvals.** Paseo lets a parent agent approve its descendants. Orca makes that an opt-in setting. Habi's user-only rule is the safer default and easy to explain.
- **Honest uncertainty is a feature.** Orca reports `stop_unknown` and does not claim a process ended. Habi's prompt delivery already works this way, and its tasks should too.

## 6. Proposed foundation

Labels: **Existing** is in v0.3.0. **Change** alters an existing tool. **New** does not exist. Names and fields are proposals.

### 6.1 The seven tools

| Tool            | Label            | Purpose                                                       |
| --------------- | ---------------- | ------------------------------------------------------------- |
| `list_agents`   | Existing, change | Choose an agent that can do the work now                      |
| `delegate_task` | Existing, change | Start one child safely                                        |
| `task_status`   | Existing, change | Read one task truthfully and in full                          |
| `cancel_task`   | Existing, change | Stop a run, and say if that is not confirmed                  |
| `get_context`   | New              | Learn version, features, own thread, limits, and load a guide |
| `list_tasks`    | New              | Find this thread's tasks again                                |
| `send_to_task`  | New              | Continue or correct a child                                   |

### 6.2 Task state

```text
queued ──► running ◄──► waiting-approval
   │          │
   │          ├──► done | failed | interrupted
   │          └──► cancelling ──► cancelled
   └──► cancelled
```

- **A task has runs.** The first prompt is run 1 and each follow-up adds one. Status, result and wake-up belong to a run. This fixes G6.
- **`queued` gives a reason**, such as `folder-busy` or `limit`.
- **`interrupted`** means that the service stopped. It is not the agent's failure. Habi keeps the prompt and never restarts the run by itself.
- **`done` means the turn ended**, not that the work is correct. Tool text and skills must say so.

### 6.3 Contracts

**`get_context`** (read)

- **In:** optional `guide`, a topic name.
- **Out:** `habiVersion`; `features`, for example `["tasks.followup"]`; `thread` with id, folder, permission mode, plan mode and whether it is a child; `limits` for child count and depth; `guides`, the topics available. With `guide`, also that guide's text.
- **Errors:** an unknown guide returns the valid names.
- **Why one tool:** version check and guide loading happen together, and one definition costs less context than two.

**`list_agents`** (read)

- **Add:** `signIn` (`ok`, `needed`, `unknown`), `limits` with used percent and reset time, `modelsKnown`, and `reviewIsEnforced` (true when the agent has plan mode).
- **Never return** account emails, config paths or environment values.
- Checking sign-in can start a CLI process, so return the last known value and its age.

**`delegate_task`** (change)

- **Add in:** optional `requestId`. Later, `workspaceId`; see section 7.1.
- **Add out:** `runId`, `status` (`queued` or `running`) with a reason, the resolved agent, requested model and effort, and folder.
- **Idempotency:** the same `requestId` from the same thread with the same input returns the first task. Different input is an error. Store it with the task, so it survives a restart. The worktree spec uses the same rule.
- **Review:** when the agent has no plan mode, Habi puts a short "do not change files" instruction before the prompt and shows it in the child thread. This is guidance, not a sandbox.
- **Limit:** a user setting for running children per thread. More tasks wait as `queued`.
- **Permission:** unchanged. A child never gets a wider mode than its parent.
- **Keep:** `wait` stays review-only. An edit child in the parent's folder cannot start until the parent's turn ends, so waiting would only time out.

**`task_status`** (read)

- **Add in:** optional `runId`, `offset`.
- **Add out:** `runId`, timestamps, `waitingOn` (such as "the user must approve a command"), a page of the result and `nextOffset`.
- **Do not return** the approval's options or a way to answer it.
- The wake-up text should name this tool for the rest of a cut result.

**`list_tasks`** (read)

- **In:** optional `status`, `limit`, `cursor`.
- **Out:** id, title, agent, mode, folder, status, latest run and times, newest first. No results, to keep it small.
- **Scope:** only the calling thread's children.

**`send_to_task`** (change)

- **In:** `taskId`, `prompt`, `requestId`, optional `whenBusy` (`steer` by default, or `queue`).
- **Out:** `runId` and `delivery` (`started`, `steered` or `queued`).
- **Behaviour:** an idle child starts a new run with its context intact. A busy child is steered; if its agent cannot steer, the message is queued and the result says so.
- **Mode is fixed.** A review child cannot become an edit child. Start a new task for that.
- **Errors:** a deleted child, or a child waiting for an approval. The message must not act as an answer to the approval.
- **No `interrupt` option at first.** Cancel, then send, covers it.

**`cancel_task`** (change)

- **Out:** `cancelled`, or `cancelling` when the agent has not confirmed. Calling it again is safe. A finished run keeps its result.
- State that files already changed stay changed.

**All tools:** set MCP annotations, return structured output beside the text, and use error codes such as `unknown_task`, `agent_unavailable` or `request_conflict`, each with a next step. Clients must not trust annotations for security ([MCP tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)), so Habi still checks every call in the service.

### 6.4 Permission boundaries

| Action                                                | Agent may do it                                   | User decides         |
| ----------------------------------------------------- | ------------------------------------------------- | -------------------- |
| Read its own context, agents and tasks                | Yes                                               |                      |
| Start or continue a child within its own mode         | Yes, subject to harness approval of the tool call | Limit for children   |
| Answer an approval or a question for a child          | **No**                                            | Always               |
| Raise a permission mode                               | **No**                                            | Always               |
| Read or message unrelated threads                     | No, in the foundation                             | See section 9        |
| Remove a workspace; delete a thread                   | **No**                                            | Always               |
| Commit, push, open or merge a PR                      | Through its shell, under harness rules            | By mode and approval |
| Install a skill, agent or MCP server; change settings | **No**                                            | Always               |

Habi's limits are not a sandbox. An agent with a shell can run `git push` or start another CLI if its harness allows that. Paseo's documentation says the same about its own tool policy.

## 7. Later tool groups

### 7.1 Workspaces

**Owner:** the maintained [Workspace guide](../workspaces.md) and [Worktrees and branches](../../web/content/docs/worktrees.mdx). The completed v0.4 iteration spec is preserved in Git history. This report adds no competing contract.

The v0.4 implementation **defers** worktree creation through delegation. So the tools below are a follow-on after its first slice works, not an addition to it:

| Tool                        | Label     | Notes                                                                                                                                     |
| --------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `delegate_task.workspaceId` | New field | The draft already allows for it. Same membership checks as `worktree`                                                                     |
| `list_workspaces`           | New       | Read: id, folder, branch, dirty state, active turns                                                                                       |
| `create_workspace`          | New       | Calls the same service operation as the UI. Needs `requestId`, explicit base ref and branch. Returns an operation that can be `preparing` |

There is no removal tool. Cleanup can destroy work, so it stays a reviewed user action. Until this exists, an agent can only pass the path of a worktree that already exists. The draft also updates the tool help to point to the user's own creation flow.

Parallel edit tasks are Habi's clearest gain from worktrees, so `create_workspace` is the first candidate after the foundation.

### 7.2 Git and GitHub

**Do not add diff, commit, push or PR-create tools for agents.** Git and `gh` already do this through the harness, with its approval rules and the user's own sign-in.

| Need                                               | Where it belongs                                            |
| -------------------------------------------------- | ----------------------------------------------------------- |
| Review, stage, commit, push, draft PR by a person  | The worktree draft (R19, and gated R20)                     |
| The same by an agent                               | Harness shell                                               |
| Wake a thread when checks fail or a review arrives | Habi: later `watch_pull_request` and `unwatch_pull_request` |
| Issues                                             | Harness: `gh` or an MCP server                              |

A watch belongs in Habi because it must outlive the turn. It also needs limits: stop on merge or close, stop after repeated failures, count wake-ups, and treat PR comments as untrusted text. The worktree draft lists background PR babysitting as a non-goal, so this needs its own decision.

### 7.3 Files and artifacts

Children in the same checkout already share files, and separate worktrees share commits. Two gaps remain:

- **Long results.** Paged `task_status` covers them.
- **Showing a file to the user.** A later `share_file` could add a local file or image card to the thread. Input: `path`, `title`. It must stay inside the workspace, copy a bounded snapshot and publish nothing.

Public links are out of scope.

### 7.4 Terminals and background jobs

Agents have shells, and OpenCode's `shell` also runs background commands. **Do not build a terminal multiplexer.** Habi runs inside one.

One real need may remain: a dev server that several threads can find and stop. If users report it, copy Paseo's narrow form, which is named scripts declared by the project with start, stop and status. How each agent's background shell behaves after its turn ends in Habi was not tested. Test that first.

### 7.5 Browser, screenshots and testing

Habi is a terminal app and should not embed a browser. Agents can already use a browser through an MCP server or their own tools, and Habi can show the images they return.

The better investment is **one MCP server list that Habi passes to every agent**. T3 and Orca both do this. It covers browsers, issue trackers and documentation with one feature. Requirements: user-managed only, secrets by reference, per-project on or off, and a clear note for agents that cannot take it, such as Pi.

Computer use stays with harnesses that have it.

### 7.6 Accounts, setup and notifications

- **Accounts.** The foundation exposes availability only. Sign-in, switching and keys stay in the UI. Never switch account automatically when a limit is reached.
- **Setup.** The worktree draft forbids automatic scripts and copying secrets. Keep that. A reviewed, per-project setup command can be proposed separately.
- **Notifications.** Add "task finished" and "task waiting for you" as separate choices, because many children would otherwise be noisy.

## 8. What stays in the harness

| Capability                      | Why Habi does not build it                                            |
| ------------------------------- | --------------------------------------------------------------------- |
| Read, edit, patch, search files | Every supported agent has it, with permission rules                   |
| Shell and test runs             | Same. A second path would bypass harness approvals                    |
| Web search and fetch            | Same                                                                  |
| To-do lists and plans           | Habi already displays the agent's plan                                |
| Questions to the user           | Habi already displays them as forms                                   |
| Skills loading                  | Each agent discovers skills itself                                    |
| Compaction and model context    | Only the agent knows its context                                      |
| Provider subagents              | Allowed, but Habi prefers `delegate_task` because the user can see it |

## 9. Phased backlog (proposed only)

| Phase                       | Content                                                                                              | Depends on                                                          | Exit test                                                                |
| --------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| **A. Correct**              | G1, G2, G3, G7, G8, G12, G13                                                                         | –                                                                   | Each finding becomes a failing test, then passes                         |
| **B. Continue and recover** | `get_context`, `list_tasks`, `send_to_task`, `requestId`, runs, child limit, `list_agents` additions | A. Database and protocol numbers coordinated with the worktree work | An agent that forgot every id recovers its tasks after a service restart |
| **Skill 1**                 | Core `habi` skill                                                                                    | B                                                                   | See the companion document                                               |
| **C. Isolate**              | `workspaceId`, `list_workspaces`, `create_workspace`                                                 | Worktree draft's first slice                                        | Two edit children finish in parallel without touching each other's files |
| **D. Extend**               | Shared MCP server list, `watch_pull_request`, `share_file`: choose by demand                         | B; own decisions                                                    | Per feature                                                              |

**A stands alone.** It is useful even if nothing else here is accepted.

A and B change `engine.ts`, `types.ts` and `db.ts`, and so does the worktree draft. Do A first or merge it into that work. Do not run both migrations separately.

### Optional large directions

Each is a product decision, not a backlog item:

- **Messages between unrelated threads.** Useful, but it opens private conversations to other agents.
- **Schedules and heartbeats.** They need a service that stays alive. Habi's service stops when idle.
- **Workflows** with checkpoints and human gates.
- **Control by outside agents** through an authenticated server or a `habi thread` CLI.
- **Remote machines and mobile.**
- **Plugins.**
- **Agent profiles** with "when to use" notes, as Paseo has. This is the smallest item here and could improve agent choice.

## 10. UX implications

- **Say why a task waits.** Show "waiting for the folder", "waiting for you" and "limit reached" with the same words in the task strip, the child thread and the tool result.
- **Show runs in the task card:** "run 2 · asked by Claude Code". A user should see when an agent corrected a child.
- **Mark who wrote a prompt.** A follow-up from the parent agent must not look like the user typed it.
- **Expect tool prompts.** Habi's OpenCode rules ask before every MCP tool outside Full access ([opencode/acp.ts](../../src/agents/providers/opencode/acp.ts)), so even `list_tasks` would ask. Decide whether Habi's own read tools should be allowed there. How the other agents treat them was not tested.
- **Group wake-ups.** Five children that finish together should be one update to the parent where possible.
- **"Stop all" must include queued tasks**, and say which files may have changed.
- **Keep 80×24 usable.** New state fits in the strip, `/tasks` and the card. No new pane is needed for the foundation.

## 11. Example workflows

**1. Second opinion, then a follow-up** (phase B)

1. The user asks Claude Code: "Have Codex review the auth change."
2. Claude calls `list_agents` and sees that Codex is signed in, below its limit, and that review is not enforced there.
3. It calls `delegate_task` with `mode: "review"`, a complete prompt and a `requestId`, then ends its turn.
4. Codex finishes and Claude is woken with the findings.
5. One finding is unclear, so Claude calls `send_to_task`: "Show the failing input for finding 2." Codex answers with its context intact.
6. Claude reports to the user. It checks the findings itself first.

Today, step 5 needs a new agent that reads everything again.

**2. Recovery after a restart** (phases A and B)

1. A parent has one running child and one edit child queued for the folder.
2. The service restarts. Both show `interrupted`, and both prompts are kept.
3. The user returns and types "continue". The parent calls `list_tasks`, reads both states and checks the working tree.
4. It calls `send_to_task` only for work that is still needed. Nothing restarted by itself.

**3. Two features in parallel** (phase C)

1. The user asks for two independent changes and agrees to separate worktrees.
2. The parent calls `create_workspace` twice with explicit branches and `origin/main` as the base.
3. It delegates one edit task to each workspace. They do not wait for each other.
4. One child needs approval for a command. The user sees it in the strip and answers it. The parent sees only `waiting-approval`.
5. Both finish. The parent summarizes the two diffs. The user decides about commits, PRs and cleanup.

## 12. Decisions for you

| #   | Question                                                       | Recommendation                                                     |
| --- | -------------------------------------------------------------- | ------------------------------------------------------------------ |
| 1   | Accept the seven-tool foundation?                              | Yes, phase A first                                                 |
| 2   | May a parent agent message its own children?                   | Yes, clearly marked. Not unrelated threads                         |
| 3   | May an agent ever approve for a child?                         | No                                                                 |
| 4   | Default number of running children per thread?                 | Start at 4, as a setting. This is a judgment, not a measured value |
| 5   | May agents create worktrees after the worktree feature ships?  | Yes. Never remove them                                             |
| 6   | Give agents commit, push or PR tools?                          | No. Use the harness; reconsider only the PR watch                  |
| 7   | Which comes first in phase D?                                  | The shared MCP server list, because it covers the most needs       |
| 8   | Allow Habi's own read-only tools without a prompt in OpenCode? | Yes, for the read tools only                                       |

## 13. Sources and limits

**T3 Code** (`5af8b66`): [subagents](https://github.com/pingdotgg/t3code/blob/5af8b66ed9dac8aebff33296b86fed2af09971b7/docs/user/subagents.md) · [outside agents](https://github.com/pingdotgg/t3code/blob/5af8b66ed9dac8aebff33296b86fed2af09971b7/docs/user/outside-agents.md) · [permission modes](https://github.com/pingdotgg/t3code/blob/5af8b66ed9dac8aebff33296b86fed2af09971b7/docs/user/permission-modes.md) · [source control](https://github.com/pingdotgg/t3code/blob/5af8b66ed9dac8aebff33296b86fed2af09971b7/docs/user/source-control.md) · [MCP servers and skills](https://github.com/pingdotgg/t3code/blob/5af8b66ed9dac8aebff33296b86fed2af09971b7/docs/user/tools.md) · [workflows](https://github.com/pingdotgg/t3code/blob/5af8b66ed9dac8aebff33296b86fed2af09971b7/docs/user/workflows.md) · [handoffs](https://github.com/pingdotgg/t3code/blob/5af8b66ed9dac8aebff33296b86fed2af09971b7/docs/user/portable-handoffs.md) · [`t3.json`](https://github.com/pingdotgg/t3code/blob/5af8b66ed9dac8aebff33296b86fed2af09971b7/docs/user/t3-json.md) · source: [tool definitions](https://github.com/pingdotgg/t3code/tree/5af8b66ed9dac8aebff33296b86fed2af09971b7/apps/server/src/mcp/toolkits), [task contract](https://github.com/pingdotgg/t3code/blob/5af8b66ed9dac8aebff33296b86fed2af09971b7/packages/contracts/src/orchestratorMcp.ts)

**OpenCode** (v2.6.7): [tools](https://github.com/anomalyco/opencode/blob/e78283a2217c8c7501c5b45a4687ab1781f8e8c2/services/site/src/docs/content/tools.mdx) · [permissions](https://github.com/anomalyco/opencode/blob/e78283a2217c8c7501c5b45a4687ab1781f8e8c2/services/site/src/docs/content/permissions.mdx) · [snapshots](https://github.com/anomalyco/opencode/blob/e78283a2217c8c7501c5b45a4687ab1781f8e8c2/services/site/src/docs/content/snapshots.mdx) · [config](https://github.com/anomalyco/opencode/blob/e78283a2217c8c7501c5b45a4687ab1781f8e8c2/services/site/src/docs/content/config.mdx) · source: [built-in tools](https://github.com/anomalyco/opencode/tree/e78283a2217c8c7501c5b45a4687ab1781f8e8c2/packages/core/src/tool/plugin), [CLI commands](https://github.com/anomalyco/opencode/blob/e78283a2217c8c7501c5b45a4687ab1781f8e8c2/packages/cli/src/commands/commands.ts)

**Orca** (`0079f43`): [orchestration](https://github.com/stablyai/orca/blob/0079f438a7097e0769812c5f1bfb21c8807970e3/docs/site/content/docs/cli/orchestration.mdx) (marked experimental there) · [CLI reference](https://github.com/stablyai/orca/blob/0079f438a7097e0769812c5f1bfb21c8807970e3/docs/site/content/docs/cli/reference.mdx) · [worktrees](https://github.com/stablyai/orca/blob/0079f438a7097e0769812c5f1bfb21c8807970e3/docs/site/content/docs/model/worktrees.mdx) · [session restore](https://github.com/stablyai/orca/blob/0079f438a7097e0769812c5f1bfb21c8807970e3/docs/site/content/docs/model/session-restore.mdx) · [commit and push](https://github.com/stablyai/orca/blob/0079f438a7097e0769812c5f1bfb21c8807970e3/docs/site/content/docs/review/commit-push.mdx) · [hosted reviews](https://github.com/stablyai/orca/blob/0079f438a7097e0769812c5f1bfb21c8807970e3/docs/site/content/docs/review/github.mdx) · [automations](https://github.com/stablyai/orca/blob/0079f438a7097e0769812c5f1bfb21c8807970e3/docs/site/content/docs/cli/automations.mdx) · [computer use](https://github.com/stablyai/orca/blob/0079f438a7097e0769812c5f1bfb21c8807970e3/docs/site/content/docs/cli/computer-use.mdx) · [MCP servers](https://github.com/stablyai/orca/blob/0079f438a7097e0769812c5f1bfb21c8807970e3/docs/site/content/docs/agents/mcp-servers.mdx)

**Paseo** (v0.22.4): [MCP tool reference](https://github.com/getpaseo/paseo/blob/c0accf5796c054f3c5a7efb20db2e85ea9af049e/public-docs/reference/mcp.md) · [MCP server](https://github.com/getpaseo/paseo/blob/c0accf5796c054f3c5a7efb20db2e85ea9af049e/public-docs/mcp.md) · [orchestration](https://github.com/getpaseo/paseo/blob/c0accf5796c054f3c5a7efb20db2e85ea9af049e/public-docs/orchestration.md) · [worktrees](https://github.com/getpaseo/paseo/blob/c0accf5796c054f3c5a7efb20db2e85ea9af049e/public-docs/worktrees.md) · [agent profiles](https://github.com/getpaseo/paseo/blob/c0accf5796c054f3c5a7efb20db2e85ea9af049e/public-docs/agent-profiles.md) · [browser](https://github.com/getpaseo/paseo/blob/c0accf5796c054f3c5a7efb20db2e85ea9af049e/public-docs/browser.md) · [agent lifecycle](https://github.com/getpaseo/paseo/blob/c0accf5796c054f3c5a7efb20db2e85ea9af049e/docs/agent-lifecycle.md) · [permissions](https://github.com/getpaseo/paseo/blob/c0accf5796c054f3c5a7efb20db2e85ea9af049e/docs/permissions.md) · source: [tool registration](https://github.com/getpaseo/paseo/blob/c0accf5796c054f3c5a7efb20db2e85ea9af049e/packages/server/src/server/agent/tools/paseo-tools.ts)

**MCP:** revision [2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/changelog) removes protocol sessions and moves Tasks out of the core into an extension. Habi should therefore keep plain tools with its own task ids and not depend on MCP Tasks.

**Habi:** source at `f0c69f6`, its [documentation](../../web/content/docs), [historical phase 3 plan](https://github.com/joshuagemvicente/habi/blob/v0.3.0/docs/research/phase3-p0-p1.md), the draft worktree spec and the New Thread prototype notes.

**Limits**

- No real agent, model, account or remote service was used. Real agents may react differently to a cancel, a steer or a long wait.
- The probe called Habi's local HTTP MCP path. The MCP-over-ACP path used by Claude Code shares the same tool code but was not probed separately.
- Existing Habi tests for the engine, MCP server, database and workspace passed (51 of 51) in a scratch copy. The full suite was not run.
- "–" in the matrix means not found in the pages read. It was not searched exhaustively.
- The worktree spec was a draft in progress when it was read. Check section 7.1 against its final text.
