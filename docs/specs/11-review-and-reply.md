# 11. Review and reply

Status: draft for review · Priority: High · Three pull requests, in this order

Read a change, point at a part of it, then answer, accept or reject it, without leaving Habi. Today the diff views only show changes, and the only way to answer one sentence of a reply is to copy it by hand.

| PR  | Item                              | Size   | Needs                    |
| --- | --------------------------------- | ------ | ------------------------ |
| 22  | Quote the agent and reply         | Small  | –                        |
| 23  | Comments on diff lines            | Medium | –                        |
| 24  | Accept and reject, block by block | Large  | 23, for the block cursor |

None of them changes the database or the service protocol: everything reaches the agent as text in a normal prompt, so queueing, Send now and every agent work as they do today.

## PR 22. Quote the agent and reply

**Now.** Releasing the mouse after a selection copies the text. Nothing puts it in the prompt.

**Change.** Two ways to quote:

- Select text in a reply with the mouse. The `Copied` message also offers `Quote`, as a button and as `Ctrl+Y`.
- With the transcript focused and a reply selected, press `c` to quote the whole reply.

The text goes into the prompt at the cursor as `> ` lines, with an empty line below, and the prompt gets the focus. What is already typed stays. Several quotes in one prompt are allowed. The quote is ordinary text: it can be edited or deleted.

```text
> The limit is read once, at startup.

Then changing the setting needs a restart. Can we avoid that?
```

Copying stays as it is. A selection in the prompt, the sidebar or a diff offers no quote.

**Done when** tests cover one line, several lines, a code block, a quote into a half-typed prompt, two quotes, and a selection outside the replies.

## PR 23. Comments on diff lines

**Now.** `Ctrl+G` scrolls, and `n` `p` jump between changes. No line or block is selected.

**Change.**

- `n` `p` select a block, which is highlighted. A block is one run of added and removed lines. A click selects a line, and a drag selects several lines of one file.
- `c` opens a one-line field for a comment on the selected lines, or on the block when no line is selected. `Enter` keeps it, `Esc` drops it.
- Comments wait above the prompt as rows, such as `src/settings.ts:24 · why 20?`. `×` removes one, a click goes back to its lines. They belong to the thread and to its draft.
- The next prompt sends them all, and then the rows are gone. A prompt of only comments can be sent.

The agent gets the place, the lines and the comment, so it still makes sense after the file moves on:

````text
Comment on src/settings.ts, new line 24:
```diff
-const limit = 10
+const limit = 20
```
why 20?
````

Comments work in every view of `Ctrl+G`. `Ctrl+D` gets them later, if they are missed there. Like the rest of an unsent draft, they are lost when Habi closes.

**Done when** tests cover an added, a removed and an unchanged line, a range, two files, removing one, sending with and without text, queueing, and switching threads. The line numbers are right in a file with several blocks.

## PR 24. Accept and reject, block by block

**What accept means.** The agent has already written the file, as in Cursor's review.

- **Accept** stages the block (`git add`, for that block only). The file does not change.
- **Reject** takes the block out of the file.

Staging needs no storage of its own: what is accepted survives a restart, shows in every Git program, and `git commit` commits exactly that.

**Change.** A new first view in `Ctrl+G`, `To review`: everything that is not staged, with new files. An accepted or rejected block leaves it, and the next one is selected. When it is empty it says `Nothing left to review`.

| Key | Function                       |
| --- | ------------------------------ |
| `a` | Accept the block               |
| `x` | Reject the block               |
| `A` | Accept the file                |
| `X` | Reject the file, after a `y`   |
| `u` | Undo the last accept or reject |

A row under the file list has the same as buttons: `Block 2 of 5 · Accept · Reject · Comment`.

**Tell the agent.** A rejected block becomes a row above the prompt, like a comment: `Rejected src/settings.ts:24`. The next prompt sends it, so the agent does not write the same thing again. The row can be removed.

### Rules that protect files

- **Read again first.** Before each action Habi reads the diff of that file again. If it differs from what is on the screen, nothing happens and the view shows the new one. Git alone is not enough: in a trial, `git apply` changed a file that had moved on since the diff was read, in 7 of 12 cases.
- **Not during a turn.** While a turn that can edit runs in the same checkout, accept and reject say `Wait until the turn ends`. Comments still work.
- **Keep what is rejected.** The patch is saved in `~/.habi/rejected/` before the file changes, the last 50 of them. `u` uses it, also after a restart of the pane.
- **New files.** Rejecting one deletes it, so it asks for `y`, and its content is saved the same way.
- **Whole files only** for a binary file, a rename, a mode change, or one that is too large to show. A submodule and a link can be accepted, not rejected.
- One command at a time. If Git fails, its reason shows and the view is read again.

### What it cannot do

- It works on what is in the checkout, not on who wrote it. Your own unstaged lines are in `To review` too.
- Changes that the agent already committed or staged itself are not in the view. They can only be commented on.
- An approval request is for a whole edit. Agents do not let Habi approve a part of it.
- It needs a Git repository.

### Trial

Made with Git and Habi's own `diff` package, outside the app: one block out of two was accepted, rejected and undone in 12 cases (separate blocks, blocks one line apart, added and removed lines, Windows line endings, no newline at the end). All 12 gave exactly the expected file and index.

**Done when** those cases are tests, together with: a new, a deleted, a renamed and a binary file, a file that changed after it was read, a running turn, an undo after a restart of the pane, a file that is partly staged, and a checkout whose thread works in a subfolder.

## Decision for the user

**Does Accept stage the block?** Recommended: yes. The other way is that Accept only hides the block in Habi. That leaves the Git index alone, but needs a new table in the database, and Git does not know what was accepted.
