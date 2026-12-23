# Errors, lost answers, approvals and restarts

## Error codes

A refused call ends with a code in brackets. **Nothing was started, sent or stopped** by it. Fix the cause before you call again; the same `requestId` can be used again, because a refused request is not recorded.

| Code                | What to do                                                                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `starting`          | Habi is not ready. Try once more later.                                                                                                     |
| `stopping`          | Habi is closing. Stop and tell the user.                                                                                                    |
| `unknown_caller`    | Habi cannot match your session to a thread. Tell the user; a new prompt in the thread normally repairs it.                                  |
| `child_thread`      | You are a child task. Do the work yourself, and suggest the split in your result.                                                           |
| `invalid_input`     | Read the message and correct the input.                                                                                                     |
| `unknown_agent`     | Take an id from `list_agents`. An agent that is off must be turned on by the user in the settings.                                          |
| `unknown_model`     | Take a model id of that agent, or leave it out.                                                                                             |
| `unknown_effort`    | Take a level of that model, or leave it out.                                                                                                |
| `invalid_worktree`  | Pass the absolute path of an existing worktree of this project. See guide `workspaces`.                                                     |
| `queue_full`        | End your turn. Send the rest when results come in.                                                                                          |
| `not_saved`         | Habi could not write its database, so it did not start the work. Tell the user (disk space, `habi doctor`).                                 |
| `request_conflict`  | This `requestId` was used for something else. For new work make a new id; for a retry repeat the first input exactly.                       |
| `unknown_task`      | Not a task of your thread. Call `list_tasks`.                                                                                               |
| `task_deleted`      | The user deleted the task. Ask before you start it again with a new id.                                                                     |
| `task_cancelling`   | Its agent has not confirmed the cancel. Look once more with `task_status`, or tell the user; do not start a replacement in the same folder. |
| `agent_unavailable` | The child's agent is off or gone. Tell the user; do not move the work to another agent without saying so.                                   |
| `plan_mode`         | Your thread is in plan mode, so no edits. Only the user changes that.                                                                       |
| `unknown_guide`     | This version has no such guide. Take a name from `guides`.                                                                                  |
| `invalid_cursor`    | Call `list_tasks` again without a cursor.                                                                                                   |

## A lost answer

You called `delegate_task` or `send_to_task` and got a timeout, or your turn was cut. The work may have started. Repeat the call **with the same `requestId` and the same input**. `duplicate: true` means that Habi had it already: you get the current state, and `acceptedRun` says which run is yours. This also holds after a restart, for as long as your thread exists.

If you no longer know the `requestId`, call `list_tasks` and look for the title. Never send the work again with a new id just to be sure.

## An approval that waits

`waiting-approval` means that the child asks the user for something. The request shows in the child's thread and in yours. Tell the user which task waits, and end your turn. No tool answers it, and a follow-up does not either: it only waits behind the run.

If the user refuses, accept it. Do not give the same action to another agent or do it yourself in another way.

Your own agent may also ask the user before it calls a Habi tool. That is its own permission rule. If the user refuses the call, do not repeat it.

## A task that failed

Read `result`. A sign-in or usage-limit error is for the user: tell them, and offer another agent. For a wrong prompt, correct it with `send_to_task`. Do not repeat the same prompt more than once without a change; it costs the same again.

## A restart

When Habi stops, tasks that worked or waited become `interrupted`. Nothing starts again by itself, because a half-finished edit is not safe to repeat blindly. You find a report in your thread at its next turn.

1. `list_tasks` with `status: "interrupted"`.
2. For an edit task, look at `git status` and the diff in its `folder`.
3. If the user still wants the work, `send_to_task` with what is already there and what is left. If the first prompt never reached the child, Habi adds it.
