# Specs after v0.4.0

Drafts for review. Nothing here is built yet. They replace the feature list in the v0.4.0 user feedback spec. As with earlier iterations, a spec is removed once its feature has shipped and the lasting docs are updated.

| Spec                                                         | Priority | Size                      | Needs                              |
| ------------------------------------------------------------ | -------- | ------------------------- | ---------------------------------- |
| [1. File overlap warnings](1-file-overlap-warnings.md)       | High     | Medium, two pull requests | None                               |
| [2. Better diff review](2-better-diff-review.md)             | High     | Medium, three parts       | 1a for the `This thread` view only |
| [3. Handoff file](3-handoff-file.md)                         | Medium   | Medium                    | 1a                                 |
| [4. Catch up](4-catch-up.md)                                 | Medium   | Medium                    | 1a                                 |
| [5. Discover agent switching](5-discover-agent-switching.md) | Low      | Small                     | None                               |

## Order

1. Spec 2, file list in `Ctrl+D`: small, useful in every permission mode, and needs nothing else.
2. Spec 1a: the shared helpers and the warning in the thread.
3. Spec 3.
4. Spec 1b and the rest of spec 2, which both change `ApprovalBar`. Do them one after the other.
5. Spec 4.

Spec 5 can go in at any time.

## Shared helpers

Spec 1a adds both. The other specs use them and add no parallel version.

- `editedPaths(thread, root)` in `src/state/edited.ts`: paths from a thread's edit tool calls, relative to the checkout.
- `changedFiles(root, base?)` in `src/workspace/changed.ts`: what Git says has changed.
