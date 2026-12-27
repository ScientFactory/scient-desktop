# Which faults did #1592 introduce
Read at main 70717f682be, PR 688b1e70b9b, merged tree 255da258268. Nothing was run.

Every verdict comes from reading code. None was confirmed by running `main` or the PR alone.

## Summary

The table has 85 rows. A fault that two testers reported is one row, and T3's list of small faults (F12) is split into eight.

| Verdict | All rows | Blocker and major only |
|---|---|---|
| New in #1592 | 27 | 15 |
| Worse in #1592 | 5 | 2 |
| On `main` already | 40 | 19 |
| From the merge settlement | 0 | 0 |
| Unknown | 13 | 4 |

T1's notes give no severities, so its 11 rows count only in the first column. Several of them are serious.

**Ten most important faults that are new or worse in #1592**
1. Escape from an equation, then a letter, replaces the equation (T3·F1, blocker).
2. Edits inside a pair macro show on the page but are never saved (T4·F1, blocker).
3. An outside edit makes Visual read-only for good and stops Source saving (T1·F1).
4. Fit width shrinks text to 4-8 px and undoes two fixes already on `main` (T6·F1, major).
5. Citation numbers are wrong even after a good build (T2·F2, major).
6. Long raw paragraphs are cut off, so text looks missing (T5·F2, major).
7. Moving a section silently changes how other sections print (T2·F7, major).
8. Edit LaTeX refuses Apply after an autosave, and the draft is lost (T6·F2, major).
9. Cmd+S during a failed save stops the automatic retries (T1).
10. ArrowRight out of a macro, then typing, replaces the macro in the file (T4·F2, major).

