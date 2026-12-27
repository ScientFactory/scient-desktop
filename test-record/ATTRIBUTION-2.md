# Which second-round faults did #1592 introduce
Read at main 70717f682be, PR 688b1e70b9b, merged tree 255da258268. Nothing was run.

Every verdict comes from reading code. None was confirmed by running `main` or the PR alone.

## Summary

The table has 57 rows: T7 has 20, T8 has 15 and T9 has 22.

| Verdict | All rows | Blocker and major only |
|---|---|---|
| New in #1592 | 11 | 8 |
| Worse in #1592 | 6 | 6 |
| On `main` already | 31 | 14 |
| From the merge settlement | 0 | 0 |
| Unknown | 9 | 4 |

"Worse" means that part of the fault is on `main` and the PR adds cases or removes a way out. T9·F4 and T8·F1 are the same fault and are counted twice.

**Most important faults that are new or worse in #1592**
1. An equation's Label field gives the cursor back to the equation, so typing a label overwrites the equation (T9·F3, blocker, new).
2. Edits inside a pair macro show on the page but are never saved (T9·F2, blocker, new).
3. An outside edit while the author types locks the file until they pick a version. `main` settles the later timings by itself (T7·F1, blocker, worse).
4. An outside edit to one chapter makes the whole paper read-only (T7·F3, major, new).
5. Cmd+S during a failed save switches the automatic retries off (T7·F5, major, new).
6. ArrowRight out of a macro, then typing, replaces the macro in the file (T9·F11, major, new).
7. Two windows on one file: the second one locks (T7·F13, major, worse).
8. Very large papers now open for editing, and nearly stop the app (T8·F6, major, new).

**Most important faults already on `main`**
1. Typing inside `\ket`, `\bra`, `\braket`, `\set` or `\pmod` is never saved, while the header says "Saved" (T9·F1, blocker).
2. Math > Display math writes a blank line inside `\[ \]`, and the paper no longer builds (T9·F4 and T8·F1, blocker).
3. Undo crashes the editor in a paper with a labelled theorem (T7·F2, blocker, medium confidence).
4. Markdown saving can stop for good without a word (T7·F16, major).
5. A row added between two rows is never saved (T9·F5), and Backspace at the start of a cell destroys the grid (T9·F6), both major.
6. Arrow keys cannot pass a formula in Hebrew text (T8·F3, major).
7. PDF and EPS figures are never shown (T8·F4, major).

**Faults that an extracted PR also carries**
- #1612: pair-macro edits never saved (T9·F2), macro replaced after ArrowRight (T9·F11), and the `\foo{g}` row of T9·F10.
- #1602: a damaged recovery entry blocks Discard (T7·F19).
- #1603, #1604, #1607, #1609, #1610 and #1611: none found.

**Rows that repeat a first-round fault**

| This round | Row in ATTRIBUTION.md |
|---|---|
| T7·F1, F3 | T1·F1, F1b, F1c |
| T7·F2 | T1·crash |
| T7·F5 | T1·Cmd+S |
| T7·F6 | T1·Use recovered |
| T7·F7 | T1·focus |
| T7·F8 | T1·Source undo and T1·lost history |
| T7·F9 | T1·hard close |
| T7·F11 | T1·read-only file |
| T7·F12 | T6·F10 |
| T8·F2 (caption part) | T3·F12h |
| T8·F5 | T2·F10 |
| T8·F8, F9 | T5·F7, T5·F9 |
| T8·F13 | T2·F14 (same kind) |
| T9·F2, F11 | T4·F1, T4·F2 |
| T9·F10 | T4·F3 and T4·F6 |
| T9·F19, F20 | T4·F8, T4·F11 |

**Three first-round rows change after this reading**
- T1·F1 was "New". It is better called "Worse": one form of the lock is on `main` too (see T7·F1 in the notes).
- T1·focus stays "New", but its confidence drops from medium to low (see T7·F7 in the notes).
- T4·F6 was "Unknown". The cause is now found and it is on `main` (see T9·F10 in the notes).

## Table
"Not there" means the feature does not exist on `main`. Paths without a folder are in `apps/web/src/scient/latex/`. `markdownPersistenceRegistry.ts` and `useMarkdownPersistenceGuards.ts` are in `apps/web/src/scient/markdownEditor/persistence/`, `FilePreviewPanel.tsx` in `apps/web/src/components/files/`, `persistenceCoordinator.ts` in `packages/scient-document/src/`, and `WorkspaceFileSystem.ts` in `apps/server/src/workspace/`. PR line numbers are from the merged tree.

