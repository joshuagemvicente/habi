# likha Phase 5 spec: a git worktree for each thread

Written 2026-12-21. Plan only: no step is built yet. From `docs/PLAN.md` item 5 ("Worktrees and persistence").
Research: T3 Code read through DeepWiki on 2026-12-21 (`ThreadLaunchService.ts`, `GitManager.ts`,
`storageCleanup.ts`, `docs/user/source-control.md`); likha's own code read on the same day.

Goals:

1. A thread can work in its own `git worktree` and branch, so two agents can edit one project at once.
2. Restart likha and every thread comes back in its own worktree, on its own branch.
3. Deleting a thread never loses work that is not committed.

What is already built (so not in this phase):

- Saved projects, groups, threads, messages and queues in SQLite (`~/.likha/likha.db`, SPEC-v1 steps 3 and 4).
- Opening a folder as a project (Phase 1).
- One editing agent per folder (`editing` and `folderBusy` in `src/state/store.tsx`, SPEC-v2 step 10). This
  phase replaces that rule for threads that have a worktree.

Rules for each step (as in Phase 2 and 3): a failing test first, then the code, then a mutation check. One
commit for each step. The user runs the live checks.

Library or scratch: no new library. likha already runs git with `Bun.$` (`src/state/gitdiff.ts`) and `gh`
(`src/state/pulls.ts`). `git worktree add/remove/list` is all this phase needs.

## 1. Decisions to make

Proposed from T3 Code; the user decides each one before step 1.

- TODO: [phase 5] D1: when a worktree is made. Proposed: on the new-thread screen, a "Worktree" switch
  (off by default, as T3 Code's "local" strategy); with it on, likha makes the worktree before the first prompt.
- TODO: [phase 5] D2: where. Proposed: `~/.likha/worktrees/<project name>/<thread id>`, outside the repo, so
  the project's own files and `.gitignore` do not change. A setting can move it (as T3 Code's `worktreesDirectory`).
- TODO: [phase 5] D3: the branch name. Proposed: `likha/<slug of the thread title>`, with `-2`, `-3` when the
  name is taken. T3 Code also asks a model for a name; leave that out.
- TODO: [phase 5] D4: the base. Proposed: the project's current `HEAD`. A "start from origin" option (fetch,
  then the remote branch) comes later.
- TODO: [phase 5] D5: on delete. Proposed: ask "Remove the worktree too?" Keep a worktree with uncommitted
  changes, and say so. The branch stays, so its commits are never lost.

## 2. Steps

| # | Step | Done when | Status |
|---|---|---|---|
| 1 | `src/state/worktrees.ts` (no React): `addWorktree`, `removeWorktree`, `listWorktrees`, `isDirty`, with the branch-name rule of D3 | tests on a fixture repo: add, list, a taken name gets `-2`, a dirty one is reported, a folder that is not a repo is refused | |
| 2 | The thread keeps `worktree?: { path, branch, base }`; a database column `worktree` (JSON), as the schema adds columns today | `db.test.ts`: saved and loaded; an old database opens | |
| 3 | The agent's `cwd` is the thread's worktree path, not the project path (`store.tsx`, `folderOf`) | fake-agent test: `session/new` gets the worktree path | |
| 4 | New-thread screen: the "Worktree" switch (D1); likha makes the worktree, then sends the prompt | app test with a fixture repo: the thread runs in its worktree; the switch is hidden for a folder that is not a repo | |
| 5 | A thread with a worktree does not take the one-editor-per-folder lock; a thread without one still does | app test: two worktree threads edit at once; two plain threads still take turns | |
| 6 | Sidebar and status bar show the branch (`⎇ likha/fix-login`) | app test | |
| 7 | Delete a thread (D5): ask about the worktree; keep it when dirty; never delete the branch | app tests: clean worktree removed; dirty one kept with a message | |
| 8 | On start: a thread whose worktree folder is missing makes it again from its branch (as T3 Code); a branch that is gone shows an error in the thread | test: remove the folder, start likha, the thread works again | |
| 9 | `delegate_task` with `isolation: "worktree"` (SPEC-v2 section 7): an `edit` child gets its own worktree from the parent's `HEAD` | fake-agent test: the child's `cwd` is its own worktree | |
| 10 | Live check by the user: two threads in one project, both editing at once; restart; delete one | the user | |

## 3. Notes

- NOTE: Phase 3 moves the agents and the database into the background service (part A). If Phase 3 is built
  first, steps 1, 3, 7 and 8 run in the service, not in `store.tsx`.
- WARN: a worktree has no `node_modules` and no `.env`. T3 Code runs a "setup script" after it makes one.
  TODO: [phase 5] decide whether likha runs a project's setup command (a field in the project's settings).
- WARN: `git worktree add` fails when the branch is checked out somewhere else. Step 1 must show git's reason.
- WARN: a project that is itself a worktree, or a bare repo, is untested.
- Merging, pushing and opening a pull request from a thread's branch are Phase 6.