**Most important faults already on `main`** (fixing them is not the PR author's job alone)
1. A failed background check replaces the open paper with a build error, and undo is lost (T2·F1, blocker).
2. Undo after Enter crashes the editor in a paper with a labelled theorem (T1, medium confidence).
3. No text can be typed after Enter at the end of a labelled heading (T2·F3, T3·F3).
4. Pasted text with a backslash and % loses its ending in the PDF (T3·F4).
5. `\to` becomes `\top`, and `\le` becomes `\leftarrow` (T4·F5).
6. A long reference list becomes hundreds of blank pages (T5·F1).
7. Copying a paragraph and the list after it drops the list (T3·F6).

**Faults that an extracted PR also carries**
- #1610: wrong citation numbers (T2·F2).
- #1612: pair-macro edits never saved (T4·F1), macro replaced after ArrowRight (T4·F2), the `\sq{2}` and `\vect{v}` refusals (part of T4·F3), and the subscript inside `\vect{v}` (T4·F9).
- #1602, #1603, #1604, #1607, #1609 and #1611: none found.

## Table
"Not there" means the feature does not exist on `main`. Paths without a folder are in `apps/web/src/scient/latex/`; `markdownPersistenceRegistry.ts` is in `apps/web/src/scient/markdownEditor/persistence/`, `FilePreviewPanel.tsx` in `apps/web/src/components/files/`. PR line numbers are from the merged tree and are within a few lines of the PR's own. "Not rated" means the tester gave no severity.

| Tester·fault | What the author sees | Severity | Verdict | Confidence | Evidence (main / PR) | In extract |
|---|---|---|---|---|---|---|
| T1·F1, F1b, F1c | Another program edits the file. Visual turns read-only for good, Source stops saving, and a conflict in one chapter locks the whole paper | not rated | New in #1592 | high | `markdownPersistenceRegistry.ts:737` keeps local text for every file / `:466-467` excludes LaTeX files (a58542f64dc) | no |
| T1·focus | Source loses the cursor after a clean outside edit; the next words go to the chat box | not rated | New in #1592 | medium | no key / `FilePreviewPanel.tsx:2023` rebuilds Source when `nativeHistoryGeneration` changes (a58542f64dc) | no |
| T1·Cmd+S | Cmd+S during a failed save stops the automatic retries | not rated | New in #1592 | high | `ScientLatexSurface.tsx:1720` `flushNow()` / `:2003` `flushNow({ stopOnConflict: true })` (a58542f64dc) | no |
| T1·Source undo | Source says "History unavailable" while a save is failing | not rated | New in #1592 | high | not there / `ScientLatexSurface.tsx` about 2880-2924 | no |
| T1·failed save | Visual is read-only while a save fails | not rated | On `main` already | high | `ScientLatexSurface.tsx:849, 2585` / same rule `:1043, 3119` | no |
| T1·read-only file | A read-only (0444) file is overwritten without a word | not rated | On `main` already | medium | the PR's server changes only alter size limits and the read check | no |
| T1·crash | Undo after Enter crashes the editor in a paper with a labelled theorem | not rated | On `main` already | medium | `LatexVisualEditor.tsx:2208-2216` / same unguarded `doc.resolve` | no |
| T1·lost history | Undo history is gone after an outside edit of a clean file | not rated | Worse in #1592 | medium | Visual already resets (about `LatexVisualEditor.tsx:9500`) / same at `:10633`, and Source now loses its history too | no |
| T1·hard close | Closing within about 50 ms of the last key loses Visual typing | not rated | On `main` already | medium | `afterEditorPaint.ts` and `visualTypingJournal.ts` identical | no |
| T1·Use recovered | "Use recovered" drops the outside edit | not rated | On `main` already | medium | `LatexVisualRecovery.tsx`: both put back the whole draft; the PR adds a check that the source has not changed | no |
| T1·chat | Typing into a read-only Visual lands in the chat box | not rated | Worse in #1592 | medium | `composerFocusRedirect.ts` on both; T1·F1 makes Visual read-only far more often | no |
| T2·F1, T4·F7 | A failed background check replaces the open paper with a build error, and undo is lost | blocker (major in T4) | On `main` already | high | `useLatexDocumentResolution.ts` stores `result: null` / same; `LatexBuildService.ts` untouched | no |
| T2·F2 | Citation numbers are wrong even after a good build | major | New in #1592 | high | `latexEquationReferences.ts:580-592` always uses the compiled list / `latexCompiledBibliography.ts` `linkedBibliographyItems` drops it unless the keys match | #1610 |
| T2·F3, T3·F3 | After Enter at the end of a labelled heading, every letter is refused | major | On `main` already | high | `LatexVisualEditor.tsx:643-645` / `:674-676`; cause found, see notes | no |
| T2·F4 | Enter in a macro's title field writes LaTeX that does not build | major | Worse in #1592 | medium | `latexContentLayouts.ts:259-291` only draws one-argument heading macros / new `latexMacroLayouts.ts` adds many-argument ones, patched at `latexVisualDocument.ts:7151` | no |
| T2·F5 | Two Enters in a caption break the build | major | On `main` already | medium | `LatexInlineField.tsx`: Enter handling unchanged | no |
| T2·F6, T3·F8 | One Backspace or Delete removes a whole table or equation | major | On `main` already | medium | no guard for this key on either side; the editor library's default applies | no |
| T2·F7 | Moving a section changes how other sections print; arrows show where a move cannot work | major | New in #1592 | high | no such feature / `latexSectionSwap.ts`, `LatexVisualEditor.tsx:14850-14865` (a58542f64dc) | no |
| T2·F8 | The citation dialog refuses keys that LaTeX accepts | major | New in #1592 | high | `LatexReferenceDialog.tsx:230` refuses only braces, backslash, % and spaces / `:288-293` also refuses `& $ ^ # ~` | no |
| T2·F9 | The cross-reference dialog calls valid labels missing | major | New in #1592 | high | `LatexReferenceDialog.tsx:230, 403` accepts any well-formed label / `:294-305` blocks unlisted ones | no |
| T2·F10 | The title is drawn over the contents list in a report | major | Unknown | - | page layout code changed in many places; needs a run on `main` | no |
| T2·F11 | Text beside a block is drawn in the wrong place | minor | Unknown | - | as above | no |
| T2·F12 | Cmd+Opt+0 cannot turn a heading into a paragraph | minor | On `main` already | medium | menu clears the heading first (`:10290` / `:11458`); the shortcut is the library's own on both | no |
| T2·F13, T1·s19 | One unknown command turns its whole paragraph into source | minor | On `main` already | medium | unknown calls stay raw on both; the PR reads more macros | no |
| T2·F14 | Small source changes the author did not make (indent, added amsmath) | minor | On `main` already | medium | `latexVisualDocument.ts:14914` adds packages / same step | no |
| T2·F15 | Bold in the document title is shown as code | minor | On `main` already | medium | `LatexTitleView.tsx` identical | no |
| T2·F16 | The status bar says "MacroField" | minor | New in #1592 | high | the kind does not exist / `latexVisualDocument.ts:6905` | no |
| T3·F1 | Escape from an equation, then a letter, replaces the equation | blocker | New in #1592 | high | `LatexVisualEditor.tsx:1100-1125` starts a new paragraph / `:1171-1187` leaves the equation selected | no |
| T3·F2 | A click after selecting cells leaves the whole table selected | major | Unknown | - | the hook's click and release code is the same; `latexStructuredSelection.ts` and `latexSelectionSession.ts` changed | no |
| T3·F4 | Pasted text with a backslash and % loses its ending | major | On `main` already | high | `latexClipboardContent` identical | no |
| T3·F5 | Typing after a pasted equation goes into it | major | On `main` already | high | both select the pasted equation | no |
| T3·F6 | Copying a paragraph and the list after it drops the list | major | On `main` already | high | `LatexVisualEditor.tsx:8330-8343` / `:9039-9050`; cause found, see notes | no |
| T3·F7 | Copied cells cannot be pasted into a cell range | major | On `main` already | high | no paste handler, so the paste reaches the outer editor / `LatexVisualEditor.tsx:3444-3456` refuses | no |
| T3·F9 | Cut and copied text is refused in ordinary places | major | On `main` already | low | paste path the same except for displayed equations (`latexCarriedPieces.ts`) | no |
| T3·F10 | Double-click and drag does not extend the selection | major | New in #1592 | high | no handler / `LatexVisualEditor.tsx:9515-9542` (a58542f64dc) | no |
| T3·F11 | A Windows-style paste puts CRLF in an LF file | minor | On `main` already | medium | `latexClipboard.ts`: raw paste is not normalised on either side | no |
| T3·F12a, T4·F10 | Typed `$x^2$` or `\textbf{}` becomes literal text | minor | On `main` already | high | input rules are off on both | no |
| T3·F12b | Space accepts the first menu suggestion after `\b` | minor | On `main` already | medium | `latexCommandCompletion.ts` identical | no |
| T3·F12c | Triple-click on a selected paragraph clears the selection | minor | New in #1592 | high | no handler / `LatexVisualEditor.tsx:9489-9512` | no |
| T3·F12d | Enter at the start or middle of a heading does nothing | minor | On `main` already | medium | the same rule refuses a split that would repeat a label (`latexVisualDocument.ts:15756`) | no |
| T3·F12e | Cmd+A selects one block first; typing over everything is refused | minor | On `main` already | low | no Cmd+A handler added | no |
| T3·F12f | Tab in a paragraph jumps to the title | minor | On `main` already | low | the PR's new Tab code acts only on a selected object | no |
| T3·F12g | Pasting across paragraphs does not join the ends | minor | On `main` already | medium | `latexCarriedPieces.ts` `putAt` / same except beside displays | no |
| T3·F12h | The table caption overlapped the next paragraph once | minor | Unknown | - | seen once; layout timing | no |
| T4·F1 | Edits in a pair macro are shown but never saved | blocker | New in #1592 | high | no pair editing / `mathMacroEditing.ts:191-195` lacks the guard its sibling has (a58542f64dc) | #1612 |
| T4·F2 | ArrowRight out of a macro, then typing, replaces the macro | major | New in #1592 | medium | macro not editable inside / new editing in `mathMacroEditing.ts` | #1612 |
| T4·F3 | Edits beside a numeric fraction, root or `\vect` are refused | major | Worse in #1592 | medium | `\frac{1}{2}mv^2` fails on both; the `\sq{2}` and `\vect{v}` cases are new | #1612 (macro cases); #1609 does not fix the fraction case |
| T4·F4 | No key leaves a formula that holds a refused edit | major | On `main` already | high | `LatexVisualEditor.tsx:1101` / same `flush()` guard | no |
| T4·F5 | `\to` becomes `\top`, `\le` becomes `\leftarrow` | major | On `main` already | high | `latexCommandCompletion.ts` identical | no |
| T4·F6 | Adding a second limit is refused until more is typed | major | Unknown | - | cause not found | no |
| T4·F8 | `\max` is written as `\operatorname*{\mathrm{max}}` | minor | On `main` already | high | `mathOperatorRendering.ts` identical; it looks for `max`, not `\mathrm{max}` | no |
| T4·F9 | A subscript typed in `\vect{v}` goes inside the macro | minor | New in #1592 | medium | macro is one unit / editable inside | #1612 |
| T4·F11 | A click on a formula's last pixel puts the caret at the start | minor | Unknown | - | formula click code changed; cause not found | no |
| T5·F1 | The reference list becomes hundreds of blank pages | major | On `main` already | high | `scient-latex.css:2587` / same rule `:2825`; both print the whole label | no |
| T5·F2 | Raw paragraphs are cut off with no mark | major | New in #1592 | high | `scient-latex.css:2212-2217` has no limit / `:2362-2366` `max-block-size: 9.6em` (a58542f64dc) | no |
| T5·F3 | Much of a real paper is raw source | major | On `main` already | medium | the PR reads more macros than `main`, not fewer | no |
| T5·F4 | A ViT formula edit is refused but stays on screen | major | Unknown | - | cause not found | no |
| T5·F5 | Numbers and titles are missing without a notice | major | On `main` already | medium | the same reliability rules withhold numbers on both | no |
| T5·F6 | Nothing is readable until everything is ready | major | New in #1592 | high | content shows as it loads / `stableOpening` is always set, `latexOpeningReady.ts` is new | no |
| T5·F7 | The caret jumps between columns while typing | minor | Unknown | - | page flow and geometry code changed | no |
| T5·F8, T6·F16 | The page box shows one page too few | minor | On `main` already | high | `LatexVisualEditor.tsx:11496, 12461` ignores the 24 px gap / fixed only when `live` is on | no |
| T5·F9 | Clipped table and overlapping citations | minor | Unknown | - | needs a side-by-side run | no |
| T5·F10 | Making a word bold adds a space | minor | Unknown | - | seen once; cause not traced | no |
| T5·open | A sentence added in ViT never reached the disk | not rated | Unknown | - | the tester could not say whether the script failed | no |
| T6·F1 | Fit width makes the paper unreadable (3.8 to 8 px) | major | New in #1592 | high | `LatexVisualEditor.tsx:11114-11133, 11264` keeps 12 px / that code is removed; undoes ca1f140bb76 and 07f2647a867 | no |
| T6·F2 | Edit LaTeX refuses Apply after an autosave | major | New in #1592 | high | no such panel / `LatexVisualEditor.tsx:12933, 13161` | no |
| T6·F3 | Cmd+S in the Edit LaTeX box sends typing to the chat | major | On `main` already | medium | `LatexVisualEditor.tsx:9714-9723` takes focus from any side box on save / same `:10845-10850`, now reached from a new panel | no |
| T6·F4 | A comment is refused after an autosave; Cancel deletes it | major | New in #1592 | high | not there / `LatexLocalReview.tsx:155`, `latexReview.ts:91` | no |
| T6·F5 | Comments lose their place | major | New in #1592 | high | not there / `latexReviewMapping.ts` | no |
| T6·F6 | "Local suggestions" is a demo | major | New in #1592 | high | not there / `latexPrivateSuggestions.ts` | no |
| T6·F7 | Switching modes loses the place | major | On `main` already | medium | `selectMode` identical (`:1392` / `:1636`); neither passes a position | no |
| T6·F8 | The table footer overlaps itself | major | On `main` already | medium | same buttons, label and position text; no footer style changed | no |
| T6·F9 | A PDF build fails with "sources changed" though nothing changed | major | On `main` already | high | `WorkspaceFileMutations.ts:1265`, `LatexBuildService.ts:1735, 1884` / same | no |
| T6·F10 | Cmd+Right jumps into the next equation | major | On `main` already | medium | no Cmd+Right handling on either side | no |
| T6·F11 | An amber warning shows on every burst of typing | minor | New in #1592 | high | not there / `LatexFileStatus`, `ScientLatexSurface.tsx` about 695-790 | no |
| T6·F12 | Accepting a suggestion fails on the first word after `\item` | minor | New in #1592 | high | not there / suggestions panel | no |
| T6·F13 | An undone suggestion still says "accepted" | minor | New in #1592 | high | not there / suggestions panel | no |
| T6·F14 | Escape in Edit LaTeX drops a changed draft | minor | New in #1592 | high | not there / `LatexLocalSourcePanel.tsx` | no |
| T6·F15 | "Local preview" of a labelled equation shows source | minor | New in #1592 | high | not there / `LatexLocalSourcePanel.tsx` | no |
| T6·F17 | Space above equations shrinks after an edit | minor | Unknown | - | spacing code changed in `latexPagedPresentation.ts` | no |
| T6·F18 | Visual does not match the PDF (indents, tables, page count) | minor | Unknown | - | several separate layout differences | no |
| T6·F19 | Outline drops math from titles; arrows move whole sections | minor | Worse in #1592 | high | `latexNavigationEntries.ts` identical / arrows are new | no |
| T6·F20 | The footer says "FigureLayout", or "Section" for a table | minor | On `main` already | medium | `LatexVisualEditor.tsx:12574-12592` / same code `:14092-14110` | no |
| T6·F21 | The zoom tooltip promises keys that do nothing in text | minor | On `main` already | medium | the zoom control's shortcut code is unchanged | no |
| T6·F22 | "Ask in chat" appears far from the selected words | minor | On `main` already | low | no change found to that button | no |

## Notes on the hard cases

**Typing refused after a labelled heading (T2·F3, T3·F3). Cause found; the testers had none.** The editor gives paragraphs as well as headings a `referenceLabel` attribute. Tiptap's `splitBlock` copies attributes to the new block unless they are marked `keepOnSplit: false`, and this one is not. So Enter gives the new paragraph the heading's label. The first letter is then written, read back and compared. The saved paragraph has no label, so the two differ and the letter is refused. A heading without a label copies nothing that is compared, which is why it works. The attribute definition and the comparison are the same on `main`. A likely fix is `keepOnSplit: false` on `referenceLabel`; I have not tried it.

**Copying a paragraph and a list (T3·F6). Cause found; the tester had none.** `latexSelectedBlocksSource` gives up when the selection ends inside the last list item instead of after the list. The copy then falls back to `latexItemEdgesAsText`, which turns items into plain paragraphs. This matches the tester's finding that selecting one paragraph further keeps the list.

**Crash on undo (T1).** `statementLabel` looks up a position without checking that it still exists, on both sides. The likely trigger is a theorem redrawn with an old position while undo is being applied. I did not prove that step, so confidence is medium.

**Operator names (T4·F8). Cause found.** The code that turns the screen spelling back into `\max` compares the name with `max`, but the field returns `\mathrm{max}`. They never match. The file is identical on `main`.

**Copied cells (T3·F7).** The refusal message is new, but `main` is not better. It has no paste handler for a cell range, so the paste goes to the outer editor while the whole table is selected and could replace the table. The PR turned a risky failure into a refusal.

**Cmd+S and the chat box (T6·F3).** The save code takes focus away from any side box, on both sides. The Edit LaTeX panel is new, so authors will meet this more often with the PR.

**Wrong citation numbers (T2·F2).** `main` always uses the list from the last build. The PR uses it only when its keys match the ones Visual counted; otherwise it builds its own guess. A paper that wraps `\cite` in its own macro, or uses `crossref`, fails that test.

**Merge settlement.** The merge notes say two undo histories now live side by side. I found no fault that needs the merge to explain it: the conflict rule, the Source rebuild and the Cmd+S change are all in the PR's own first commit (a58542f64dc). Running the PR alone would settle this.

## Could not decide

| Fault | What a run on `main` should check |
|---|---|
| T3·F2 table stays selected after a click | Drag over cells in `text.tex`, click a paragraph, look at the selection; 12 tries |
| T4·F6 second limit refused | Type `\int`, `_0`, pause, `^1`; look at the file |
| T5·F4 ViT formula refused | Append `+9` to `$88.55\%$` as the only edit in a fresh copy |
| T2·F10 title over the contents list | Open `multi/main.tex` and compare after 5 s |
| T2·F11, T5·F9, T6·F18 layout differences | Open the same files and compare screenshots at one width |
| T5·F7 caret jumps between columns | Type 200 characters near the column break in ATLAS |
| T6·F17 space above equations shrinks | Measure the gap before and after one edit |
| T5·F10 bold adds a space | Make "provide" bold in a fresh UMAP copy |
| T4·F11 last-pixel click | Click 1 px inside the right edge of `E=mc^2` |
| T3·F12h caption overlap | Change the panel from narrow to maximized several times |
| T5 open question, missing ViT sentence | Add one sentence by hand, then check the disk; this needs the merged tree first |

These rows have a verdict but low confidence, so check them in the same run: T3·F9 (refused pastes), T3·F12e (Cmd+A), T3·F12f (Tab) and T6·F22 ("Ask in chat" position).
