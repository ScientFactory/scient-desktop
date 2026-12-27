# T3 keys-selection-clipboard: stress-test record
Tester Claude Opus 5.6, 2026-12-25. Combined tree, local merge 255da258268. `scient.compiler=off`; `scient.live`, `scient.scienttex` and `scient.compactMath` unset. Headless Chromium on macOS, one window at a time, light and dark.

Fixtures: `fixtures/T3/main/` (project `T3-main`; `text.tex` is mine, the rest are copies). Originals: `fixtures/T3/pristine/`. The file each scenario left on disk: `fixtures/T3/results/<id>.tex`. Screenshots: `shots/T3/`. Scripts: `test-kit/T3/`.

Method: between scenarios I restored the file on disk and waited for Visual to show it, so most scenarios share a window with earlier ones. The faults below were repeated, several in a new window.

## Summary
68 scenarios: 42 pass, 20 fail, 6 partial, 0 blocked.

Faults, worst first:
1. F1 blocker: Escape from an equation, then a letter, replaces the equation.
2. F2 major: after a cell range is selected, a click elsewhere leaves the whole table selected. A following Shift+Cmd+Down and Backspace deleted the table and everything after it.
3. F3 major: typing after Enter at the end of a labelled heading is refused.
4. F4 major: pasted text holding a backslash and `%` goes in raw; the rest of the text vanishes from the page and the PDF.
5. F5 major: a letter typed after pasting an equation goes into the equation.
6. F6 major: copying a paragraph with the list after it drops the list.
7. F7 major: copied cells, and spreadsheet-style cells, cannot be pasted into a cell range.
8. F8 major: one Backspace or Delete beside a table or equation deletes all of it.
9. F9 major: a cut paragraph cannot be pasted back where it was, and list copies are refused in ordinary text.
10. F10 major: double-click and drag does not extend by words.
11. F11 minor: CRLF paste puts CRLF bytes in an LF file.
12. F12 minor: smaller faults, listed together.

Review findings:

| Finding | Result |
|---|---|
| C1 B1, equation replaced after Escape | Confirmed when a figure or another equation follows. Refuted when a list follows: the letter is refused with a notice |
| C1 B1, table replaced after Escape, Enter or arrow | Partly refuted: the table is selected, but a letter is refused. Delete does remove the table |
| C1 M3 / C2 M1, cell-range paste refused | Confirmed. Tab-separated text alone works |
| C1 M4, double-click drag | Confirmed |
| C2 M2, pasted equation stays selected | Confirmed at a paragraph's end and on an empty line. Mid-word is correct |
| C2 M3, CRLF bytes in an LF file | Confirmed with a CRLF clipboard set by script. That Windows supplies one was not tested |
| C2 M4, Cmd+Up/Down leaves a cell or caption | Refuted on macOS: the caret stays inside |
| C2 M5, #1600 drag fix | Drops work: 4 of 4 clean moves |

