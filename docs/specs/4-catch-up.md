# 4. Catch up and conflict status

Status: built · Target: after v0.4.0 · Priority: Medium · Depends on: Spec 1 (`editedPaths` and `changedFiles`)

## Problem

Returning to a thread after a break means reading the transcript to recover the goal, the last request, and the outcome of the last turn. The user also needs to know whether the checkout’s committed work conflicts with the comparison base they have locally.

## Current behaviour

- A thread has four statuses: `idle`, `running`, `waiting`, and `error`. Approval requests set `waiting`. A turn ending in cancellation goes back to `idle`, with a `turn-end` message recording the reason. An agent error adds an `error` message and an error footer. `Thread.plan` is a mode flag, and the agent’s plan entries have `pending`, `running`, or `done` status. (`src/state/types.ts:94–179`, `src/state/reducer.ts:557–575`, `src/state/reducer.ts:598–608`, `src/state/reducer.ts:649–677`, `src/agents/types.ts:131–135`)
- `waitingCheckout` is a live flag for a queued prompt waiting for its checkout. A delegated task can be `queued` and carry a `waitingFor` reason. Ordinary prompt queues also survive a restart, when they may simply be waiting for the user to send them. (`src/core/engine.ts:670–712`, `src/state/types.ts:126–160`, `src/core/db.ts:255–259`, `src/core/db.ts:316–327`)
- SQLite loads messages in sequence and restores comparison and PR context. Saved running or waiting threads are turned into cancelled turns when the database loads. A turn footer has a duration but no timestamp. The database writes `updated_at` when saving a thread and does not load it into `Thread`. (`src/core/db.ts:211–254`, `src/core/db.ts:319–332`, `src/core/db.ts:464–481`, `src/state/types.ts:94–117`)
- `toolCalls()` collects transcript tool calls. `activitySummary()` describes activity such as commands and searches. Edit calls are omitted from the named activity groups, and an empty input is unsafe because the helper indexes into the resulting text. (`src/state/transcript.ts:154–156`, `src/state/activity.ts:171–211`)
- Ctrl+G passes `place.root` to the window’s `GitDiffPane` loader, which defaults to `workingDiff()`. The committed view passes `thread.compareRef` and resolves it locally. `placeOf()` distinguishes the checkout root from the agent’s working directory and reports an unavailable workspace. (`src/app.tsx:166–169`, `src/screens/MainScreen.tsx:515–525`, `src/components/GitDiffPane.tsx:51–66`, `src/workspace/gitdiff.ts:190–209`, `src/workspace/context.ts:251–289`)
- `/workspace` calls the service for discovery and explicit fetches. Its comparison picker saves a full ref or a commit ID. A successful Habi fetch records a timestamp per remote in `Repository.fetched`. PR lookup is a separate, explicit `gh` call. The thread saves the PR number, URL, and base. State and checks are held by the workspace screen for that lookup. (`src/screens/WorkspaceScreen.tsx:138–168`, `src/screens/WorkspaceScreen.tsx:235–251`, `src/screens/WorkspaceScreen.tsx:341–365`, `src/screens/WorkspaceScreen.tsx:387–409`, `src/screens/WorkspaceScreen.tsx:514–530`, `src/core/workspaces.ts:949–983`, `src/workspace/pulls.ts:43–79`)

## Goals

- Open a one-thread summary from `/catchup` or the command palette, including while a thread is active.
- Show the first and latest asks, recorded activity, the latest reply and plan, and the most recent timestamp the transcript can support.
- Show checkout changes, ahead and behind counts, and the outcome of a committed merge check against a named local base.
- Keep the summary available when Git or the comparison is unavailable.

## Non-goals

- Model calls, automatic opening, sidebar indicators, background polling, or a cross-thread digest.
- Fetching, switching, rebasing, merging, resolving conflicts, or querying GitHub from Catch up.
- Predicting GitHub mergeability or assigning checkout changes to individual threads.

## Design

### Thread summary