| Tester·fault | What the author sees | Severity | Verdict | Confidence | Evidence (main / PR) | In extract |
|---|---|---|---|---|---|---|
| T7·F1 | Another program edits the file while the author types. Visual turns read-only and the next words go to the chat box | blocker | Worse in #1592 | high | first form: `LatexVisualEditor.tsx:9402-9445` / same code `:10504-10551`. Second form: `markdownPersistenceRegistry.ts:737` keeps the author's text / `:466-467` leaves LaTeX files out of that rule | no |
| T7·F2 | "Something went wrong" on Undo in a paper with a labelled theorem | blocker | On `main` already | medium | `LatexVisualEditor.tsx:2208-2216` / same unguarded lookup `:2094` | no |
| T7·F3 | An outside edit to one chapter makes the whole paper read-only in Visual | major | New in #1592 | high | the conflict settles by itself under the `:737` rule / it stays (`:466-467`), and `LatexProjectVisualEditor.tsx:357-368` reports it for the whole paper | no |
| T7·F4 | A file with a conflict or a failed save cannot be left, and nothing says why | major | Worse in #1592 | medium | the same guard blocks leaving (`useMarkdownPersistenceGuards.ts`, `onAttention`) / a LaTeX conflict now lasts until the author chooses | no |
| T7·F5 | Cmd+S during a failed save stops the automatic retries | major | New in #1592 | high | `ScientLatexSurface.tsx:1720` `flushNow()` / `:2003` `flushNow({ stopOnConflict: true })` | no |
| T7·F6 | "Use recovered" removes the outside edit | major | On `main` already | medium | `LatexVisualRecovery.tsx`: both put back the whole draft | no |
| T7·F7 | In Source, an outside edit moves the next words into the chat box | major | New in #1592 | low | no key; Source's saved editor state is passed (`FilePreviewPanel.tsx:2004`) / a rebuild key and no saved state (`:2023-2030`) | no |
| T7·F8 | Undo stops at an outside edit, and in Source while a save is failing | major | Worse in #1592 | medium | Visual already resets (about `LatexVisualEditor.tsx:9500`) / same `:10633`; the Source part is new (`ScientLatexSurface.tsx:2880-2924`) | no |
| T7·F9 | A crash or forced quit loses the last moments of typing in Visual | minor | On `main` already | medium | `afterEditorPaint.ts` and `visualTypingJournal.ts` identical | no |
| T7·F10 | After reopening, saved text is announced as unsaved | minor | On `main` already | medium | `readStartupRecovery` in `visualRecovery.ts` sets the draft aside before the late save lands / same steps | no |
| T7·F11 | A read-only file is overwritten without a word | minor | On `main` already | medium | the PR's server changes only alter size limits and the read check | no |
| T7·F12 | Cmd+Right at a paragraph's end selects the next block, and the next key deletes it | major | On `main` already | medium | no Cmd+Right handling on either side | no |
| T7·F13 | Two windows on one file: the second one locks | major | Worse in #1592 | medium | as T7·F1: only the shortest gaps lock / gaps up to 600 ms lock | no |
| T7·F14 | Hiding the panel right after typing leaves the words unsaved while it is hidden | minor | Unknown | - | the paint timer is identical, the background timer (`editorBackgroundTask.ts`) was rewritten; cause not found | no |
| T7·F15 | File deleted or renamed with unsaved words: no "Save a copy", and saving does not resume | minor | On `main` already | medium | message in `scient/fileSurfaces/fileFailureCopy.ts:162, 187`; the read and retry steps in `persistenceCoordinator.ts` are the same | no |
| T7·F16 | Markdown: another program rewrites the line being typed, and saving stops for good without a word | major | On `main` already | medium | `persistenceCoordinator.ts:928-960` / same steps; see notes | no |
| T7·F17 | A 1.15 MB paper never opens in Visual | minor | New in #1592 | medium | reads stop at 1 MiB and Visual says it is unavailable (`WorkspaceFileSystem.ts:72`, `LatexProjectVisualEditor.tsx:1035`) / LaTeX limit raised to 2 MiB (`documentTextLimit`) | no |
| T7·F18 | Markdown: "This file couldn't be refreshed" stays after the other program has finished | minor | New in #1592 | high | a changing file is read without complaint (`WorkspaceFileSystem.ts:755`) / marked incomplete (`:759-775`), and the page shows an error without retrying | no |
| T7·F19 | One damaged recovery entry makes "Discard" do nothing | minor | New in #1592 | high | damaged entries are skipped and written over / `readQueue` and `writeParked` in `visualRecovery.ts` refuse to write | #1602 |
| T7·F20 | A chapter's saved text is announced as unsaved in its own tab | minor | On `main` already | medium | `visualDrafts.ts`: an older stored draft is removed only if it equals the saved text / the PR adds a narrow exception that does not cover this case | no |
| T8·F1 | A display equation from the Math menu breaks the build | blocker | On `main` already | high | `latexVisualDocument.ts:2820`, used at `:14622` / same code `:3249`, `:15948`; same fault as T9·F4 | no |
| T8·F2 | Captions, figures and headings are drawn over each other on opening | major | Unknown | - | the measuring code changed (`latexNaturalMeasurement.ts`, 129 lines; `latexPagedFlow.ts`, 146 lines); no cause found | no |
| T8·F3 | Arrow keys cannot pass a formula in Hebrew text | major | On `main` already | high | `LatexMathField.tsx:1195` and `finish` in `LatexVisualEditor.tsx:1100` / same direction rule `:1305`, `:1154`; neither looks at text direction | no |
| T8·F4 | PDF and EPS figures are never shown | major | On `main` already | high | `LatexVisualEditor.tsx:3186-3213` / same image and same box `:3037-3062` | no |
| T8·F5 | The title is drawn over the contents list | major | Unknown | - | layout code changed in many places | no |
| T8·F6 | A 1.7 MB paper freezes the app for 22 s, and each key in Source takes about 3 s | major | New in #1592 | medium | such a file is cut at 1 MiB and read-only / opens in full for editing, with no warning | no |
| T8·F7 | Writing checks misses almost every mistake | major | New in #1592 | high | not there / `latexWritingRules.ts`, `LatexWritingChecks.tsx`: 9 English words, 7 Hebrew words, 8 phrases | no |
| T8·F8 | The caret jumps between columns while typing | minor | Unknown | - | page flow and geometry code changed | no |
| T8·F9 | Citation boxes run out of the column | minor | Unknown | - | needs a side-by-side run | no |
| T8·F10 | A broken file shows as source with no explanation | minor | On `main` already | low | neither side has a notice for an unclosed brace; how much text turns into source was not compared | no |
| T8·F11 | Renaming a figure's label leaves its `\ref` pointing at nothing | minor | On `main` already | low | `LatexFooterLabel.tsx` identical; it should rename the references, so the cause is still open | no |
| T8·F12 | Bold over text and a formula writes three commands | minor | Unknown | - | the code that writes formatted text changed; not traced | no |
| T8·F13 | A new list item takes the next item's tab, so a line the author did not touch loses its indent | minor | On `main` already | low | same kind as T2·F14; not traced separately | no |
| T8·F14 | A Hebrew table shows a full grid and mirrored columns | minor | On `main` already | medium | `scient-latex.css:3007-3022` draws the missing lines as guides / same idea; the mirroring was not traced | no |
| T8·F15 | `\ref{…}` in a footnote and `\alpha` in the contents list show as raw commands | minor | On `main` already | medium | `metadataText` identical; contents entries are printed as plain text (`LatexVisualEditor.tsx:4397` / `:4294`) | no |
| T9·F1 | Typing inside `\ket`, `\bra`, `\braket`, `\set` or `\pmod` shows but is never saved | blocker | On `main` already | high | `LatexMathField.tsx:513-514` keeps the math library's own macros / same; the library writes back the old text | no |
| T9·F2 | Edits in a pair macro are shown but never saved | blocker | New in #1592 | high | no pair editing / `mathMacroEditing.ts:180-195` lacks the guard its sibling has | #1612 |
| T9·F3 | The equation's Label field cannot be used, and typing in it overwrites the equation | blocker | New in #1592 | high | `LatexVisualEditor.tsx:1684` `onEdit` closes the source box / `:1522` `onEdit` moves the cursor into the equation | no |
| T9·F4 | Math > Display math makes the document unbuildable | blocker | On `main` already | high | as T8·F1 | no |
| T9·F5 | A row added between two rows is never saved | major | On `main` already | medium | `latexMathFieldEdit.ts` cannot tell which of two equal places the row belongs in / same rule | no |
| T9·F6 | Backspace at the start of a cell destroys the grid | major | On `main` already | medium | the math library's own deletion, then `unwrapEmptyMathCell` / identical | no |
| T9·F7 | Rows & columns is locked for most real alignments | major | On `main` already | high | same restriction text (about `LatexVisualEditor.tsx:1514`); `main` locks more, because the cells of `alignat` and similar are locked too | no |
| T9·F8 | Undo inside a fraction leaves the caret outside it | major | On `main` already | medium | `LatexMathField.tsx:1710-1713` / same step `:1869-1873`; the PR's better version runs only behind a developer switch | no |
| T9·F9 | Undo from the text does not remove a refused edit | major | On `main` already | medium | refused input lives only in the field, so the document has no undo step for it, on both sides | no |
| T9·F10 | Ordinary edits are refused: `/2`, a second limit, `x_1` then `^2` | major | Worse in #1592 | medium | `latexMathFieldEdit.ts` refuses these on both sides; only the `\foo{g}` row is new | #1612 (`\foo{g}` row) |
| T9·F11 | ArrowRight out of a macro, then typing, replaces the macro | major | New in #1592 | medium | the macro is one locked unit / new editing in `mathMacroEditing.ts` | #1612 |
| T9·F12 | The first click on Numbered is ignored, and a labelled equation cannot be unnumbered | major | Worse in #1592 | medium | Edit LaTeX stays in the bar / `VisualLocalAction` (`LatexVisualEditor.tsx:7347`) disappears on press and moves the switch. The labelled case is on both (`latexLabelOwners.ts:136`) | no |
| T9·F13 | Very fast clicking and typing between formulas loses or misplaces keys | major | Unknown | - | the code that opens a formula and passes keys to it was largely rewritten | no |
| T9·F14 | Saving stops for 12 to 13 seconds | major | Unknown | - | the message is new (`ScientLatexSurface.tsx`), the stall was not traced | no |
| T9·F15 | `\widehat{xyz}` has a small hat; `\dv` and an empty `\vv{}` are red | minor | On `main` already | low | same math library version and patch; the missing spaces after `=` were not traced | no |
| T9·F16 | `\SI`, `\qty` and theorems declared inside a group show as source | minor | On `main` already | medium | `latexVisualDocument.ts:1661` / same list `:1728`; `latexEnvironmentDeclarations.ts` identical | no |
| T9·F17 | Inline to display and back splits the sentence into three paragraphs | minor | On `main` already | high | `changeType`, `LatexVisualEditor.tsx:1356` / same steps `:1284`; neither joins the text again | no |
| T9·F18 | Typed `(b)` becomes `\left(b\right)` | minor | On `main` already | high | `LatexMathField.tsx:563` turns this on / same `:593` | no |
| T9·F19 | Typed `\max` becomes `\operatorname*{\mathrm{max}}` | minor | On `main` already | high | `mathOperatorRendering.ts` identical | no |
| T9·F20 | A first click at a formula's right edge puts the caret at the start | minor | Unknown | - | formula click code changed (`mathCaretAtHit` is new); cause not found | no |
| T9·F21 | Copy drops the macro, label or comment; pasting `\frac{a}{b}` in text does nothing | minor | On `main` already | medium | the copy handler is identical; the paste part is like T3·F9 (low confidence) | no |
| T9·F22 | Small keyboard and spelling points | minor | On `main` already | low | mostly the math library's own keys; the `\frac12` spelling may be new, since the PR added code for short fractions | no |

