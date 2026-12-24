# Specs after v0.4.0

Built so far: spec 1a, the file list and the `This thread` view of spec 2, all of specs 3, 4 and 5, and the two shared helpers. The rest are drafts for review. They replace the feature list in the v0.4.0 user feedback spec. As with earlier iterations, a spec is removed once its feature has shipped and the lasting docs are updated.

| Spec                                                         | Priority | Size                      | Needs                              |
| ------------------------------------------------------------ | -------- | ------------------------- | ---------------------------------- |
| [1. File overlap warnings](1-file-overlap-warnings.md)       | High     | Medium, two pull requests | None: 1a is built                  |
| [2. Better diff review](2-better-diff-review.md)             | High     | Medium, three parts       | 1a for the `This thread` view only |
| [3. Handoff file](3-handoff-file.md)                         | Medium   | Medium                    | None: built                        |
| [4. Catch up](4-catch-up.md)                                 | Medium   | Medium                    | The helpers: built                 |
| [5. Discover agent switching](5-discover-agent-switching.md) | Low      | Small                     | None: built                        |

## Order

1. Spec 2, file list in `Ctrl+D`: built.
2. Spec 3, with the shared helpers: built.
3. Spec 1a, the warning in the thread: built.
4. Spec 2, the `This thread` view in `Ctrl+G`: built.
5. Spec 4: built.
6. Spec 1b and the approval diff of spec 2, which both change `ApprovalBar`. Do them one after the other.

Spec 5 is built.

## Shared helpers

Spec 3 added both. The other specs use them and add no parallel version.

- `editedPaths(thread, root)` in `src/state/edited.ts`: paths from a thread's edit tool calls, relative to the checkout.
- `changedFiles(root, base?)` in `src/workspace/changed.ts`: what Git says has changed.
