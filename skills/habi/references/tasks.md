# Delegate and follow tasks

## Is a child worth it?

A child costs the user a separate agent run, and it knows nothing of your conversation. Delegate when the user asks for it, when another agent or model is the point (a second opinion), or when parts are independent and large enough. Do a small or tightly connected job yourself.

## Start a task

1. Call `list_agents` if the user named an agent, model or effort, or if you must choose one.
2. Call `delegate_task`:

```json
{
  "requestId": "auth-review-1",
  "agent": "codex",
  "title": "Review auth changes",
  "prompt": "…",
  "mode": "review"
}
```

3. Tell the user what you started and whether it runs or is queued. Then **end your turn**. Habi wakes you with the result.

`wait: true` works for a short review only. It holds your turn for less than a minute; if the task still runs then, you get its state now and its result later, as usual.

### Agent, model and effort

- Leave out what the user did not ask for. No `agent` means your own agent; no `model` means your thread's own for the same agent, and the default of another agent; no `effort` means your thread's level.
- Use ids exactly as `list_agents` returns them. A label ("Opus") is not an id. If two ids fit what the user said, ask, or say which one you took.
- `modelsKnown: false`: Habi learns an agent's models from its first turn. Leave the model out, or pass the id that the user gave you. Do not guess one.
- `efforts` belong to `effortsModel`. Another model can have other levels, and then a refused effort shows as an error or a failed task.
- `usageLimits` close to full: say so before you send large work there.
- If the agent, model or effort the user named is not available, say so. Do not replace it silently.

### The prompt

The child gets only this text, so include:

- the goal and why it matters, and what "finished" means;
- the files, folders, branch or commands to start from, with full paths;
- what is already decided or tried, and what must not change;
- the checks to run, and the form of the answer. Ask for the conclusion first: the message that wakes you has at most 4,000 characters of it (`task_status` has all).

Do not put passwords, tokens or private text in it that the task does not need. The user can read the prompt in the child's thread.

## States

| `status`           | Meaning                                                                                                                                               |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `queued`           | Not started. `waitingFor`: `folder-busy` (another turn edits there, often your own), `thread-limit`, `agent-limit` or `service-limit` (see `limits`). |
| `running`          | The child works.                                                                                                                                      |
| `waiting-approval` | It waits for the user. Tell them; you cannot answer.                                                                                                  |
| `cancelling`       | You cancelled it, and its agent has not confirmed. It may still work.                                                                                 |
| `done`             | Its turn ended. Read the result and check it.                                                                                                         |
| `failed`           | The agent reported an error; `result` has it.                                                                                                         |
| `cancelled`        | You or the user stopped it. This does not wake you.                                                                                                   |
| `interrupted`      | Habi stopped in the meantime. It does not start again by itself.                                                                                      |

A task has one or more **runs**: the first prompt and each follow-up. `status` and `result` are about run `run`.

## Limits

`get_context` has the numbers in `limits`. A task above a running limit is queued and starts by itself, so you do not need to do anything. A full queue is refused with `queue_full`: end your turn and send the rest when results come in. Do not start a large group at once because the queue has room; each task uses the user's plan.

A child cannot start children (`delegationDepth` is 1). Plan the whole split yourself.

## Follow up

Use `send_to_task` with a new `requestId`:

- **The child ended** (`done`, `failed`, `cancelled`, `interrupted`): it starts again now, in the same conversation, as a new run. This uses the plan again, so do it for a reason.
- **The child works or is queued**: the follow-up is queued as its next run. It does not enter the running turn. If that run fails or is cancelled, the follow-up is not sent, and the wake-up says so.
- **It is urgent** (the child does the wrong thing): `cancel_task`, then `send_to_task` when the state is `cancelled`.

The mode and agent stay the same. To turn a review into an edit, use `delegate_task` with `mode: "edit"` and put the findings into the prompt.

The child is told that you wrote the follow-up, not the user. Do not write "the user approves …" to a child. If its agent cannot reopen the old conversation, it may not remember it, so name the subject again.

## Find a task again

After a compaction, a restart or a lost answer, call `list_tasks` before you start anything again. It has only the tasks of your own thread, the newest first. Filter with `status`; for more, pass `nextCursor` as `cursor`. Then `task_status` gives the full result; for a long one, pass `nextOffset` as `offset`.

## Cancel

`cancel_task` stops the current run and drops queued follow-ups. Changed files stay changed, so look at them (`git status`) before other work starts in that folder. With `cancelling`, do not start an edit in the same folder. Cancel only what the user wants stopped or what your own plan no longer needs.

## When you are woken

The message has the task's title, its state, the start of the result, and `[taskId …, run N]`. Check the claims that matter against the code or the diff, tell the user the outcome, and say which checks the child ran and which you ran. If other children still work, say so and end your turn again.
