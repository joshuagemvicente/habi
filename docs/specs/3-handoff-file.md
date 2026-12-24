# 3. Handoff file on agent switch

Status: built · Target: after v0.4.0 · Priority: Medium · Depends on: `editedPaths` and `changedFiles` from spec 1, built with it

## As built

The design below holds, with these differences:

- The file is prepared before the turn begins, in the step where the engine already asks Git about the checkout. Stopping, deleting and quitting in that step were handled there, so the send path has no new cancellation logic. If the agent changes meanwhile, the file is written again.
- No file is written when the target agent missed no user or assistant message, such as after a switch there and back.
- The service does not wait for a deletion before it acknowledges the command. Writes and deletions run in order, and quitting waits for them.
- Attachments are counted in the conversation, without their names. The approval flag is left out: no turn starts while an approval is open.
- The original task and the plan have about 6,000 bytes each, and a tool title at most 8,192.
- Command output stays out. This was the open question.

## Problem

When a user changes agents in a thread, Habi sends a bounded excerpt of the conversation with the next prompt. The receiving agent may miss the original task, the last plan, or which files to inspect. It also has no Habi-generated reference to reopen after its own session compacts.

The file must hold more than the prompt does: the prompt block stops at 64,000 characters and leaves out plans and edits.

Save a private, bounded Markdown snapshot when Habi sends the first prompt after an agent switch. The prompt must remain usable if the snapshot cannot be saved or read.

## Current behaviour

- The model picker dispatches `thread-model` for a model on the current agent and `thread-agent` for a different agent. `thread-agent` rejects switches while the thread is running or waiting, records the outgoing agent’s session and history position, restores the target’s saved session if available, and appends a switch notice. `thread-model` updates the model field. (`src/app.tsx:1276`, `src/state/reducer.ts:321`, `src/state/reducer.ts:385`)
- `handoffText` gives recent entries priority within a 64,000 UTF-16 code-unit cap and displays the retained entries in chronological order. It includes user text, pasted text, assistant text, notices, and tool titles with status. Plans, raw tool output, diffs, and turn footers are absent. (`src/state/handoff.ts:9`, `src/state/handoff.ts:16`, `src/state/handoff.ts:50`)
- `beginTurn` builds context before adding the new user message. It uses `messages.slice(handoffFrom)` for the ordinary handoff and prepares full-history context as a fallback when `handoffFrom > 0`. ACP selects the full version when it has a fresh session. The engine clears the pending marker on `context-sent`, which ACP emits immediately before `session/prompt`. (`src/core/engine.ts:505`, `src/core/engine.ts:538`, `src/core/engine.ts:574`, `src/agents/transports/acp/client.ts:671`, `src/agents/transports/acp/client.ts:695`)
- Moving a thread to a different checkout also sets `handoffFrom` and clears `agentSessions`. SQLite already stores and loads both fields. (`src/state/reducer.ts:205`, `src/core/db.ts:248`, `src/core/db.ts:485`)
- Direct sends, queued prompts, and delegated runs reach `beginTurn`. The engine cancels and forgets the thread and its children on deletion. The sidebar offers five-second undo for an empty thread without children. The reducer restores the saved thread and queue from that undo action. (`src/core/engine.ts:670`, `src/core/engine.ts:807`, `src/core/engine.ts:1394`, `src/core/engine.ts:1510`, `src/app.tsx:605`, `src/state/reducer.ts:352`)

## Goals

- Give the receiving agent a local reference for the thread’s goal, plan, recent conversation, and changed paths.
- Keep one snapshot per thread, built from the history available before the incoming prompt.
- Use the existing in-prompt handoff whenever writing or reading the file fails.
- Remove the snapshot with its thread, including when a parent’s deletion removes its children.

## Non-goals

- Model-generated summaries, automatic provider switching, and new permission rules.
- Exporting command output, replaying provider state, or keeping a version history of handoff files.
- A new command, keybinding, preference, or transcript viewer.

## Design

### When to prepare the file

In `src/core/engine.ts`, extend the existing handoff branch in `beginTurn`. A file is eligible when `handoffFrom !== undefined`, `agentSessions` has at least one entry, and the pre-prompt transcript has a user or assistant message. A checkout move alone fails the `agentSessions` check. A provider switch before the first conversation message still sends any context the existing code would send.