Add `src/state/catchup.ts` with `catchUp(thread: Thread, root: string | undefined, queuedPrompts: number): CatchUpSummary`. The function is pure. `CatchUpSummary` contains `stage: string`, `goal?: string`, `lastAsk?: string`, `activity?: string`, `lastReply?: string`, `plan?: PlanEntry[]`, `lastMessageAt?: number`, and `recordedEdits: Set<string>`.

Use the first and latest `user` messages in transcript order. Include settled steers, marking the latest ask `(unread steer)` if its `steer` is `"unread"`. For an attachment-only prompt show `Attachment-only prompt`. Pending steers, draft text, and queued prompts stay out of the goal and last ask.

Use the last nonblank `agent` message and the last `plan` message with entries. Preserve the order and statuses of its entries. Use the maximum finite `at` from saved or live `user`, `agent`, and `thought` messages. Format `Last timed message` with the existing `clock()` duration formatter, sampled on open or refresh. The timestamp is for the message, so the screen makes no claim about when the thread went idle.

Build `Did` from `toolCalls(thread.messages)` and `activitySummary()` over completed non-edit calls. Guard the empty list and omit the row when there is no activity to report. Use `editedPaths(thread, root)` for the thread’s recorded edit paths when the checkout root is known. On Git file rows, mark matching paths `recorded edit`; this means an edit call named the path, which can still contain changes from other threads. If Git cannot supply a file list, show those paths under `Recorded edit paths`.

Apply stage rules in order:

| Condition                                                                                                 | Stage text                                                               |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `status === "waiting"` and there is an approval                                                           | `Waiting for approval · <title>`                                         |
| `status === "waiting"` without an approval record                                                         | `Waiting for approval`                                                   |
| `status === "running"`                                                                                    | `Working`                                                                |
| `waitingCheckout` with a queued prompt, or a queued task with `waitingFor === "folder-busy"`              | `Queued · waiting for checkout`                                          |
| `task.status === "queued"` for any other reason                                                           | `Queued` with the reason from `queueText` when available                 |
| `status === "error"`, or the latest applicable footer has reason `"error"`                                | `Error · <message>` from that turn, or `Error` if no message is recorded |
| Latest applicable footer has reason `"cancelled"`                                                         | `Cancelled`                                                              |
| Latest applicable footer has reason `"end"` and its turn’s latest plan has entries that are all `pending` | `Plan proposed`                                                          |
| Latest applicable footer has reason `"end"`                                                               | `Finished last turn`                                                     |
| No applicable footer and no recorded user prompt                                                          | `Idle · no prompt sent`                                                  |
| No applicable footer and a recorded user prompt                                                           | `Idle · no turn outcome recorded`                                        |

Find the latest footer by scanning backward. A newer non-steer user message makes that footer inapplicable. For plan and error evidence, look within the turn bounded by the preceding footer and the applicable footer, starting no earlier than the last non-steer user prompt in that span. For an error status without an applicable footer, use error evidence after the last footer and last non-steer user prompt. Show `Plan mode` and an ordinary queued prompt count as separate context when present.

### Git snapshot

Run Git in the **window**, like Ctrl+G. `/workspace` remains the entry point for choosing a base, fetching, or changing a checkout through the service. Catch up needs no service request, operation record, database migration, or protocol change.

Add `src/workspace/conflicts.ts`. Expose a single loader:

```ts
type ConflictStatus =
  | { kind: "clean" }
  | { kind: "conflicts"; paths: string[] }
  | { kind: "unavailable"; reason: string };

type CatchUpGit = {
  root?: string;
  checkout?: Pick<Checkout, "branch" | "head">;
  files?: Awaited<ReturnType<typeof changedFiles>>;
  filesError?: string;
  comparison?: {
    ref: string;
    commit: string;
    remote?: string;
    fetchedAt?: number;
  };
  counts?: { ahead: number; behind: number };
  countsError?: string;
  baseCommits?: { oid: string; subject: string }[];
  baseCommitsError?: string;
  conflict: ConflictStatus;
};

function loadCatchUpGit(
  place: Place,
  compareRef?: string,
  repository?: Repository,
): Promise<CatchUpGit>;
```

