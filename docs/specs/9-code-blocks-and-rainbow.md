# 9. Code blocks and rainbow words

Status: draft · Priority: Medium · Depends on: none

## PR 13. Code blocks

**Now.** Code in a reply is plain indented text, without a frame or its language. A Markdown file looks like a part of the reply.

**Change**

- A fenced block is a shaded box. Its first row has the language on the left and `Copy` on the right.
- `Copy` copies the source exactly, without the fences and the label.
- Blocks marked `markdown` or `md` show their source as raw text, with fences inside them kept.
- No language: the label is `code`, and there are no colours.
- The box grows while the reply streams. Long lines wrap.
- The rest of a reply stays formatted Markdown.

Use `renderBlock` of OpenTUI's `<markdown>`. Code that an agent does not fence cannot be found and stays as it is.

**Done when** TypeScript, shell, no language, a Markdown file with a fence inside, and an unfinished block each have a test, in a light and a dark theme.

## PR 14. Rainbow words

**Change.** In a thread that uses Claude, `ultrathink` and `ultracode` get one colour per letter, in the prompt and in the sent message.

- Whole words, in any case. `ultrathinking` stays plain.
- Fixed colours without animation, one set for light and one for dark themes, readable on both.
- The word is edited letter by letter; it is not a block.
- Switching the thread to another provider removes the colours.

**Check first.** `ultrathink` is known to work from Habi. `ultracode` is not: the Claude adapter has a separate session switch for it. Test whether the typed word turns it on. If it does not, stop and ask the user, because ultracode can start many agents and use much more of the limit.

**Done when** the rules above have tests and both words are checked in a live Claude thread.