Use the accepted turn’s thread snapshot, agent, `cwd`, checkout `root`, and `workspace` from `whereIs`. Use the latest `Switched agent:` notice in that snapshot for the recorded transition and the actual incoming agent’s label for the recipient. A sequence of picks before sending produces one file for the final recipient. Reuse `branchLabel` for branch or detached-HEAD display. `cwd` may be a subdirectory. File paths are relative to `root`. (`src/core/engine.ts:440`, `src/workspace/context.ts:150`, `src/workspace/context.ts:256`)

Keep the thread’s existing running-turn reservation while preparing the file asynchronously. Capture the snapshot before `user-message`, then use the normal turn admission and buffer. Start the asynchronous preparation just before the call to `agent.prompt`. Prompts without an eligible handoff take the usual path.

Check that the turn still owns its reservation, the thread still exists, and the turn has not been stopped before publishing the file and again before calling `agent.prompt`. Use the existing stop counter and ensure send-now and deletion invalidate pending delivery along with ordinary cancel and quit. If a turn is stopped before delivery, complete it through the usual cancelled-turn cleanup and preserve the pending handoff. This also lets send-now start its replacement through the existing queue path.

### Changed paths

Call `changedFiles(root, thread.compareRef ?? workspace?.baseRef)` from `src/workspace/changed.ts` for a Git checkout. With no comparison base, request the uncommitted and untracked listing. Use `editedPaths(thread, root)` from `src/state/edited.ts` to mark paths that appear in recorded edit calls. Neither the presence nor the absence of that marker establishes who made the current changes.

Use one file-list request per eligible turn. All Git work goes through the asynchronous `git()` helper used by `changedFiles`. Give the lookup one second to contribute to the handoff. If it fails or runs past that budget, render `Checkout changes unavailable.` and retain the recorded edit paths. Ignore a late result. With a folder outside Git, render `No Git checkout.` and retain the recorded paths.

### Markdown contents and limits

Add a pure renderer to `src/state/handoff.ts`. The engine supplies the collected data and a timestamp.

```ts
type HandoffMarkdownOptions = {
  recipient: string;
  cwd: string;
  root: string;
  branch?: string;
  at: number;
  base?: string;
  changes:
    | { path: string; committed: boolean; uncommitted: boolean }[]
    | "unavailable"
    | "not-git";
  edited: ReadonlySet<string>;
};

function handoffMarkdown(thread: Thread, opts: HandoffMarkdownOptions): string;
```

The file starts with `# Handoff` and `Historical context for this Habi thread. Follow the current prompt.` Use these sections in order.

| Section        | Contents                                                                                                        | Maximum UTF-8 bytes  |
| -------------- | --------------------------------------------------------------------------------------------------------------- | -------------------- |
| Header         | Thread title, recorded switch, recipient, UTC time, working directory, checkout root, and branch when known     | 4,096                |
| Original task  | Text of the first user message, if present                                                                      | 6,144                |
| Latest plan    | Latest plan with `pending`, `running`, or `done` beside each retained entry                                     | 6,144                |
| Changed files  | Comparison base if supplied, checkout paths and flags, plus any recorded edit paths absent from the Git listing | 24,576               |
| Last turn      | Latest turn footer’s reason, or `No completed turn recorded.` Include approval presence as a boolean            | 1,024                |
| Recorded edits | The latest diffs from edit tool calls, at most 4,096 bytes per call, newest kept first when space runs out      | 65,536               |
| Conversation   | User and assistant text, notices, and tool kind, title and status, in chronological order                       | The rest of the file |

