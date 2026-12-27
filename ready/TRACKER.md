# Fault tracker for the ready branch

Branch `claude/latex-visual-ready-20261226`. Status values: open, fixed `<commit>`, removed `<commit>` (the feature went), covered by `<id>`, deferred (listed in the PR), not a fault.
Rows come from `test-record/ATTRIBUTION.md` and `ATTRIBUTION-2.md`; class A to D is the bar agreed with Astra (`ready/DECISIONS.md`).

## A must fix

| Fault | Sev | Origin | What the author sees | Status |
|---|---|---|---|---|
| T3·F1 | blocker | new | Escape from an equation, then a letter, replaces the equation | fixed 47ce3e841d5 + 653abb618e5 (test pending) |
| T4·F1 | blocker | new | Edits in a pair macro are shown but never saved | fixed adf5c3f5d42 (test pending on Windows) |
| T7·F1 | blocker | worse | Another program edits the file while the author types. Visual turns read-only and the next words go to the chat box | fixed a0da239748f + b571216ef9a (tests pending; hands-on replay of p01/p02 needed) |
| T7·F2 | blocker | main | "Something went wrong" on Undo in a paper with a labelled theorem | fixed 8302fca7462, test pending |
| T8·F1 | blocker | main | A display equation from the Math menu breaks the build | fixed 930b01445c1 (test pending) |
| T9·F1 | blocker | main | Typing inside `\ket`, `\bra`, `\braket`, `\set` or `\pmod` shows but is never saved | fixed 1a909aa81f8: locked as one unit; reversible editing of the ket family is a follow-up (test pending) |
| T9·F2 | blocker | new | Edits in a pair macro are shown but never saved | fixed adf5c3f5d42 (test pending on Windows) |
| T9·F3 | blocker | new | The equation's Label field cannot be used, and typing in it overwrites the equation | fixed 7910042d375 (test pending) |
| T9·F4 | blocker | main | Math > Display math makes the document unbuildable | fixed 930b01445c1 (test pending) |
| T2·F1, T4·F7 | blocker | main | A failed background check replaces the open paper with a build error, and Undo is lost | fixed af0e66f660c (test pending) |
| T2·F3, T3·F3 | major | main | After Enter at the end of a labelled heading, every letter is refused | fixed by builder K, red/green on Windows; on the ready branch; hand re-test |
| T2·F4 | major | worse | Enter in a macro's title field writes LaTeX that does not build | fixed by builder K, red/green on Windows; on the ready branch; hand re-test |
| T2·F5 | major | main | Two Enters in a caption break the build | fixed by builder K, red/green on Windows; on the ready branch; pasted blank lines also refused (2b3eaafef24); hand re-test |
| T2·F6, T3·F8 | major | main | One Backspace or Delete removes a whole table or equation | fixed by builder K, red/green on Windows; on the ready branch; hand re-test |
| T3·F2 | major | undecided | A click after selecting cells leaves the whole table selected | fixed by builder K, red/green on Windows; on the ready branch; hand re-test |
| T3·F4 | major | main | Pasted text with a backslash and % loses its ending | fixed (tests pending) |
| T3·F5 | major | main | Typing after a pasted equation goes into it | fixed (tests pending) |
| T3·F6 | major | main | Copying a paragraph and the list after it drops the list | fixed (tests pending) |
| T4·F5 | major | main | `\to` becomes `\top`, `\le` becomes `\leftarrow` | fixed b86da158c3e (builder M, red/green on Windows); on the ready branch; hand re-test |
| T6·F10 | major | main | Cmd+Right jumps into the next equation | fixed by builder K, red/green on Windows; on the ready branch; hand re-test |
| T7·F12 | major | main | Cmd+Right at a paragraph's end selects the next block, and the next key deletes it | fixed by builder K, red/green on Windows; on the ready branch; hand re-test |
| T9·F11 | major | new | ArrowRight out of a macro, then typing, replaces the macro | fixed 34baea993c3 (builder M, red/green on Windows); on the ready branch; hand re-test |
| T9·F13 | major | undecided | Very fast clicking and typing between formulas loses or misplaces keys | fixed 059e6a3fb39 (builder M, red/green on Windows); on the ready branch; hand re-test |
| T9·F6 | major | main | Backspace at the start of a cell destroys the grid | fixed 571669c65b7 (builder M, red/green on Windows); on the ready branch; hand re-test |

## B fix or withdraw