## Notes on the hard cases

**`\ket` and its relatives (T9·F1).** The math library defines these macros itself and lets the cursor inside them. When it writes the formula out, it uses the macro's original text and not what was typed. The editor then sees no difference from the file and reports "Saved". `main` behaves the same and writes nothing. #1612 changes the neighbouring file but neither causes nor fixes this.

**Label field (T9·F3).** The Label field calls `onEdit` as soon as it gets the cursor. On `main` that only closes the source box. In the PR it moves the cursor into the equation, so the label is typed there.

**Rows (T9·F5, F6, F7).** The save code compares the grid before and after. A new middle row fits in two places, which would give different spacing in the file, so the code refuses. That rule is old. On `main`, "Edit LaTeX" writes the text directly, so it is a way round for unlabelled grids.

**Undo (T9·F8, F9).** The PR contains code that puts the caret back correctly, but it runs only in development with `scient.live` switched on. Neither the testers nor users had it. On `main` the tester's exact example fails earlier: typing 7 into a lone `\frac{1}{2}` is refused. With `\frac{a}{b}` the same caret jump should appear.

**Blank line in `\[ \]` (T9·F4, T8·F1).** The testers blamed the row-patching code. That code is not used for an unlabelled `\[ \]`. The cause is `displayMathBodyRange`: for an empty equation it counts both line breaks as leading space, so the formula lands after a blank line.

