# 1. File overlap warnings between threads

Status: 1a built, 1b draft · Target: after v0.4.0 · Priority: high · Depends on: none

## As built (1a)

Where this differs from the design below, this is what holds:

- **Who changed a file** comes from its modification time and the times of the saved turns, not from recorded edits. That includes shell commands and works after a restart, so there are no attribution boundaries to keep. The last writer counts: once a thread writes to the file itself, its warning for it goes away.
- **Shared checkout** warnings are only for files that another thread last wrote. The design listed every uncommitted file as soon as two threads shared a checkout, which would warn about a thread's own edits. Files changed outside a turn and deleted files give no warning.
- A thread and its subagents do not warn each other.
- One base per checkout: the comparison branch of a thread in it, else the worktree's own base.
- The rows have no `thread active` note, and worktree rows name the branch only.
- Checks follow the engine's actions, at most one per repository at a time and one second apart.

## Problem

A thread can start work on a file another thread left dirty in the same checkout. In separate worktrees, two turns can change the same path independently and leave work to reconcile later. Users need to see both risks while working in Full access and when deciding whether to approve a tool call.

Shell commands can change files without reporting a diff. Git supplies the changed paths. Recorded edit calls can help identify which thread worked on a path.

## Current behaviour

- Ordinary edit prompts already take turns in one checkout. Direct sends check `mustWait`, queued sends check it again, and `beginTurn` checks `folderBusy`. Plan and review turns are treated differently, and another worktree can run independently. See `src/core/engine.ts:437`, `:464`, `:523`, `:666`, and `:1394`.
- The engine observes the checkout before starting a turn and after flushing its events at turn end. `observe` uses `locateAsync` to check checkout identity, branch, and HEAD. It can return without changing state when branch and HEAD are unchanged, even if files changed. See `src/core/engine.ts:346`, `:402`, `:475`, and `:615`, and `src/workspace/context.ts:233`.
- Workspace attachment uses the canonical checkout root and the repository’s common Git directory. `placeOf` distinguishes that root from the agent’s working directory and can preserve a saved symlink spelling for the latter. See `src/workspace/context.ts:61`, `:137`, `:165`, and `:264`.
- `ToolCall.diff` is optional. The ACP adapter builds it from structured diff content and keeps command output separately. `fileDiffs` selects the new header path, falls back to the old one for a deletion, and strips one leading `a/` or `b/`. See `src/agents/types.ts:43`, `src/agents/transports/acp/map.ts:84`, and `src/state/transcript.ts:128`.
- `changesIn` reports counts and a fingerprint. The committed Git review already resolves a base and diffs from the merge base. See `src/workspace/worktree.ts:74` and `src/workspace/gitdiff.ts:190`.
- Full access is a provider permission mode intended to allow commands and edits without prompts. `MainScreen` renders `ApprovalBar` for the selected thread’s first approval or a child’s first approval, and shows the composer otherwise. See `src/agents/types.ts:100`, `src/agents/transports/acp/map.ts:340`, and `src/screens/MainScreen.tsx:172`, `:378`.

## Goals

- Show shared-checkout warnings above the composer and show matching paths across worktrees of the same repository.
- Show relevant evidence in the approval bar, including a checkout-level warning when a command’s target is unknown.
- Clear outdated warnings when the next relevant check observes that the changes are gone or included in the comparison base.
- Give later specs one edit-path helper and one Git changed-file helper.

## Non-goals

- Approval gating, new locks, changes to queue order, automatic edits, or model calls.
- Line-level conflict prediction, merge simulation, file watching, or automatic fetch.
- New navigation in `Ctrl+D`, `Ctrl+G`, or `/workspace`.

## Design

### Recorded paths

Add `editedPaths(thread: Thread, root: string): Set<string>` in `src/state/edited.ts`.

