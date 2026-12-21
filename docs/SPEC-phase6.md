# likha Phase 6 spec: review a thread's changes, then ship them

Written 2026-12-21. Plan only: no step is built yet. From `docs/PLAN.md` item 6 ("Real diffs"). Needs Phase 5
(a worktree and branch for each thread). Research: T3 Code read through DeepWiki on 2026-12-21 (its Diff
pane, `GitActionsControl.tsx`, `docs/user/source-control.md`).

Goal: before you merge, you can see what an agent changed in a thread, and then commit, merge, push or open
a pull request from likha.

What is already built (so not in this phase):

- F3: one tool call's diff, unified or split (`src/screens/DiffScreen.tsx`, Phase 1 and 2). It shows the
  agent's real edits, not a mock diff, so `PLAN.md`'s "replace the mock diff" is done.
- Ctrl+G: the project folder's `git diff` against `HEAD`, each changed file whole, with untracked files as
  added (`src/state/gitdiff.ts`, SPEC-phase2 step 27).
- The `#` popup reads open pull requests with `gh` (`src/state/pulls.ts`).

Rules for each step (as in Phase 2 and 3): a failing test first, then the code, then a mutation check. One
commit for each step. The user runs the live checks.

Library or scratch: no new library. git and `gh` through `Bun.$`, and the `diff` package that likha already
uses for untracked files.

## 1. Decisions to make

- TODO: [phase 6] D1: what the Ctrl+G pane compares. Proposed: three views, switched with `v`:
  "Working tree" (today's view), "Branch" (the thread's branch against its base, as T3 Code's branch
  comparison) and "Last turn" (only what the last turn changed).
- TODO: [phase 6] D2: how "Last turn" knows the start. Proposed: at a turn's start, likha writes the worktree's
  state as a git tree object (`git add -A` into a temporary index, then `git write-tree`), with no commit and
  no change to the user's index. The view is the diff from that tree to the files now.
- TODO: [phase 6] D3: merge. Proposed: "Merge into <base>" runs `git merge --no-ff` in the project folder,
  only when the project folder is clean. On a conflict, likha stops, shows the files, and offers to give the
  conflict to the thread's agent.
- TODO: [phase 6] D4: the commit message. Proposed: the user types it; "Ask the agent" fills it from the
  thread's diff as a prompt, which the user can edit.

## 2. Steps

| # | Step | Done when | Status |
|---|---|---|---|
| 1 | Ctrl+G reads the thread's worktree, not the project folder (Phase 5) | app test with two worktree threads: each pane shows its own changes | |
| 2 | Branch view (D1): `git diff <base>...<branch>` plus the uncommitted changes, each file whole | test on a fixture repo with commits on the branch | |
| 3 | Turn snapshots (D2): a tree id saved with each turn's footer message | test: the snapshot does not change `git status` or the index | |
| 4 | Last-turn view (D1): the diff from the turn's snapshot to now | test: two turns, the view shows only the second | |
| 5 | Commit: `c` in the pane, a message field (D4), `git add -A && git commit` in the worktree | app test: the commit is on the thread's branch | |
| 6 | Merge into the base (D3), with the conflict path | tests: a clean merge; a conflict stops and lists the files | |
| 7 | Push and open a pull request: `git push -u`, then `gh pr create`; the thread keeps the PR's number and URL | test with a fake `gh` on `PATH`; live check by the user | |
| 8 | Discard: drop a file's changes, or all of them, with a confirmation | app test: the confirmation, then `git checkout`/`git clean` for that file only | |
| 9 | Live check by the user: one thread from prompt to merged PR | the user | |

## 3. Notes

- NOTE: F3 stays as it is: one edit of one tool call. The Ctrl+G pane is the thread's whole change.
- WARN: a pane over a large branch diff can be slow, because each file is shown whole. Step 2 may need the
  `PERF:` cap of `gitdiff.ts` (untracked files are read whole today).
- WARN: `gh` must be installed and signed in for step 7. Without it, likha pushes and shows the URL that git
  prints. The `#` popup already handles a missing `gh`.
- Pull-request review inside likha (comments, checks), as T3 Code has, is not in this phase.