**Outside edit while typing (T7·F1).** Timings are the tester's. The `main` column is my reading.

| Outside edit arrives | PR | `main`, by reading |
|---|---|---|
| While typing, or at 0 ms | Visual holds the outside version and locks | the same lock and the same message |
| About 50 to 400 ms after the last key | "Compare versions": the author must choose | the author's text is saved over the outside edit, and the replaced version is offered in a notice |
| 700 ms or later | the outside version is taken | the same |

So `main` does not lock in the middle case, but it puts the author's text over the other program's. It never merges the two for LaTeX files. Simply restoring the old rule would bring that back.

**Markdown stops saving (T7·F16).** The new edit-version check is from #1592, not from the merge. It does not explain the fault, because it would show an error and try again after 10 seconds. The likely cause is on both sides. While the program is saving the author's text over an outside edit, a second outside edit creates a new conflict. The code does not start again because it is "already keeping local text", and the first attempt never ends because something is still waiting. No error is set, so nothing is shown, and Cmd+S cannot free it. I am sure of the code path, less sure that the tester hit it. On `main` a LaTeX file could hit it too. #1592 keeps LaTeX files out of that path.

**Source loses the cursor (T7·F7).** The tester and the first report blame `key={nativeHistoryGeneration}`. That line is in the PR alone, so it is not from the merge. But the number rises only when the shared history is given up, and the one caller I found does that only for papers with chapters, repeated or missing files, or similar. For a plain single file the key should not change. The PR also stops passing Source its saved editor state, which is another candidate. A run on `main` should settle this.