- Read tool messages with `kind === "edit"` and status `done` or `running`. Skip absent or malformed diffs. Titles and command text supply no paths.
- Use `patchesOf` from `src/state/transcript.ts` so both headers are available. For additions and deletions, keep the side with a real path. For a rename represented by two distinct header paths, keep both. Deduplicate identical paths and skip empty headers and `/dev/null`.
- Strip exactly one diff-side prefix. Resolve relative headers from the agent subdirectory, using `thread.subdir` under `root`. Reduce absolute headers to paths relative to `root`. Drop the root itself and paths that escape it, using component boundaries. Return checkout-relative paths with `/` separators and preserve case.
- Keep the helper pure. With a symlink spelling of `root`, absolute headers in that same spelling work lexically. The service knows the canonical checkout root and the actual agent `cwd` from `placeOf`. For an alternate `cwd` spelling, also match paths under that alias and prefix them with the canonical checkout-relative subdirectory. This covers a symlink directly to a subdirectory. Skip absolute paths whose aliases are unknown. Keep paths to symlink entries as written inside the checkout.
- Use the same header parsing and normalization for the pending approval target, including a diff on a pending call. Keep `editedPaths` restricted to `done` and `running`.

`editedPaths` cannot recover the checkout of a legacy relative header from the transcript alone. For warning attribution, use only messages recorded during turns observed in the current service process and on the current attachment. Capture the message boundary at the first real prompt on that placement, before its events arrive. Reset it on a checkout or subdirectory move, including a move away and back, and on an observed external branch switch. Git evidence remains available on restart. A sidebar group move has no effect.

### Git paths

Add `changedFiles(root: string, base?: string): Promise<{ path: string; committed: boolean; uncommitted: boolean }[]>` in `src/workspace/changed.ts`.

1. Accept a checkout root, including a symlink to it. Resolve the root asynchronously and verify it is Git’s worktree top level. Missing Git, a plain folder, a bare repo, a missing root, or an unexpected command failure rejects with a short error. A successful empty array means the requested comparison found no changes.
2. Read `git status --porcelain=v2 --branch -z --untracked-files=all --no-renames --ignore-submodules=dirty`. Include staged, unstaged, conflicted, and non-ignored untracked paths. Parse the fixed fields before each path and preserve the remaining path text. `--no-renames` represents a rename as a deletion and an addition, so both names participate. Include a changed submodule pointer and leave submodule contents to their own checkout.
3. With no base or an unborn HEAD, return only uncommitted entries. Otherwise use `resolveBase` for the supplied base and HEAD, run `git merge-base`, then `git diff --name-only -z --no-renames --no-ext-diff --no-textconv --ignore-submodules=dirty <merge-base> <head> --`. A missing base or merge base rejects the requested comparison.
4. Merge the two lists by exact checkout-relative path, set each flag independently, and sort by path. Keep deleted paths. Split on NUL and preserve spaces, tabs, and newlines in path names. The commands read path lists and require no per-file reads.

Use the existing asynchronous `git()` helper for every command. Keep its time and output bounds. A failed or truncated command supplies no paths. The warning scan can retry with `changedFiles(root)` when a comparison fails, so dirty evidence remains available when history or a base is unavailable.

### Build and expire warnings

The engine uses `thread.compareRef ?? workspace.baseRef`. With neither set, use dirty paths only. Compare each worktree against its own selected base. For warning eligibility, also intersect committed paths with the path names that differ directly between the resolved base and HEAD, using the same name-only diff options. This drops paths already identical on the base after a cherry-pick or equivalent change, while keeping the shared `changedFiles` contract based on the merge base. An uncommitted flag remains eligible independently.

- **Same checkout.** Group by canonical root, including threads in different subdirectories. The working tree is shared, so report its dirty paths once when two or more threads are attached. If a peer has a qualifying recorded edit on a path, show that thread as a hint. Otherwise say the path has uncommitted changes in the shared checkout. Include an eligible committed path only when a peer has an edit recorded for that path on this placement. Avoid treating a shared branch’s entire commit history as another thread’s work.
- **Different worktrees.** Require the same repository identity and different checkout roots. Intersect the viewed checkout’s eligible paths with eligible paths in each peer checkout. For an approval with a known target, also compare the proposed paths against peer changes before they reach the viewed checkout. Report the branch or detached HEAD. Where several threads share the peer checkout, list its path once and name a thread only when its qualifying edit is the sole recorded match.
- **Known approval target.** Match the proposal against the asker’s shared-checkout changes and peer-worktree changes, using the asker’s own placement even when the approval is rendered in its parent. Skip questionnaires.
- **Unknown approval target.** Use the asker’s current thread warnings as context. Introduce them with `Tool paths unknown` and use wording about the checkout or worktree. Leave the approval warning area empty when there is no evidence to show.

