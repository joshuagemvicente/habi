# Workspaces

How habi decides which files a thread works in, and what it does with git. For users, see [the docs page](../web/content/docs/worktrees.mdx).

## Terms

- **Repository**: one git common directory. Its id is the first 12 hex digits of the SHA-256 of that path. All its checkouts share it.
- **Workspace**: one checkout's canonical root, or a folder without git. At most one live record per root, however a path to it is written.
- **Operation**: a start, fetch, switch or removal. It is saved before git runs.

A thread has a `workspaceId` and a `subdir`. `placeOf` in `src/workspace/context.ts` is the only resolver from a thread to its root and working folder. Agents, sessions, `@` files, skills and pull requests use the working folder; diffs and git actions use the root. A folder that is gone gives an error. There is never a fallback to the project's folder or the service's.

Git is the source of truth. A workspace record says what git said at `observedAt`.

## Modules

| File                                   | Does                                                                                  |
| -------------------------------------- | ------------------------------------------------------------------------------------- |
| `src/workspace/git.ts`                 | Runs git: argument arrays, bounded time and output, no prompts, no hooks              |
| `src/workspace/context.ts`             | What a folder is, the resolver, and what changed since it was last seen               |
| `src/workspace/worktree.ts`            | Registered worktrees, changes, unfinished operations, what blocks a new worktree      |
| `src/workspace/refs.ts`                | Branches, tags, remotes, the proposed base, branch name checks                        |
| `src/workspace/requests.ts`            | Commands and answers; zod checks every command in the service                         |
| `src/core/workspaces.ts`               | The lifecycle: discover, start, fetch, switch, remove, move, cancel, retry, reconcile |
| `src/core/engine.ts`                   | Turns: one that edits per checkout, `hold` while git changes one, `whyNotHere`        |
| `src/workspace/gitdiff.ts`, `pulls.ts` | Review views; the branch's pull request through `gh`                                  |

## A new worktree

1. The terminal asks for a discovery. It reads local git only and changes nothing. It returns the ids and the folder that a new worktree would get.
2. The user reviews. The request carries exact commits, and the branch, HEAD and changes that the user saw.
3. The service checks it again: `stale` when something differs from the review.
4. It saves the operation as `reserved`. Two unique indexes allow one live operation per path and per branch. If this save fails, git does not run.
5. `git worktree add`, in one queue per repository. Then a mark (`habi-workspace`) in the worktree's own git folder.
6. It verifies path, repository, branch and commit, and saves workspace, thread and `ready` in one transaction. Only then can an agent open.

The request id makes this repeatable. The same id returns the same operation; the same id with another intent is refused. A terminal that got no answer asks again with it.

**After a crash or a stop**, `reconcile` compares each unfinished operation with the disk. What matches exactly is adopted or reported as cancelled with what it left; anything else becomes `needs-attention`. Habi deletes neither branch nor folder on its own. Until this is done, affected checkouts take no turn.

## Rules that must hold

- Habi never forces a checkout, resets, stashes, prunes, repairs, deletes a branch, or deletes a folder other than by plain `git worktree remove`.
- `git worktree remove` runs only for a linked worktree that has habi's record and mark, at the exact path it was made at, with no thread attached, nothing changed, untracked or ignored, not locked, and no git operation in progress.
- Deleting a thread touches no file.
- A branch that someone switches outside habi blocks editing turns until the user accepts it. A switch by a turn of habi itself does not.
- Every turn asks git about its checkout before it starts and after it ends, without blocking the service. Meanwhile the thread keeps its place and the checkout: no switch, removal or second editing turn gets in. The prompt goes to the agent only after the answer, in one step with all other checks.
- A repository's hooks do not run for git work that habi starts. An agent's own git commands are the agent's.

## Database

Schema 9 only adds. `migrateWorkspaces` in `src/core/db.ts` runs at every start and can run again, so it does not depend on the number.

| Added                                                                           | Holds                                                        |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `repositories (id, json)`, `workspaces (id, json)`                              | The records                                                  |
| `workspace_operations (id, live, repository_id, path, branch, json)`, 2 indexes | Operations; ended ones stay here after the state drops them  |
| `threads.workspace_id`, `threads.subdir`, `threads.context`                     | Where the thread works; its comparison base and pull request |
| `projects.workspace`                                                            | The last mode and base of New Thread                         |

Before the version changes, the database is copied with `VACUUM INTO` to `habi.db.schema<old>-<time>.bak`, mode 0600. The migration is one transaction. Then `attachThreads` gives each old thread the workspace of the folder it already used, also for subagents in a worktree. A folder that is gone keeps its path, as unavailable.

**To go back to an older habi:** stop the service, move `habi.db`, `habi.db-wal` and `habi.db-shm` away, and rename the copy to `habi.db`. Threads from after the update are not in it. Worktrees and branches stay on the disk.

## Limits

- No new worktree from a bare repository, a submodule, or a repository with submodules, or with git older than 2.39.
- Three **Fetch** buttons at most, for the first three remotes.
- Diffs: 8 MB of patch, 512 KB per untracked file, 300 untracked files. The rest is a summary.
- A stopping service cancels git work, waits up to 3 s, and settles the rest at the next start.

- Initial folder discovery and some `/workspace` operations still run Git synchronously. Turn-start, turn-end and delegation checks use asynchronous Git.
- Workspaces with submodules and live agent/remote authentication flows have not had full end-to-end validation. Automated tests use stand-in agents; Linux CI and macOS checks pass.
- Ordinary immediately-started user prompts retain a crash-durability gap during their turn. Workspace operations and delegated admission have separate persistence guarantees. SQLite NORMAL does not promise power-loss durability.

## Service command ownership

Terminals cannot submit `workspace-put`, `checkout-wait`, `task-start`, `task-update` or `task-end`. The service generates those events and broadcasts them to windows. Delegation saves new workspace/repository records atomically with the task and its request receipt.

The terminal `undo` command still restores client-provided thread snapshots. Server-owned undo records remain follow-up boundary hardening; rejecting direct service-only actions does not close that path. Review instructions and provider modes are not a filesystem sandbox.