| Fault | Sev | Origin | What the author sees | Status |
|---|---|---|---|---|
| T2·F2 | major | new | Citation numbers are wrong even after a good build | fixed 58a466667f6 after a build (test pending); before a first build the numbers are Visual's count, as on main: list in the PR |
| T2·F7 | major | new | Moving a section changes how other sections print; arrows show where a move cannot work | removed 999f1e0c30c |
| T2·F8 | major | new | The citation dialog refuses keys that LaTeX accepts | fixed 6c872dddd3b (test pending) |
| T2·F9 | major | new | The cross-reference dialog calls valid labels missing | fixed 6c872dddd3b (test pending) |
| T3·F10 | major | new | Double-click and drag does not extend the selection | fixed dd36c67089d + 165608292e6 (builder K: a word drag across a formula stays by words; now has a browser test); hand re-test |
| T4·F2 | major | new | ArrowRight out of a macro, then typing, replaces the macro | covered by T9·F11, fixed 34baea993c3 |
| T4·F3 | major | worse | Edits beside a numeric fraction, root or `\vect` are refused | fixed 72f4cf497c8 + 0959b65bedb (builder M: numeric fraction, root, root macro); hand re-test |
| T5·F2 | major | new | Raw paragraphs are cut off with no mark | fixed 96e0cbdc7ac (test pending; look at a real paper's page breaks in the re-test) |
| T5·F6 | major | new | Nothing is readable until everything is ready | needs a main comparison on Windows (class C) |
| T6·F1 | major | new | Fit width makes the paper unreadable (3.8 to 8 px) | removed a12edfd8bd2 (Fit width back to main's 12 px floor, with main's tests) |
| T6·F2 | major | new | Edit LaTeX refuses Apply after an autosave | fixed cb71eecb7da (tests pending) |
| T6·F4 | major | new | A comment is refused after an autosave; Cancel deletes it | removed 15525926d96 |
| T6·F5 | major | new | Comments lose their place | removed 15525926d96 |
| T6·F6 | major | new | "Local suggestions" is a demo | removed 15525926d96 |
| T7·F13 | major | worse | Two windows on one file: the second one locks | expected fixed by T7·F1 (a0da239748f); hand re-test with two windows |
| T7·F3 | major | new | An outside edit to one chapter makes the whole paper read-only in Visual | fixed b571216ef9a + a0da239748f (test pending) |
| T7·F4 | major | worse | A file with a conflict or a failed save cannot be left, and nothing says why | TeX route removed by T7·F1 fix; failed-save hold is main's tested rule: re-test, list in PR |
| T7·F5 | major | new | Cmd+S during a failed save stops the automatic retries | fixed b571216ef9a (test pending) |
| T7·F7 | major | new | In Source, an outside edit moves the next words into the chat box | fixed 4142f064b7d (hand re-test) |
| T7·F8 | major | worse | Undo stops at an outside edit, and in Source while a save is failing | Source undo during a failing save fixed 4142f064b7d; history still ends at an outside edit: list in PR |
| T8·F6 | major | new | A 1.7 MB paper freezes the app for 22 s, and each key in Source takes about 3 s | removal R5 (Windows builder) |
| T8·F7 | major | new | Writing checks misses almost every mistake | removed 15525926d96 |
| T9·F10 | major | worse | Ordinary edits are refused: `/2`, a second limit, `x_1` then `^2` | fixed 72f4cf497c8 (builder M); on the ready branch; hand re-test |
| T9·F12 | major | worse | The first click on Numbered is ignored, and a labelled equation cannot be unnumbered | fixed 8659c4b8246 + 0c1407dc734 (builder M found the planner kept the label and refused; test now clicks away and back, and covers the refusal); hand re-test |
| T1·Cmd+S | not rated | new | Cmd+S during a failed save stops the automatic retries | covered by T7·F5 |
| T1·F1, F1b, F1c | not rated | new | Another program edits the file. Visual turns read-only for good, Source stops saving, and a conflict in one chapter locks the whole paper | covered by T7·F1, T7·F3 |
| T1·Source undo | not rated | new | Source says "History unavailable" while a save is failing | fixed 4142f064b7d (hand re-test) |
| T1·chat | not rated | worse | Typing into a read-only Visual lands in the chat box | covered by T7·F1 (Visual no longer turns read-only on a conflict or failed save); re-test |
| T1·focus | not rated | new | Source loses the cursor after a clean outside edit; the next words go to the chat box | fixed 4142f064b7d (hand re-test) |
| T1·lost history | not rated | worse | Undo history is gone after an outside edit of a clean file | kept: history ends at an outside edit; list in PR |
| T2·F16 | minor | new | The status bar says "MacroField" | fixed e6373af9264 (no test: label only) |
| T3·F12c | minor | new | Triple-click on a selected paragraph clears the selection | fixed 165608292e6 (builder K); hand re-test |
| T4·F9 | minor | new | A subscript typed in `\vect{v}` goes inside the macro | fixed 72f4cf497c8 (builder M: a script typed after \vect{v} is saved outside it); hand re-test |
| T6·F11 | minor | new | An amber warning shows on every burst of typing | fixed f1e0d26515b (tests pending) |
| T6·F12 | minor | new | Accepting a suggestion fails on the first word after `\item` | removed 15525926d96 |
| T6·F13 | minor | new | An undone suggestion still says "accepted" | removed 15525926d96 |
| T6·F14 | minor | new | Escape in Edit LaTeX drops a changed draft | kept: Escape is Cancel, as in every field; for Astra |
| T6·F15 | minor | new | "Local preview" of a labelled equation shows source | fixed 714d4da51ae (no test) |
| T6·F19 | minor | worse | Outline drops math from titles; arrows move whole sections | titles fixed df40f8840df (no test); arrows removed 999f1e0c30c |
| T7·F17 | minor | new | A 1.15 MB paper never opens in Visual | removal R5 (Windows builder); check the refusal message |
| T7·F18 | minor | new | Markdown: "This file couldn't be refreshed" stays after the other program has finished | fixed 81bbd4f9976 (tests pending) |
| T7·F19 | minor | new | One damaged recovery entry makes "Discard" do nothing | fixed 03ecd0a1529 (tests pending) |

## C compare with main first

| Fault | Sev | Origin | What the author sees | Status |
|---|---|---|---|---|
| T2·F10 | major | undecided | The title is drawn over the contents list in a report | open |
| T4·F6 | major | undecided | Adding a second limit is refused until more is typed | fixed 72f4cf497c8 (builder M); on the ready branch; hand re-test |
| T5·F4 | major | undecided | A ViT formula edit is refused but stays on screen | open |
| T8·F2 | major | undecided | Captions, figures and headings are drawn over each other on opening | open |
| T8·F5 | major | undecided | The title is drawn over the contents list | open |
| T9·F14 | major | undecided | Saving stops for 12 to 13 seconds | open |
| T5·open | not rated | undecided | A sentence added in ViT never reached the disk | open |
| T2·F11 | minor | undecided | Text beside a block is drawn in the wrong place | open |
| T3·F12h | minor | undecided | The table caption overlapped the next paragraph once | open |
| T4·F11 | minor | undecided | A click on a formula's last pixel puts the caret at the start | open |
| T5·F10 | minor | undecided | Making a word bold adds a space | open |
| T5·F7 | minor | undecided | The caret jumps between columns while typing | open |
| T5·F9 | minor | undecided | Clipped table and overlapping citations | open |
| T6·F17 | minor | undecided | Space above equations shrinks after an edit | open |
| T6·F18 | minor | undecided | Visual does not match the PDF (indents, tables, page count) | open |
| T7·F14 | minor | undecided | Hiding the panel right after typing leaves the words unsaved while it is hidden | open |
| T8·F12 | minor | undecided | Bold over text and a formula writes three commands | open |
| T8·F8 | minor | undecided | The caret jumps between columns while typing | open |
| T8·F9 | minor | undecided | Citation boxes run out of the column | open |
| T9·F20 | minor | undecided | A first click at a formula's right edge puts the caret at the start | open |

## D on main: fix if small and certain, else list in PR

| Fault | Sev | Origin | What the author sees | Status |
|---|---|---|---|---|
| T3·F7 | major | main | Copied cells cannot be pasted into a cell range | open |
| T3·F9 | major | main | Cut and copied text is refused in ordinary places | open |
| T4·F4 | major | main | No key leaves a formula that holds a refused edit | open |
| T5·F1 | major | main | The reference list becomes hundreds of blank pages | fixed (hand re-test on the GPT-4 paper) |
| T5·F3 | major | main | Much of a real paper is raw source | open |
| T5·F5 | major | main | Numbers and titles are missing without a notice | open |
| T6·F3 | major | main | Cmd+S in the Edit LaTeX box sends typing to the chat | fixed (hand re-test, no automated test) |
| T6·F7 | major | main | Switching modes loses the place | open |
| T6·F8 | major | main | The table footer overlaps itself | fixed d036c39fac6 (builder K: the footer's fields keep their width at 480 to 540 px); hand re-test |
| T6·F9 | major | main | A PDF build fails with "sources changed" though nothing changed | on main; draft PR #1675 parked: Astra found two stale-publication gaps (hard links, inputs outside the workspace); list in the LaTeX PR as a known main fault |
| T7·F16 | major | main | Markdown: another program rewrites the line being typed, and saving stops for good without a word | open |
| T7·F6 | major | main | "Use recovered" removes the outside edit | open |
| T8·F3 | major | main | Arrow keys cannot pass a formula in Hebrew text | fixed (hand re-test in a Hebrew paper) |
| T8·F4 | major | main | PDF and EPS figures are never shown | open |
| T9·F5 | major | main | A row added between two rows is never saved | open |
| T9·F7 | major | main | Rows & columns is locked for most real alignments | open |
| T9·F8 | major | main | Undo inside a fraction leaves the caret outside it | open |
| T9·F9 | major | main | Undo from the text does not remove a refused edit | open |
| T1·Use recovered | not rated | main | "Use recovered" drops the outside edit | open |
| T1·crash | not rated | main | Undo after Enter crashes the editor in a paper with a labelled theorem | fixed 8302fca7462 (same as T7·F2) |
| T1·failed save | not rated | main | Visual is read-only while a save fails | fixed b571216ef9a (same as T7·F3) |
| T1·hard close | not rated | main | Closing within about 50 ms of the last key loses Visual typing | open |
| T1·read-only file | not rated | main | A read-only (0444) file is overwritten without a word | open |
| T2·F12 | minor | main | Cmd+Opt+0 cannot turn a heading into a paragraph | open |
| T2·F13, T1·s19 | minor | main | One unknown command turns its whole paragraph into source | open |
| T2·F14 | minor | main | Small source changes the author did not make (indent, added amsmath) | open |
| T2·F15 | minor | main | Bold in the document title is shown as code | open |
| T3·F11 | minor | main | A Windows-style paste puts CRLF in an LF file | fixed (hand re-test) |
| T3·F12a, T4·F10 | minor | main | Typed `$x^2$` or `\textbf{}` becomes literal text | open |
| T3·F12b | minor | main | Space accepts the first menu suggestion after `\b` | open |
| T3·F12d | minor | main | Enter at the start or middle of a heading does nothing | open |
| T3·F12e | minor | main | Cmd+A selects one block first; typing over everything is refused | open |
| T3·F12f | minor | main | Tab in a paragraph jumps to the title | open |
| T3·F12g | minor | main | Pasting across paragraphs does not join the ends | open |
| T4·F8 | minor | main | `\max` is written as `\operatorname*{\mathrm{max}}` | open |
| T5·F8, T6·F16 | minor | main | The page box shows one page too few | open |
| T6·F20 | minor | main | The footer says "FigureLayout", or "Section" for a table | "FigureLayout" fixed; "Section" for a table not found: re-test |
| T6·F21 | minor | main | The zoom tooltip promises keys that do nothing in text | open |
| T6·F22 | minor | main | "Ask in chat" appears far from the selected words | open |
| T7·F10 | minor | main | After reopening, saved text is announced as unsaved | open |
| T7·F11 | minor | main | A read-only file is overwritten without a word | open |
| T7·F15 | minor | main | File deleted or renamed with unsaved words: no "Save a copy", and saving does not resume | open |
| T7·F20 | minor | main | A chapter's saved text is announced as unsaved in its own tab | open |
| T7·F9 | minor | main | A crash or forced quit loses the last moments of typing in Visual | open |
| T8·F10 | minor | main | A broken file shows as source with no explanation | open |
| T8·F11 | minor | main | Renaming a figure's label leaves its `\ref` pointing at nothing | open |
| T8·F13 | minor | main | A new list item takes the next item's tab, so a line the author did not touch loses its indent | open |
| T8·F14 | minor | main | A Hebrew table shows a full grid and mirrored columns | open |
| T8·F15 | minor | main | `\ref{…}` in a footnote and `\alpha` in the contents list show as raw commands | open |
| T9·F15 | minor | main | `\widehat{xyz}` has a small hat; `\dv` and an empty `\vv{}` are red | open |
| T9·F16 | minor | main | `\SI`, `\qty` and theorems declared inside a group show as source | open |
| T9·F17 | minor | main | Inline to display and back splits the sentence into three paragraphs | open |
| T9·F18 | minor | main | Typed `(b)` becomes `\left(b\right)` | open |
| T9·F19 | minor | main | Typed `\max` becomes `\operatorname*{\mathrm{max}}` | open |
| T9·F21 | minor | main | Copy drops the macro, label or comment; pasting `\frac{a}{b}` in text does nothing | open |
| T9·F22 | minor | main | Small keyboard and spelling points | open |
