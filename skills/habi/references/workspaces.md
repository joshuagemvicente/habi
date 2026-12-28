# Folders and worktrees

A child works in **your thread's folder**, unless you pass `worktree`. `get_context` gives yours as `workspace.folder`, and `otherTurnsEditingHere` says how many other turns may be changing files in the same checkout now. The context also gives the checkout root, workspace id, last observed branch and state, and any unavailable-folder or external branch-change warning.

## Check what this Habi offers

Look in `features` and `unavailable` first.

- `workspaces.existing-path`: `delegate_task` takes the path of a worktree that already exists.
- `workspaces.create` and `workspaces.list` in `unavailable`: Habi gives you **no tool** that creates, lists or removes a workspace. Do not say that Habi made one. If the names are in `features` instead, your Habi is newer than this text: follow the tool descriptions.

New Thread has Where, Workspace, Agent and Review steps. The user can choose the current checkout, reuse an existing worktree, or create a new worktree on an existing or new branch from a selected base. Nothing is created until Start. This app workflow gives agents no extra tools or permission to create worktrees. `/workspace` shows branch context, fetch, branch switching, a comparison base, existing PR lookup, reattachment and safe cleanup. A missing folder refuses sends; it never falls back to another checkout.

## One folder

Delegated edit tasks take turns in a folder: one waits (`folder-busy`) while another turn edits there, and your own turn counts. So end your turn; waiting for it in the same turn cannot work.

Habi serializes editing turns across the whole checkout, including ordinary threads in different subfolders. Programs outside Habi can still change the same files. Threads in one checkout share its branch, index and build output. Git operations hold the checkout until they finish.

## Edits in parallel

Give each child a separate worktree. If the user asked for one, or agrees to it:

1. Look at the state with your own shell: `git worktree list` and `git status`.
2. Make it: `git worktree add ../<name> -b <new-branch> <base>`. Use a new branch name, and tell the user the path and the branch.
3. Pass the **absolute** path as `worktree`. Habi accepts only a worktree of the same project; otherwise you get `invalid_worktree`.
4. Say in the prompt which branch the child is on, and whether it may commit.

A new worktree has only committed files. Uncommitted changes, ignored files such as `.env`, and installed dependencies are not in it. Say so in the prompt, or commit what the child needs first if the user agrees.

If your shell cannot run Git, or the user did not agree to a worktree, run the edits one after another instead, or use review tasks that propose the change.

## Afterwards

Habi does not commit, merge or push, and it undoes a change only when the user rejects it in `Ctrl+G`. In `/workspace`, the user can explicitly remove a clean worktree Habi created, keeping its branch; deleting a thread never removes its files. Look at the child's diff in its folder, then tell the user the path and branch and ask what to do with them. Remove a worktree only when the user says so and `git status` in it is clean. Do not use `--force`.