1. On open or `r`, resolve the routed thread with `placeOf()`. Respect a missing or removed checkout. For an available path, use `locateAsync()` to get the live root, branch, and HEAD. For a legacy thread without a workspace ID, this finds the checkout root even when the saved path is a subdirectory. For a known Git workspace, require the discovered root and repository identity to match the saved workspace. A mismatch directs the user to `/workspace`.
2. Use `thread.compareRef`, then the workspace’s `baseRef`. When falling back to a workspace created from `HEAD`, use its recorded `baseCommit`. Resolve the choice with `resolveBase()`. Keep an unresolved choice visible in the error. With no choice, direct the user to `/workspace` → Comparison base. Use the resolved commit IDs for the comparison, and the ref name for display.
3. Call `changedFiles(root, baseCommit)` for the checkout files. With no usable base or no HEAD commit, call `changedFiles(root)` for working changes. If a comparison read fails, try the working-only read and label the resulting list `Working files`. A successful comparison labels the list `Checkout files`. Sort by path and show `committed`, `uncommitted`, or `committed and uncommitted` per row. A failure to read changes leaves dirtiness unknown.
4. Run `git rev-list --left-right --count <baseCommit>...<headCommit>`. The left count is **behind** and the right count is **ahead**. If the command fails or the counts cannot be parsed, show `Ahead/behind unavailable` and keep any other results.
5. On Git 2.38 or newer run `git merge-tree --write-tree --name-only -z --no-messages <baseCommit> <headCommit>`. Exit `0` is clean. Exit `1` means conflicts even if there are no file records. Discard the leading tree ID and take the NUL-delimited paths, deduplicated. A stopped command, unexpected exit, or malformed output makes the check unavailable. Git may write merge-result objects to its object database. The command leaves working files, the index, HEAD, and refs untouched. [Git 2.38 merge-tree manual](https://git-scm.com/docs/git-merge-tree/2.38.0)
6. For a remote-tracking ref, find the configured remote from `git remote`, using the longest name that matches the prefix under `refs/remotes/`. Read that remote’s `Repository.fetched` value from the window’s state. Use `as of last fetch <local date and time> (recorded by Habi)` or `as of last fetch · time unknown`. This is the time Habi recorded for the remote, and external fetches can advance the cached ref independently. For a local ref, tag, or commit, show no fetch timestamp.
7. For `Base activity`, use only the `committed` paths returned by `changedFiles`. Run `git log -n 6 --format=%h%x00%s -z <headCommit>..<baseCommit> -- <paths>`. Show up to five entries and `More commits touched these files` if a sixth exists. Skip the query when there are no committed paths. This shows commits reachable from the base and absent from HEAD that touched those paths. It works for direct commits and squash merges without inferring PR identity.

Use the existing async `git()` helper and its bounds. Apply the repository’s existing Git 2.45 floor for partial-clone operations that must avoid lazy fetches. Before reading objects with older Git, check for a partial clone and keep the transcript available if the local-only check cannot proceed. For `merge-tree`, check effective Git config for custom `merge.*.driver` commands or enabled `merge.renormalize`. Skip the preview in those cases, or if the config check fails, so the preview does not run external merge or renormalization commands. [Git attributes](https://git-scm.com/docs/gitattributes) · [Git local object access](https://git-scm.com/docs/git#Documentation/git.txt---no-lazy-fetch)

### Screen and lifetime

Add `{ name: "catchup"; threadId: string }` to `Route`. Add the built-in slash entry in `src/app.tsx` and handle the bare command in `src/screens/MainScreen.tsx` alongside `/workspace`. Register `Catch up` in `src/keys.ts` with `/catchup` as its display and no default chord. Both entries open the routed thread. If the palette has no active thread, return to main with `Open a thread to catch up.`

Add `src/screens/CatchUpScreen.tsx` with a scrollable body and fixed footer. Pass the thread, queue count, and current workspace inputs from `App`. Render saved PR metadata as `Saved PR #<n> · base <base>` when available. Point users to `/workspace` for current PR details. The saved PR base does not choose the comparison base.

Read Git on entry and on explicit refresh. Invalidate a result when the routed thread, its checkout assignment or availability, or its selected base changes. Ignore late results from an older read or a closed screen. Coalesce repeated `r` while a read is pending. Record the check time, and verify HEAD and checkout identity at the end of the read before publishing a result that combines pinned commits with the file list. A detected change asks for refresh. Streamed messages may update the summary without rerunning Git.

Esc returns to the thread without responding to any approval. The configured Git diff key, Ctrl+G by default, exits to the thread and opens and focuses the existing pane. Reuse the `/workspace` review action in `app.tsx` for that transition.

## What the user sees

```text
 Catch up · Add CSV export
 ──────────────────────────────────────────────────────────────────────
 Stage                Finished last turn
 Last timed message   3:12:00 ago
 Goal                 Add CSV export to reports
 Last ask             Also handle empty reports
 Did                  Ran 6 commands: bun, git
 Last reply           Export handles empty reports. The test is next.
 Last plan            [x] Exporter  [x] Button  [ ] Empty-report test

 Branch               habi/csv-export · 3 ahead, 5 behind origin/main
 Base freshness       as of last fetch 24 Dec, 10:30 (recorded by Habi)
 Git checked          24 Dec, 12:30
 Checkout files       src/reports/export.ts · committed
                      src/reports/page.tsx · committed and uncommitted
                      src/reports/empty.test.ts · uncommitted
 Conflicts            Conflicts with origin/main · committed changes only
                      src/reports/page.tsx
 Base activity        a1b2c3d Handle empty reports
 Saved PR             #42 · base main

 Esc close · r refresh · Ctrl+G review changes
```

Show `Reading Git…` during a check. A clean result reads `No conflicts found with <base>`. A conflicted result reads `Conflicts with <base>` and lists any paths. Add ` · committed changes only` to either result when any uncommitted or untracked file is present, or when working changes could not be read. For a remote base, show the freshness row and the hint `Fetch in /workspace, then reopen Catch up.`

Clip the goal and last ask to two display lines each and the last reply to eight, with `…` when clipped. Keep the plan, file rows, and conflict paths scrollable. Show `[x]`, `[~]`, and `[ ]` for done, running, and pending plan steps. Escape control characters in file names for display while preserving the original paths for comparisons and Git arguments.

## Edge cases and failures

| Case                                                                | Visible result                                                                                  |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Folder with no Git checkout                                         | `No Git checkout for this thread.` Transcript summary and recorded edit paths remain available. |
| Git executable missing                                              | `Git is unavailable.`                                                                           |
| No comparison base chosen                                           | `No comparison base. Choose one in /workspace.` Working files can still appear.                 |
| Base ref missing or unresolvable                                    | `Base <base> is unavailable locally. Fetch or choose another base in /workspace.`               |
| Detached HEAD                                                       | `detached at <short commit>` in Branch. Run the same check if HEAD and the base resolve.        |
| No HEAD commit                                                      | `This checkout has no commit yet.` Show working files and skip committed comparisons.           |
| Removed or missing worktree                                         | `Worktree unavailable. Check /workspace.` Use no other checkout as a substitute.                |
| Git older than 2.38                                                 | `Conflict check needs Git 2.38 or newer.` Keep file and count results that Git can read.        |
| Partial clone on Git older than 2.45                                | `Local checks for this partial clone need Git 2.45 or newer.`                                   |
| Configured external merge or renormalization                        | `Conflict check unavailable with this repository’s merge configuration.`                        |
| Timeout, missing objects, unrelated histories, or other Git failure | `Conflict check unavailable · <short Git reason>` using `cleanError()` where available.         |
| Exit `1` with no reported paths                                     | `Conflicts with <base>` followed by `Git did not name any files.`                               |
| HEAD or checkout changes during the read                            | `Checkout changed during the check. Press r to refresh.`                                        |
| Thread deleted while open                                           | `This thread was removed.` Esc returns to main.                                                 |

## Changes from the original spec

- The stage follows actual status, queue reasons, and turn footers. The plan-mode toggle appears as context, and time comes from a timestamped message.
- Git supplies the file list, including changes made by shell commands. Edit calls supply path attribution. The catch-up list omits line counts, which are available in Ctrl+G for the selected diff view.
- Base activity describes local commits touching committed checkout paths. It makes no claim about which PR merged first.
- The PR row uses saved metadata. Opening or refreshing the screen stays local, and current PR state and checks remain available through the explicit lookup in `/workspace`.
- The merge result names its base, qualifies dirty checkouts, and shows how fresh a cached remote base is.

## As built

- Files that belong to the thread are marked with the rule of the `This thread` view (`threadFiles`), not by edit paths alone, so changes made by shell commands count. They come first.
- `Base activity` was left out: the conflict result and the "behind" count cover most of it.
- Without a chosen base the main branch is used: the remote's default, else `main` or `master`, never the branch that is checked out. The commit a worktree was made from counts as not chosen.
- With only that commit to compare with, and a branch that is not behind it, the screen asks for a branch in place of a "no conflicts" that could never say anything else.
- The loader gives up its whole result when the checkout changes during the read. There is no comparison of saved and found repository ids: a workspace that is gone has its error from `placeOf`.
- Times are short (`3h ago`), as in `/workspace`.

## Implementation steps

- [x] Add the pure summary and stage rules in `src/state/catchup.ts`.
- [x] Add the bounded Git loader in `src/workspace/conflicts.ts` using the Spec 1 helpers and existing checkout and ref resolution.
- [x] Add the route, slash command, palette entry, refresh, and review transition in `types.ts`, `app.tsx`, `MainScreen.tsx`, and `keys.ts`.
- [x] Render `CatchUpScreen.tsx`, including loading, partial results, and failures.
- [x] Document `/catchup`, the comparison base, and the scope of the conflict result in `web/content/docs/threads.mdx`.

## Tests

- `test/state/catchup.test.ts` — Cover approval and running precedence, checkout waiting versus a saved queue, other task queue reasons, an error after an older error, cancellation after reload, and an idle thread without a footer. Check plan mode alone, a plan from an earlier turn, pending versus completed entries, an unread steer, an attachment-only ask, and an empty transcript.
- `test/workspace/conflicts.test.ts` — Use `test/fixtures/repo.ts` for clean and conflicting committed branches, unequal ahead and behind counts, and a conflict that exists only in uncommitted work. Include staged and untracked files, an unusual filename, a detached HEAD, a missing base, an unborn branch, and a removed linked worktree. Compare HEAD, refs, index, and working files before and after the preview.
- `test/workspace/conflicts.test.ts` — Cover exit `1` without paths, older or missing Git, stopped commands, and merge-driver config. Use a configured driver with a sentinel side effect and assert the preview skips it. Verify base activity is capped, uses literal paths, and excludes commits reachable from HEAD.
- `test/slash-commands.test.tsx` and `test/app.test.tsx` — Verify slash discovery, palette entry, immediate transcript rendering, dirty and remote freshness wording, and saved PR display. Use an injected loader for refresh and late-result cases. Check that Esc leaves a pending approval intact and Ctrl+G opens the existing review pane for the same checkout.

## Acceptance criteria

- `/catchup` and the palette open the selected thread’s summary without sending a prompt or making a network request.
- A restarted thread shows the recorded turn outcome and carries any saved queue count without claiming the checkout is busy.
- A clean committed merge with conflicting uncommitted work reads `No conflicts found with <base> · committed changes only`.
- A committed conflict lists the paths Git reports. A failed preview has a visible reason.
- A cached remote base shows `as of last fetch` with the Habi-recorded time or `time unknown`. Refresh reads local Git again.
- A non-Git folder, missing base, detached HEAD, removed worktree, or older Git leaves the saved summary readable.
- Existing databases and the window-service protocol require no migration or version bump.

## Open questions

None.