**Refused edits (T9·F10).** Nine of the ten rows fail for a reason that is on `main`: the edit adds unbalanced braces when compared piece by piece. The row with `\foo{g}` made by `\def` is new, because `main` keeps that macro as one locked unit. I used "Worse", as the first report did for T4·F3. This also answers T4·F6: the likely cause is the order in which the field writes `_` and `^`.

**Hebrew arrows, figures, large files (T8·F3, F4, F6).** The first two are the same code on both sides. For large files, `main` avoids the freeze only by refusing to edit: anything over 1 MiB is cut and read-only. The PR raised the limit to 2 MiB for `.tex`, `.latex` and `.ltx`.

**Merge settlement.** I found no fault that needs the merge to explain it. The conflict rule, the Source key, the Cmd+S change and the server's read check are all in the PR alone.

## Could not decide

| Fault | What a run on `main` should check |
|---|---|
| T8·F2 things drawn over each other | Open `structure.tex`, `fig.tex` and `hebrew-long.tex` at 146 % and compare |
| T8·F5 title over the contents list | Open `multi/main.tex` and compare after 5 s |
| T9·F13 fast work between formulas | Repeat the 20-paragraph run several times on both |
| T9·F14 saving stops for 12 to 13 s | Fast typing and Undo in an `align`, many tries, with timings logged |
| T7·F14 hidden panel | Type, hide the panel at once, read the file after 9 s |
| T8·F8 caret jumps between columns | Type 160 characters near the column break in ATLAS |
| T8·F9 citation boxes | Compare ATLAS page 3 at one width |
| T8·F12 bold in three pieces | Make a sentence with a formula bold and read the file |
| T9·F20 click at the right edge | First click at 88 % and 97 % of `f(x)` |

Check these in the same run, because their confidence is low: T7·F7 (Source loses the cursor), T8·F10 (broken files), T8·F11 (figure label), T8·F13 (list indent), T9·F15 (drawing) and T9·F22 (small keyboard points).

Three first-round questions were answered by the testers:
- T5·F10 (bold adds a space) did not happen again, and T8 rejects it.
- The missing sentence in the ViT paper was saved after all.
- T5·F4 and T6·F17 could not be reproduced.
