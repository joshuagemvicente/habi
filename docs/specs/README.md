# Specs

## After v0.4.0

Built so far: spec 1a, the file list and the `This thread` view of spec 2, all of specs 3, 4 and 5, and the two shared helpers. The rest are drafts for review. They replace the feature list in the v0.4.0 user feedback spec. As with earlier iterations, a spec is removed once its feature has shipped and the lasting docs are updated.

| Spec                                                         | Priority | Size                      | Needs                              |
| ------------------------------------------------------------ | -------- | ------------------------- | ---------------------------------- |
| [1. File overlap warnings](1-file-overlap-warnings.md)       | High     | Medium, two pull requests | None: 1a is built                  |
| [2. Better diff review](2-better-diff-review.md)             | High     | Medium, three parts       | 1a for the `This thread` view only |
| [3. Handoff file](3-handoff-file.md)                         | Medium   | Medium                    | None: built                        |
| [4. Catch up](4-catch-up.md)                                 | Medium   | Medium                    | The helpers: built                 |
| [5. Discover agent switching](5-discover-agent-switching.md) | Low      | Small                     | None: built                        |

### Order

1. Spec 2, file list in `Ctrl+D`: built.
2. Spec 3, with the shared helpers: built.
3. Spec 1a, the warning in the thread: built.
4. Spec 2, the `This thread` view in `Ctrl+G`: built.
5. Spec 4: built.
6. Spec 1b and the approval diff of spec 2, which both change `ApprovalBar`. Do them one after the other.

Spec 5 is built.

### Shared helpers

Spec 3 added both. The other specs use them and add no parallel version.

- `editedPaths(thread, root)` in `src/state/edited.ts`: paths from a thread's edit tool calls, relative to the checkout.
- `changedFiles(root, base?)` in `src/workspace/changed.ts`: what Git says has changed.

## After v0.5.0

From the user's feedback of 26 December 2026. One item is one pull request.

| Spec                                                             | Pull requests   |
| ---------------------------------------------------------------- | --------------- |
| [6. Questionnaire and Send now](6-questions-and-send-now.md)     | 1, 2, 3a, 3b    |
| [7. Copy, paste and images](7-copy-paste-images.md)              | 4 to 6, 9 to 12 |
| [8. Model picker and provider names](8-models-and-names.md)      | 7, 8            |
| [9. Code blocks and rainbow words](9-code-blocks-and-rainbow.md) | 13, 14          |
| [10. Sidebar and usage](10-sidebar-and-usage.md)                 | 15 to 21        |

## After v0.6.2

| Spec                                           | Pull requests     |
| ---------------------------------------------- | ----------------- |
| [11. Review and reply](11-review-and-reply.md) | 25, then 22 to 24 |

### How each one is built

1. Branch from the updated `main` and build only that item.
2. Pass the type check, Prettier and the full test suite, and try it in the running app.
3. Open the pull request, wait for CI and Kody, and fix the findings that are valid.
4. The user merges. `main` is protected.
5. Delete the branch on GitHub and locally, then start the next item.

Build in the order of the numbers, except in spec 11: 25 comes before 22 to 24. Two items need an answer from the user first: 12 (the database format changes) and 14 (if typing `ultracode` does nothing).