A running or waiting peer may be labeled `thread active` when its recorded edit matches. An idle or failed peer can still have an outstanding change. On the next successful check, discard paths that were reverted, removed from the dirty set, or absorbed into the comparison base. A transcript entry by itself cannot keep a warning alive.

### Refresh and state

- In `src/core/engine.ts`, schedule a scan when opening a thread in a repository with peers. Reuse the existing start/end observation points, including observations that produce no branch update. During turns, also schedule on a buffered batch with an approval request or a completed or failed `edit` or `execute` call. This lets a Full access shell edit surface before the turn ends when the provider reports completion.
- Refresh affected repositories after checkout changes, reattachment, comparison-ref changes, thread deletion, or a successful explicit fetch. Use the existing workspace and thread actions as triggers. Drop old rows on a move or invalidated placement. Skip scans when there are no eligible peers.
- Keep one scan in flight per repository and coalesce requests received during it into one follow-up. Within a scan, share Git results for identical root/base pairs and use one dirty view per shared checkout. Validate the placement, comparison ref, and approval ID before publishing the corresponding rows. Discard results for superseded placements and refresh the current ones. Ignore results after engine shutdown.
- Schedule checks beside the existing observation and event paths. Keep the new promises out of prompt start and finish, approval responses, `settled()`, and checkout holds. A scan failure or delay has no effect on those paths.
- Keep Git results and attribution boundaries in engine memory. Publish only display summaries through an optional `overlapWarnings` field on `workspace-put` and in the domain snapshot. In `src/state/types.ts`, define `OverlapRow` with `path`, `scope: "checkout" | "worktree"`, and optional `peerThreadId`, `branch`, and `active`. Use `OverlapSummary = { rows: OverlapRow[]; moreFiles: number }` and store `{ thread: OverlapSummary; approval?: { id: string; summary: OverlapSummary; targetUnknown: boolean } }` per thread. Publish at most three distinct path rows per summary.
- Wire the optional field through `src/state/reducer.ts`, `src/core/protocol.ts`, and snapshot merging in `src/core/service-client.ts`. Replace affected entries, including explicit clears, and treat a missing snapshot field as empty. This adds fields to existing v3 frames. Older clients can ignore them and newer clients can read older snapshots. No protocol version bump, database schema change, or migration. Keep summaries out of persisted workspace records and transcripts.

## What the user sees

At 80 columns, render the warning above the composer in Full access. During a normal approval, render the asker’s warning inside `ApprovalBar` above the options.

```text
Add export · Full access
⚠ Shared checkout: src/export.ts has uncommitted changes
⚠ Other worktree (habi/reports): src/reports.ts also changed
  +2 more files
╭─ Prompt ──────────────────────────────────────────────────────────────────╮
│                                                                            │
╰────────────────────────────────────────────────────────────────────────────╯

╭─ Approval needed ─────────────────────────────────────────────────────────╮
│ Edit src/export.ts  +8 −2                        Ctrl+D diff · Esc reject │
│ ⚠ Shared checkout: src/export.ts (edit recorded in "Fix export")          │
│ ❯ Allow                                                                   │
│   Reject                                                                  │
╰────────────────────────────────────────────────────────────────────────────╯
```

Use these row forms:

- `⚠ Shared checkout: <path> has uncommitted changes`
- `⚠ Shared checkout: <path> (edit recorded in "<thread>")`
- `⚠ Other worktree (<branch>): <path> also changed`
- Append ` (edit recorded in "<thread>")` to a worktree row when attributable, and ` · thread active` when applicable. Use the existing detached HEAD label.
- For an unknown target, show `Tool paths unknown` above the rows. If rows are omitted, show `+N more files`, counting distinct omitted paths.

