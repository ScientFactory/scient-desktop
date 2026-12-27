# Combined build: `main` + #1592

The test app runs `main` (`70717f682be`) merged with #1592 (`688b1e70b9b`). #1592 contains the
code of all eight extracted PRs, so this one build covers all nine. The merge is local only:
branch `claude/latex-visual-combined-20261225`, worktree
`/Users/yaacov/REPOs/ScientFactory-worktrees/scient-desktop-latex-combined-20261225`. Nothing was pushed
and the author's branches are untouched.

**Rule used:** keep #1592's behaviour wherever it does not clash with `main`, so the app shows what
#1592 would bring. Where both sides rewrote the same code, `main`'s newer design wins and #1592's
version of that piece is dropped. Each such place is listed below, because it is also a decision the
author must make before #1592 can merge.

## Conflicts settled (29 files)

| File | Settled as | What that means for testing |
|---|---|---|
| `packages/scient-document/src/persistenceCoordinator.ts` | `main`'s read purposes (no `review`/`refusal`), plus #1592's `editVersion` on a local choice and optional `expectedRevision` on a disk choice | #1592's "use disk only at the revision shown" check is active |
| `markdownPersistenceRegistry.ts` | `main`'s `trackSourceChanges`; #1592's per-file keep-local rule kept (it merged without conflict) | #1592's rule that a `.tex` never auto-keeps local text over an outside change is active (reviewer A's blocker) |
| `markdownDraftCheckpoint.ts` | `main`'s journal store. #1592's `fitsCheckpoint` size allowance removed: `main`'s journal already admits large files. #1592's immediate delete of a clean draft kept | Recovery drafts use `main`'s journal |
| `markdownDraftCheckpoint.test.ts` | `main`'s tests; #1592's storage-budget test dropped (it asserts the old 4 MiB cap) | none |
| `useMarkdownPersistenceGuards.ts`, `useMarkdownPersistenceLease.ts` | `main`'s narrow imports plus #1592's added imports; bodies merged without conflict | #1592's narrower chat subscription and its notification hook are active |
| `scientFileEditorBindings.tsx` | `main`'s exact line-ending mapping (`prepareShownSourceEdits`). #1592's `sourceProjectionMatches` and `editProjectedSource` removed, with the test of them | Mixed line endings in Source follow `main` |
| `components/files/FilePreviewPanel.tsx` (8 hunks) | `main`'s exact-patch Source editing. #1592's `onSessionEdit` and `nativeHistoryGeneration` props kept and bridged: an accepted patch now reports to #1592's shared Source/Visual history | **Two undo histories now exist for a `.tex`**: `main`'s document history and #1592's `SourceSessionHistory`. Undo in Source after using Visual is the place to look for trouble |
| `FilePreviewPanel.scient.browser.test.tsx`, `LatexVisualEditor.activation.browser.test.tsx` | both sides' tests kept | none |
| `latexClipboard.browser.test.tsx` | `main`'s file (keeps the #1600 regression test and the synchronous `drag()`). #1592's new pointer-drag test not carried | none; the author should re-add that one test on top of `main`'s file |
| `latexExamKeys.browser.test.tsx` | #1592's side (its field is named "Selection LaTeX") | none |
| `filePreviewMode.ts`, `LatexProjectVisualEditor.tsx`, `LatexTikzView.tsx`, two test files | import lines only: `main`'s narrow imports plus #1592's new ones | none |
| 12 translation catalogs | both sides' entries kept (21,314 keys each, valid JSON, no duplicate keys). Not regenerated with the catalog tool | New #1592 strings may show in English in other languages |

## Not yet checked

- Files both sides changed without a textual conflict (73 files). The type-check run on the merged
  tree is the first check of those.
- The merged tests have not been run.