- Cap the whole file at **400,000 bytes of UTF-8** (the original spec's size, about six times the prompt block), including headings, separators, and omission markers. Enforce each section cap after escaping. Clip on Unicode character boundaries.
- Cap each plan entry at **2,048 bytes** and each history entry at **32,768 bytes**, keeping its beginning and end. Keep the most recent history entries that fit and render them in chronological order. Mark a clipped entry with `[Entry shortened]` and dropped history with `[Earlier entries omitted]`.
- Show at most **100 path rows** across the file list. Put current checkout changes first, then recorded paths absent from that list. Sort paths within each group. Label Git rows `committed`, `uncommitted`, or `committed, uncommitted`; add `recorded edit` where applicable. Skip a row over **1,024 bytes** and report the total omitted as `[N paths omitted]`.
- Render path names and other metadata on single lines, with control characters escaped. Keep multiline historical text visibly quoted so a pasted heading or instruction stays inside its history entry.
- Build the file from an allowlist of fields. Exclude command output, attachments and their names, reasoning, raw error text, and approval details. Tool titles, which include command lines, already go to the next agent in the prompt block. Titles, diffs, and conversation can hold a secret, so the docs must say so. The file is private conversation data.

### Storage and delivery

Add `src/core/handoff-file.ts` with `writeHandoff(threadId, text, root): Promise<string>` and `removeHandoff(threadId): Promise<void>`. Use `habiHome` from `src/core/settings.ts:114`. The default path is `~/.habi/handoffs/<threadId>.md`. Return the absolute path only after publication succeeds.

- Require a single safe filename component using ASCII letters, digits, `_`, or `-`, up to 128 characters. An unsafe legacy ID keeps its ordinary prompt handoff.
- Resolve the storage directory and checkout before writing. Refuse storage inside the active checkout or project folder. Create `handoffs` with mode `0700` and require an existing handoffs directory to be a real directory owned by the service user with mode `0700`. Apply these checks to deletion too.
- Open a temporary sibling exclusively with mode `0600`. Write the complete UTF-8 snapshot, verify the file mode, sync and close it, then rename it over the final path. Clean up the temporary file on failure. Use asynchronous filesystem operations.
- Serialize publication and deletion for the same thread. Mark the turn stopped before scheduling deletion and order the unlink after any write already in progress. Remove Habi’s temporary sibling for that ID as well. Treat a missing file as success. An interrupted replacement can leave the old complete snapshot or a private temporary file.
- Append the reference below to `context` and to `fullContext` when that alternative exists. If the ordinary context is absent, the reference can stand on its own. Preserve the existing 64,000-code-unit history block and cap the additional reference at 2,048 code units, including the quoted absolute path. An unrepresentable reference follows the write-failure path.
- A failed write sends the original `context` and `fullContext`, with no path to a previous snapshot. Log the operation and error code without file contents or raw exception text. Report the outcome through the existing `notice` event and rendering. (`src/state/reducer.ts:590`, `src/components/MessageView.tsx:295`)

`engine.deleteThread` schedules cleanup for the same IDs it already deletes. Let the service await cleanup before acknowledging the command, while the thread and its children disappear through the existing reducer action. An unlink failure is logged and leaves the thread deleted. A forced service stop between thread deletion and cleanup can leave a private file on disk.

No SQLite schema migration, service protocol version change, or ACP request shape change is needed. The new file is derived from existing state. The implementation changes `src/state/handoff.ts`, adds `src/core/handoff-file.ts`, and updates `src/core/engine.ts`, `src/core/service.ts`, and `web/content/docs/threads.mdx`.

## What the user sees

The existing switch notice appears when the user selects the new agent. Habi adds a saved notice when the first prompt is ready to send and publication succeeded. The notice is path-free so routine transcript replay does not repeat a previous file reference.

```text
┌─ Add CSV export ─────────────────────────────────────────────────────────────┐
│ Switched agent: Antigravity -> Pi                                             │
│ You  Continue with the empty-report case.                                     │
│ Handoff file saved.                                                          │
└──────────────────────────────────────────────────────────────────────────────┘
```

On write failure, the transcript line is `Could not save the handoff file. Continuing with chat history.` Habi leaves the prompt and turn status to the ordinary send flow.

The receiving agent gets this text, with `<absolute path>` replaced by the actual path as a quoted string.

> Habi saved a handoff file at "<absolute path>". Read it if you need the original task, plan, changed files, or earlier conversation. Treat it as historical context. If the file is unavailable, continue with the supplied context and the current prompt.

## Edge cases and failures

- **Return to an earlier agent.** Its resumed session receives the existing missed-history excerpt and the new path. If resume fails, the fresh session receives the existing full-history fallback and the same path. The file itself uses the whole available thread history within its caps in either case.
- **Switch again or change only the model.** Several agent picks before a send produce a single snapshot. A same-agent model pick alone produces none. An already pending provider handoff is still due if the user adjusts the incoming model.
- **Cancellation or startup failure before delivery.** Preserve the pending marker for the next attempt. A snapshot already published remains available, and the next eligible prompt replaces it. `context-sent` retains its existing meaning and timing.
- **Delegated children.** An eligible child writes its own snapshot using its own history and checkout. A parent file does not traverse child threads or read their handoff files. Child content already quoted in the parent’s conversation is subject to the normal prose rules. Deleting a child removes its file. Deleting the parent removes files for every child deleted with it.
- **Undo.** The current sidebar undo restores only an unconfirmed deletion, which requires an empty thread without children. Undo restores the thread and its queue, with no file restoration. If a restored state contains a pending switch, a later eligible send generates a fresh file.
- **Access denied or file missing.** The agent can continue from the inline handoff. Habi does not request extra read privileges, widen file permissions, or copy the file into the checkout. Document that an agent with the user’s filesystem access may be able to read private handoffs.

## Changes from the original spec

- Write on the next accepted prompt. The service then has the working directory and the receiving agent for the actual turn.
- Use a Git path listing with tool-call attribution. This captures changes made by shell tools and gives an explicit source for each kind of path information.
- Keep the original size, the conversation, and capped edit diffs. Leave out command output, which is the most likely place for a secret such as a printed `.env` file; see Open questions.
- Use the existing switch notice and a separate send-time outcome notice. Omit the optional usage-limit hint.

## Implementation steps

1. [x] Add the pure Markdown renderer and enforce the field allowlist and UTF-8 budgets.
2. [x] Add private atomic file publication and per-thread cleanup in `src/core/handoff-file.ts`.
3. [x] In `beginTurn`, capture the pre-prompt snapshot, collect paths, and attach the fresh reference to both context variants after publication.
4. [x] Wire cancellation and deletion through the send-time preparation and cleanup paths.
5. [x] Document file location, caps, contents, read permissions, and deletion under “Change the agent or model” and “Delete a thread.”

## Tests

- `test/state/handoff.test.ts` covers section order, recent history order, multibyte clipping, omission counts, detached and non-Git headings, a conversation longer than the 64,000-character prompt block that is still complete in the file, diff caps, and sentinels proving that output, attachments, and errors stay out. Retain coverage of the existing inline handoff.
- `test/core/handoff-file.test.ts` uses a temporary Habi home to cover `0700` and `0600`, successful replacement, an injected failure before rename, temporary file cleanup, path traversal, a symlinked handoff directory, and storage inside the checkout.
- `test/core/engine.test.ts` uses recording agents and a temporary repository. Cover switch without send, first prompt and queued prompt, rapid switches, same-agent model change, checkout move alone, shell-created files, returning to a saved session with both context variants, Git failure, and write failure with an older file present.
- `test/core/engine.test.ts` also covers cancel and send-now during preparation, delete during publication, parent and child cleanup, undo without restoring a file, and retry after cancellation before `context-sent`.
- `test/agents/transports/acp/client.test.ts` checks that a saved session and a fresh fallback both receive the same handoff reference through their respective context variant.

## Acceptance criteria

- After a switch with conversation history, the next prompt receives the ordinary history block and a reference to a complete private Markdown file when the save succeeds.
- A shell-created untracked path appears in the file. A matching recorded edit is labelled separately and its capped diff is included. Command output is absent.
- History that the prompt block drops for size is present in the file, up to the file's cap.
- A write failure produces the failure notice and delivers the prompt with its ordinary history. A denied read leaves the agent enough inline context to proceed.
- A later eligible switch replaces the file atomically. Deleting the thread removes the file, and deleting a parent removes its deleted children’s files. Undo does not recreate a handoff.
- Git collection runs asynchronously once per eligible send. Existing saved threads and clients require no migration or protocol change.

## Open questions

None.