Pass summaries from `src/app.tsx` to `src/screens/MainScreen.tsx` and `src/components/ApprovalBar.tsx`. Sort shared-checkout rows first, then by path and branch. Escape control characters for display and truncate to the pane width. Include warning rows in approval height and reduce their allowance on short terminals so the command, options, and existing keys stay usable.

## Edge cases and failures

- Standalone folders, unavailable checkouts, and failed Git reads supply no Git warning. If only a base comparison fails, show any valid dirty evidence. A missing warning is never labeled as a clean comparison.
- Multiple names for one canonical root share one checkout. Separate clones are outside the repository match. Detached HEAD and subdirectory threads use the same checkout-relative path rules.
- Edits by a shell, formatter, or user can appear as unattributed Git changes. A command with no structured target may still receive the checkout warning.
- A rename compares both names. A deleted file remains comparable without being present on disk. No case folding or per-file symlink resolution is needed.
- External edits and ref updates become visible at the next scheduled check. Index and working-tree reads can race with a live command, so the UI reports the latest observation as advice about paths.

## Changes from the original spec

- The existing scheduler already queues ordinary top-level edit prompts in the same checkout. This feature covers outstanding changes left between turns and independent work in other worktrees.
- Git provides path evidence, including shell edits. Recorded paths supply attribution and identify proposed edit targets.
- Warnings appear in the main thread view and in approvals. Diff-screen and workspace-list changes stay out of this pull request.
- Checkout-relative paths, placement boundaries, and base comparisons give warnings both a scope and an end.

## Implementation steps

Ship this as two pull requests. The original estimate was "small"; the refresh and attribution rules make it medium.

- **1a:** both helpers, the scan, and the warning above the composer. This covers Full access and unblocks specs 2, 3, and 4.
- **1b:** the warning inside `ApprovalBar`, with known and unknown targets.

- [x] Add `editedPaths` and the shared diff-header parsing in `src/state/edited.ts`.
- [x] Add `changedFiles` and cover the Git output and failure cases.
- [x] Wire engine refresh, attribution, and expiry into existing turn and workspace paths. Approval paths: 1b.
- [x] Publish bounded summaries with the existing workspace event and snapshot flow.
- [ ] Render thread (built) and approval (1b) warnings. Document timing and attribution in `web/content/docs/worktrees.mdx` and `web/content/docs/permissions.mdx`. Correct the README's current limits: it says only delegated edit tasks wait for a busy checkout, but ordinary edit prompts wait too.

## Tests

- `test/state/edited.test.ts` — absolute and relative headers, agent subdirectory, delete and rename headers, duplicate paths, malformed diffs, outside-root paths, alias spelling, and all tool statuses.
- `test/workspace/changed.test.ts` — use `test/fixtures/repo.ts` for staged, unstaged, mixed, conflicted, untracked, ignored, renamed, and deleted paths. Cover whitespace in names, symlinked roots, a plain folder, missing Git, unborn HEAD, invalid base, and committed flags before and after a merge.
- `test/core/observe.test.ts` and `test/core/engine.test.ts` — shell-only overlap, same-checkout queue order, linked worktrees, unrelated clones, clearing after revert or integration, exact content already on the base, and removal or reattachment during a slow scan. Assert another prompt and an approval response proceed while Git is pending.
- `test/core/service.test.ts` — a second client receives summaries on snapshot and clear events on replay. A snapshot without the optional field clears old warnings.
- `test/app.test.tsx` and `test/components/ApprovalBar.test.tsx` — Full access without approval, ordinary edit and shell approvals, a child’s approval, row cap, short terminal layout, and existing accept and reject keys.

## Acceptance criteria

- At 80 columns, Full access shows an outstanding shared-checkout or matching worktree path without an approval request.
- A shell-only change is picked up by a scheduled Git check and can produce a warning without a tool diff or thread attribution.
- A pending edit shows relevant overlapping paths before approval. A shell approval can show existing warnings with `Tool paths unknown`.
- Reverting or integrating the outstanding changes clears the affected rows after refresh. Moving a thread clears warnings tied to its old checkout.
- Git reads are asynchronous. Warnings add no delay to the engine’s existing prompt, approval, and queue decisions. Existing SQLite data opens without a migration.

## Open questions

None.
