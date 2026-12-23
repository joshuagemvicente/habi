# Review or edit

`mode` on `delegate_task` decides what a child is told and allowed to do. It stays the same for all runs of the task.

| `mode`   | The child                                                                   | Waits for the folder? |
| -------- | --------------------------------------------------------------------------- | --------------------- |
| `review` | is told to read and report, and to change nothing                           | no                    |
| `edit`   | may change files, with at most the permission mode that your thread has now | yes                   |

Use `review` for every question, plan, investigation and second opinion. Use `edit` only when the user wants files changed.

## A review is an instruction, not a lock

Habi puts the same rule before each review prompt, for every agent. What else holds the child back depends on the agent; `reviewEnforcement` in `list_agents` and in the task says which:

| `reviewEnforcement`     | Beside the instruction                                                                                                |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `agent-plan-mode`       | The agent's own plan mode, which is made to not change files. How strict it is depends on that agent.                 |
| `agent-supervised-mode` | The agent has no plan mode. Its supervised mode asks the user, or refuses, before a change. The user could allow one. |
| `instructions-only`     | Nothing. Habi can set no mode on this agent (Pi); it follows its own configuration.                                   |

None of these is a sandbox. So:

- Do not tell the user that a review "cannot" change files. Say that the child was told not to, and what its agent adds.
- If a change would do real harm, choose an agent with `agent-plan-mode`, or use a separate worktree (guide `workspaces`), and look at `git status` afterwards.
- A review does not wait for the folder. It can read files while someone else changes them, so name a commit or a branch in the prompt if the version matters.

## Ask for a review that you can use

- Say what to compare: a range (`main...HEAD`), a commit, or "the uncommitted changes". The child does not know which changes are yours.
- Say what kind of problem matters, and what is out of scope.
- Ask for a file and line, a concrete way it fails, and how sure the child is. Ask it to say when it found nothing.
- For an independent opinion, do not put your own conclusion into the prompt.

## Use the result

A finding is a claim. Look at the code before you change anything, and tell the user which findings you confirmed, which you rejected and why. Send a question about a finding with `send_to_task`: the child still has its context.

To have the findings fixed, fix them yourself, or start a new `edit` task with the confirmed findings in the prompt. A review task cannot become an edit task.

## Plan mode in your own thread

If your thread is in plan mode (`thread.planMode`), a new edit task becomes a review (`mode` in the answer says so), and a follow-up to an edit task is refused with `plan_mode`. Only the user leaves plan mode. Do not look for a way around it.