Not tested: Windows and Linux keys and clipboards; drag from other apps or between two editors; Excel, Sheets and Word themselves (I used an HTML + text clipboard of the same shape); a real input method (I used Chromium's composition commands); toolbar formatting buttons (my script did not find Bold, because it sits inside the Text menu); drops into an undrawn page or a second column; `main` alone, so I cannot say which faults #1592 introduced.

## Faults

### F1. Escape from an equation, then a letter, replaces the equation   Severity: blocker
Steps: `structure.tex`, click `d = e + f` (a figure follows), Escape, type `T`.
Expected: the letter starts new text after the equation. Observed: the equation is gone from page and file, with no notice.
Before `\[ d = e + f \]`, after `T`. The same for `g = h + i` (an equation follows) and `j = k + l` (a display follows). Editing the equation first and then typing `Then text` also replaces it.
- Escape twice: same. Escape then Backspace: equation deleted. Escape, Enter or arrow, then a letter: correct, text goes on a new line.
- Followed by a list: the letter is refused with a notice and the equation stays.
- Followed by a table: Escape selects the table. A letter is refused; Delete removes the whole table (tried once).
- One Undo restores the file byte for byte.

Reproduced: 8 times over three equations. Screenshots: `f-fig-before.png`, `f-fig-after.png`, `f-table-after.png`.
Cause: `LatexVisualEditor.tsx:1184-1187` leaves the equation itself selected. Shipped build: no development-only check at that point, so probably the same.

### F2. A click after selecting table cells leaves the whole table selected   Severity: major
Steps: `text.tex`, drag from `Bob` to `2.0`, then click in a paragraph.
Expected: a caret where I clicked. Observed: the selection runs from the end of the paragraph above the table into its caption. A letter or Backspace is refused. Shift+Cmd+Down then Backspace deleted the table, the paragraph after it, the equation and the last two paragraphs; only two comment lines remained.
- 11 of 12 such clicks failed in `text.tex`, with fast and slow clicks, above and below the table, in light and dark. A click far above on `charlie` worked once.
- In `structure.tex` the first click gave a caret, but at the paragraph's start instead of character 12.
- A second click works. Escape before clicking also works.

Reproduced: selection 11 times, the large deletion twice. Screenshot: `r-type.png`. Cause not found. Shipped build: unknown.

### F3. Text cannot be typed after Enter at the end of a labelled heading   Severity: major
Steps: caret at the end of `\section{Second heading}\label{sec:two}`, Enter, type.
Expected: a new paragraph under the heading. Observed: an empty line appears, then every letter is refused with "This edit is unavailable in Visual. Edit this part in Source."
The file is unchanged. The same steps work under a heading with no label, in `text.tex` and in the UMAP paper. Enter at the start of the paragraph below, then ArrowUp, also works.
Reproduced: 4 times, fast and slow typing, light and dark. Screenshot: `y-h-typed.png`. Cause not found. Shipped build: unknown.

### F4. Pasted text with a backslash and % loses its ending   Severity: major
Steps: caret at a paragraph's end, paste the plain text ` the 5% level of C:\data and more`.
Expected: `5\% level of C:\textbackslash{}data and more`, or a refusal. Observed: written raw as `the 5% level of C:\data and more`. The page shows only "the 5", with no notice. LaTeX reads the rest as a comment.
A longer sample, ` 50% of A&B a_b #1 {x} a\b ~ ^ <>`, did the same; its PDF builds without error and prints "text. 50".
- Other text with a backslash is refused: ` see C:\temp\data_1 50% & more`, ` match \d+ 5% of a_b`, ` a\b 100% sure`.
- The longer sample was refused when pasted in the middle of the paragraph.
- Without a backslash, `%`, `&`, `_`, `#`, `{}`, `~`, `^` and `$5` are all escaped correctly.

Reproduced: 3 times with two texts. Screenshot: `l-spec2.png`. Cause: `latexClipboard.ts:154-165` treats any text with a backslash as LaTeX. Shipped build: no development-only check in that function.

### F5. Typing after pasting an equation goes into the equation   Severity: major
Steps: caret at a paragraph's end, or on an empty line, paste `\begin{equation}…z = 1…\end{equation}`, type `abc`.
Expected: `abc` after the equation. Observed: `z = 1abc` in the file. Pasted mid-word, `abc` goes after the equation as expected.
Reproduced: twice, once in each place. Screenshot: `p-eq-end.png`. Cause: `LatexVisualEditor.tsx`, the `insertContent` call near `:9789`. Shipped build: unknown.

### F6. Copying a paragraph and the list after it drops the list   Severity: major
Steps: select from "Hotel india" to the end of the third item, copy, paste on a new line.
Expected: paragraph and `itemize`. Observed: four plain paragraphs, no notice. The clipboard text already lacks the list. If the selection also reaches the paragraph after the list, the list is kept.
Reproduced: twice, by mouse and by Shift+arrows. Cause not found. Shipped build: unknown.

### F7. Copied cells cannot be pasted into a cell range   Severity: major
Steps: select 2×2 cells, copy, select another 2×2, paste.
Observed: "Paste a matching rectangle of plain text into unmerged cells, or edit the table in Source." The file is unchanged. Clipboard types were `text/plain, application/x-latex`. The same refusal with `text/plain, text/html`, the shape spreadsheets normally use. Tab-separated plain text works: `P & 7 & 0.1`, `Q & 8 & 0.2`.
Reproduced: once for each of the two clipboards. Screenshot: `t-copy-paste.png`. Cause: `LatexVisualEditor.tsx:3454` refuses any type other than `text/plain`. Shipped build: no development-only check there.

### F8. One Backspace or Delete removes a whole table or equation   Severity: major
Steps: caret at the start of the paragraph after a table, Backspace.
Expected: the first press selects the object, as many editors do. Observed: the whole `table` leaves the file at once, with no notice. The same for an equation, and for Delete at the end of the paragraph before.
Reproduced: 6 times (table 3, equation 3). Undo of this step was not tried separately. This may be intended; it is still easy to do by accident. Shipped build: unknown.

### F9. Cut and copied text is refused in ordinary places   Severity: major
All give "This edit is unavailable in Visual" and leave the file unchanged by the paste:
- Cut a whole paragraph under a heading or before one, then paste at once (3 times). Typing there is refused too. Pasting at another paragraph's end works, and so did cutting and pasting back the paper's last paragraph.
- Copy list items, paste at a paragraph's end or on a new line (twice). Pasting at the end of a list item works.
- Copy paragraph + list + paragraph, paste at a paragraph's end (twice). On a new line it works.
- Paste two paragraphs of LaTeX where the first has a line break inside it: ` one⏎two⏎⏎three $x^2$⏎four` (once with LF, once with CRLF).

Cause not found. Shipped build: unknown.

### F10. Double-click and drag does not extend the selection   Severity: major
Steps: double-click a word and keep dragging over later words. Observed: only the first word stays selected.
12 of 13 tries failed, left and right. The one success was the first try, just after a plain double-click on the same word.
Cause: `LatexVisualEditor.tsx:9514-9542` handles the press itself. Shipped build: no development-only check there.

### F11. CRLF paste puts CRLF bytes in an LF file   Severity: minor
Pasting an equation with CRLF line ends wrote 4 CR bytes; one line of prose with a formula wrote 1. Plain prose was converted correctly. Reproduced: twice.

### F12. Smaller faults   Severity: minor
- Typed LaTeX is escaped: `\textbf{bold}` becomes `\textbackslash{}textbf\{bold\}` and `$x^2$` becomes `\$x\textasciicircum{}2\$`. Pasting the same text works. This may be intended.
- Typing `a\b c`: the space accepts the first menu suggestion, so the text becomes `a\(\bmod c\)` and typing continues in a formula (twice). Screenshot: `s-bs-menu.png`.
- Triple-click on a paragraph that is already selected clears the selection (twice).
- Enter at the start or middle of a heading does nothing, with no notice (once each).
- Cmd+A selects only the current block. A second Cmd+A selects everything, but typing over that is refused (once).
- Tab in a paragraph moves the caret to the paper's title (once).
- Pasting across paragraphs does not join the ends to the text around the caret; it makes separate paragraphs (twice).
- The Table caption overlapped the next paragraph after the panel went from narrow to maximized (two screenshots, `t-range.png`, `t-copy-paste.png`). A later toggle of the panel did not reproduce it.

## Scenarios
Evidence names are files in `fixtures/T3/results/` unless marked png.

| # | Scenario | Verdict | Evidence |
|---|---|---|---|
| 1 | Escape, letter; figure follows | Fail F1 | f-fig |
| 2 | Escape, letter; equation follows | Fail F1 | f-eq |
| 3 | Escape, letter; list follows | Partial: refused | e-list |
| 4 | Escape, letter; table follows | Partial: refused | f-table |
| 5 | Escape twice, letter | Fail F1 | g-fig-esc2 |
| 6 | Escape, Enter, letter | Pass | f-fig-ent |
| 7 | Escape, Backspace | Pass: selected equation deleted | f-fig-bs |
| 8 | Escape, Delete; table follows | Fail F1 | f-table-del |
| 9 | Arrow right, left or down out of an equation, letter | Pass | g-fig-right, g-eq-left, g-fig-down |
| 10 | Enter, Tab or arrow right into a following table, letter | Partial: refused | f-table-ent, g-table-tab |
| 11 | Edit an equation, Escape, type; Undo | Fail F1; Undo exact | u-edit |
| 12 | Click away from an equation, type | Pass | u-away |
| 13 | Copy cells, paste on cells | Fail F7 | t-cells |
| 14 | Tab-separated text on cells | Pass | t-tsv |
| 15 | HTML + text on cells | Fail F7 | t-html |
| 16 | Plain text in one cell | Pass, escaped | t-one |
| 17 | Tab-separated text with the caret in one cell | Partial: refused with a notice | t-tsv-one |
| 18 | Double-click a word | Pass | output only |
| 19 | Double-click and drag | Fail F10 | output only |
| 20 | Triple-click a paragraph, type | Pass | m-triple |
| 21 | Shift+click, also across a formula | Pass | m-shiftclick |
| 22 | Shift+arrows across a formula | Pass | k-formula |
| 23 | Shift+arrows across a paragraph end | Pass | k-para |
| 24 | Shift+Down across a list, Backspace | Pass | k-down |
| 25 | Shift+Down in a cell | Pass: extends the cell range | k-out.png |
| 26 | Click after a cell range | Fail F2 | r-type |
| 27 | Escape after a cell range | Pass | output only |
| 28 | Mouse drag across paragraphs, list, table, equation | Pass | output only |
| 29 | Paste an equation at a paragraph's end, type | Fail F5 | p-eq-end |
| 30 | The same on an empty line | Fail F5 | p-eq-empty |
| 31 | The same mid-word | Pass | p-eq-mid |
| 32 | CRLF equation in an LF file | Fail F11 | p-crlf-eq |
| 33 | CRLF plain prose in an LF file | Pass | p-crlf-plain |
| 34 | Two LaTeX paragraphs with an inner line break | Fail F9 | p-lf-mix |
| 35 | Cmd+Up / Cmd+Down in the body | Pass | h-body-up, h-body-down |
| 36 | Cmd+Up / Down, Ctrl+End in a cell | Pass: stays in the cell | h-cell-down |
| 37 | Cmd+Up / Down, Ctrl+End in a caption | Pass: stays in the caption | h-cap-down, h-cap-up |
| 38 | Drag a word to another paragraph | Pass | g-plain |
| 39 | Drag a range with bold and a formula | Pass | g-formula |
| 40 | Drag into a list item | Pass | g-list |
| 41 | Drag within a paragraph | Pass | g-same |
| 42 | Drag a cell's text to a paragraph | Partial: nothing moved, no notice (once) | cell-drag |
| 43 | Copy a paragraph with bold, formula, citation, reference; paste | Pass, identical LaTeX | i-round |
| 44 | Visual to Source, and Source to Visual | Pass | i-v2s, i-s2v |
| 45 | Paste `\textbf`, `$a^2$`, `itemize` | Pass | l-bf, l-math, l-item |
| 46 | Paste special characters, no backslash | Pass | n1 |
| 47 | Paste text with a backslash and % | Fail F4 | l-spec, l-spec3 |
| 48 | Paste HTML with bold and a list; an HTML table | Pass | l-rich, l-table |
| 49 | Paste 19,869 characters | Pass: shown in 0.2 s, on disk in 0.9 s | cc-20k |
| 50 | Copy list items into ordinary text | Fail F9 | i-list3 |
| 51 | Copy a paragraph and its list | Fail F6 | i-listall2 |
| 52 | Copy paragraph + equation + paragraph | Pass; label becomes `eq:main-copy` | i-eqp |
| 53 | Cut a paragraph, paste at once | Fail F9 | y-cutpaste |
| 54 | Cut across blocks, Undo | Pass, byte-identical | cp-cross |
| 55 | Type special characters in text, a cell, a caption | Pass, escaped | s-spec, t-cellspec, t-capspec |
| 56 | Type accents, Hebrew, emoji, non-breaking space | Pass in the source. The PDF builds, but its font lacks the Hebrew letters | s-uni |
| 57 | Type 100 characters with no delay | Pass | shown in z-state.png |
| 58 | Type LaTeX commands | Partial F12 | t-bf, t-math |
| 59 | Enter at the end of an unlabelled heading | Pass | x-h1 |
| 60 | Enter at the end of a labelled heading | Fail F3 | x-h2 |
| 61 | Enter in list items; Tab and Shift+Tab in lists | Pass | w-li-mid, w-tab-li |
| 62 | Tab, Shift+Tab and Enter in cells; Tab in the last cell adds a row | Pass | w-tab-last |
| 63 | Backspace joins a paragraph to a heading or list | Pass | w-bs-h, w-bs-list |
| 64 | Backspace or Delete beside a table or equation | Fail F8 | x-bs-tab, x-del-eq |
| 65 | Type beside comments | Pass: comments kept | w-comment-end |
| 66 | Cmd+A twice, type | Fail F12 | y-all.png |
| 67 | Hebrew: arrows, word selection, double-click, across a formula | Pass | he-word, he-math |
| 68 | UMAP paper: type mid-paper, at the start and the end, Undo | Pass, byte-identical after each Undo | umap-end.png |

Composition in a paragraph and a cell also worked: nothing was written while composing, then `日本` (cc-ime, cc-ime-cell).

## Look and feel
- Speed on the UMAP paper (68 pages): ready in 7.1 s, a letter on screen in 0.1 s and on disk in 0.9 s. The machine was heavily loaded, so treat these as upper estimates.
- The refusal notice never says what was wrong or what would work. It is the same sentence for a labelled heading, a pasted path and a list.
- The "Ask in chat" button covers selected cells (`t-range.png`) and the start of the refusal notice (`y-all.png`).
- With the caret in a cell or caption, the bar at the bottom still named the last place in the body, for example "Heading 1".
- The UMAP bibliography ran over the page number and across the page break (`umap-end.png`). Text typed at the very end appeared on top of it; in the file it went inside the `{}` after `\bibliography{references}`.
- Dark mode: the frame is dark and the page stays white. I saw no clipped controls there.
- One HTTP 500 made the editor show "Retry opening document" during the shared load. It recovered; I did not look for the cause.
- "Unsaved work needs review" appeared once, after I restored the file from outside while an equation edit was pending. I count that as caused by my method.
- React logged "flushSync was called from inside a lifecycle method" many times. I linked no visible fault to it.
