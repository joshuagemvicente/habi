# 7. Copy, paste and images

Status: draft · Priority: High · Depends on: PRs 10 to 12 need PR 9

The model is Claude Code: `[Image #1]` in the text, and a preview at the bottom right while the cursor is on it. No change to the user's terminal settings is needed.

## PR 4. Esc after an image returns to the same place

**Now.** The image, diff and help screens replace the main screen. Esc builds the conversation again, at the bottom and with its folds reset.

**Change.** Keep the scroll position, the folds and the block cursor of the thread, and restore them when the same thread comes back. If the user was at the bottom, stay at the bottom and follow new text.

**Done when** opening and closing an image, a diff (F3) and help (F1) each return to the same first visible row, also when new text arrived meanwhile.

## PR 5. Copy

**Now.** Releasing the mouse copies the selection through the terminal (OSC 52). When the terminal refuses that, nothing is copied. Ghostty handles Cmd+C itself, so the key does not reach Habi.

**Change.** On macOS, also copy with `pbcopy`, except over SSH, where it would fill the wrong clipboard. The bar says `Copied` only when one of the two worked. By the time the user presses Cmd+C the text is already in the clipboard.

**Done when** the clipboard holds the selected text in a live Ghostty test, from the conversation and from the prompt, and pressing Cmd+C afterwards does not clear it.

## PR 6. Paste

**Now.** A paste is lost when the conversation or the sidebar has the focus. With only an image in the clipboard, Ghostty is reported to send an empty paste on Cmd+V. Habi receives empty pastes and ignores them.

**Change**

- A paste while the conversation or the thread list has the focus goes to the prompt box and focuses it.
- An empty paste checks the clipboard for an image and attaches it. No image: nothing happens.
- Dialogs, the filter and a questionnaire's text field keep their own pastes.
- Ctrl+V stays. Reading the clipboard's image stays macOS only.

**Done when** text and an image both arrive with Cmd+V in a live Ghostty test, and each focus above has a test.

## PR 9. `[Image #1]` in the prompt

**Now.** Images are chips above the text. A click anywhere on a chip deletes it.

**Change**

- An image is inserted at the cursor as `[Image #1]`, a block the cursor steps over. Numbers go up in one prompt and are not reused.
- One Backspace or Delete removes the block and its image. Undo brings both back.
- The text is sent with the blocks in it, and the images in the order of their blocks.
- `[Image #1]` typed by hand is plain text.
- Drafts, ↑ history, Ctrl+R and prompts that come back keep their images.
- Large pasted texts stay chips; only their `×` removes them.

**Done when** two images around text arrive at the agent in order, deleting the first leaves the second, and a thread switch keeps both.

## PR 10. Preview in the prompt

**Change.** While the cursor is on or right beside a block, a bordered preview shows at the bottom right above the prompt box, at most 40 columns by 12 rows, with its aspect kept. It hides when the cursor leaves, the prompt loses the focus, or a dialog opens. A click on it opens the full size. It covers the conversation and moves nothing.

In a terminal without inline images, it shows the file name and size.

**Done when** moving the cursor on and off a block shows and hides it, and two blocks each show their own image.

## PR 11. Preview in the conversation

**Change.** The user's sent images show as `[Image #1]` in the message, not as a large picture. The same preview shows while the mouse or the block cursor is on it. The block cursor shows the message's first image. A click or `o` opens the full size. Messages sent before this version show their images as blocks at the end. Images from an agent stay as they are.

**Done when** hover and block cursor both show the right image, moving away hides it, and Esc from the full size returns to the same place (PR 4).

## PR 12. Images in the queue

**Now.** With an image attached, Enter during a turn does nothing, although the label says `sent after this turn`.

**Change**

- Enter queues the text with its images. A queued row shows `[Image #1]` in its text.
- An agent that is steered gets text only, so a prompt with an image is always queued, with a short note.
- Send now, Edit and Delete work on the images too.
- Queued images survive a restart.

**Database.** The `queue` table gets a column for the images, so the schema goes from 9 to 10. `openDb` already saves a copy of the database first. An older Habi refuses to open the new database. The service protocol version goes up.

**Stop before merging:** tell the user about the schema change and wait for a yes.

**Done when** a queued image is sent after the turn, after a restart and with Send now, Edit returns it to the prompt, and a schema 9 database opens with its queue intact.
