# T8 languages-files-layout: stress-test record
Tester: Claude Opus 5.6, 2026-12-25. App: combined tree, local merge 255da258268. `scient.compiler=off`, other flags unset, headless Chromium 1500 x 950, one window at a time, panel mostly maximized (146 %).
Fixtures: `fixtures/T8/` (projects T8-main, -edge, -multi, -vit, -umap, -atlas, -big; originals in `fixtures/T8/pristine`). Scripts: `test-kit/T8/`, logs in `test-kit/T8/out/`. Screenshots: `test-record/shots/T8/`.

## Summary
53 scenarios: 37 pass, 12 fail, 4 partial, 0 blocked. 15 faults: 1 blocker, 6 major, 8 minor.

What is written to disk was right in almost every edit: Hebrew, Windows and mixed line endings, tabs, missing final newline, chapters, and undo back to the same bytes. The one bad write is F1. The other main faults are in what is shown and in moving the caret.

**Faults, worst first**
1. F1 (blocker) Math > Display math writes LaTeX that does not build.
2. F2 (major) On opening, a figure or paragraph is drawn over the figure or caption before it.
3. F3 (major) In Hebrew text the arrow keys cannot get past an inline formula.
4. F4 (major) PDF and EPS figures never show; they look the same as a missing file.
5. F5 (major) The report title is drawn over the contents list.
6. F6 (major) A 1.7 MB file freezes the app for over 20 s, needs 65 s in Visual, and takes about 3 s per key in Source.
7. F7 (major) Writing checks knows nine English words and reports nothing wrong in faulty text.
8. F8 to F15 (minor): see below.

**Earlier observations**
- Confirmed: T2·F10 (title over contents, F5), T3·F12h (caption overlap; it happens on every opening, F2), T5·F7 (caret between columns, F8), T5·F9 (citations run over the column edge), T6·F10 (Cmd+Right at a paragraph's end leaves the paragraph), T6·F22 ("Ask in chat" far from the selection).
- Refuted: T5·F10 (bold adds a space). UMAP has two spaces before "provide" in the original; bold adds only `\textbf{}`, in 2 files.
- Not reproduced: T5·F4 (ViT formula refused): `+9` was saved both as the only edit and after two other edits in that paragraph. T5's run had more edits before it, so a longer sequence may still matter. T6·F17 (space above equations shrinks): no change after 3 edits in 2 small files.
- Answered: T5's open question. The added ViT sentence reached the page and the disk, and deleting it worked, 2 of 2. This points to T5's script, not the app.
- Differs from T6 scenario 42: my preamble-only file showed no notice (F10).

**Review findings**
- E-M3 (line wraps early): not seen in 57 characters typed across a line end; the caret moved down once and stayed.
- E-M4 (TikZ sketch not labelled): not seen. Both of my drawings were shown as LaTeX source, not as a sketch.
- G-M1 (nothing shown until all is ready): consistent with F6. G-M2 (never finishes): the 1.7 MB file did finish.
- The other findings of E and G were not tested.

**Not tested**
- `huge.tex`: 9,034,738 bytes, so not under the 9 MB limit.
- Notices for files over the size limit, for the same reason.
- An EPS figure in a built PDF: tectonic cannot include this EPS.
- A Hebrew caption typed in Visual: every click landed in the heading over it (F2) or missed.
- `main` and a shipped build were not run. "Also on main" below means I read the same code there.
- Windows and Linux.

## Faults

### F1. A display equation from the Math menu breaks the build   Severity: blocker
Steps: caret at the end of a paragraph, Math > Display math, type `z+1`.
Expected: `\[`, `z+1`, `\]`. Observed: a blank line stays inside the formula. Visual shows it correctly and the status is Saved.
Before: `Closing paragraph here.` After, exact: `Closing paragraph here.\n\n\[\n\nz+1\]\n`.
PDF: "This document did not build. crlf2.tex:30 Missing $ inserted".
Reproduced: 6 of 6, in LF and CRLF files, mid-document and at the end, typing at once or after a pause. The build itself was run once. Screenshots `b02-crlf2.tex.png`, `b02-pdf.png`.
Not affected: `Alt+=` (it makes inline math) and Aligned equations.
Cause: the empty equation is saved as `\[\n\n\]`. `patchRow` (`latexMathNumbering.ts:244`) then counts both line breaks as leading space and puts the formula after them. `patchRow` is the same on `main`, so it is probably there too. Shipped build: same.

### F2. Things are drawn over each other when a paper opens   Severity: major
| File | What overlaps | Amount |
|---|---|---|
| `structure.tex` | caption "Table 1: A table." printed on top of the next paragraph; neither can be read | 24 px at 146 %, 10 px at 60 % |
| `fig.tex`, `fig3.tex` | figure 2 covers the lower part of figure 1 and hides its caption | 198 px at 146 % |
| `hebrew-long.tex` | next heading on the same line as the table caption | 17 px at 146 % |

It does not settle by itself (watched up to 9 s). A click or a resize does not fix the figures. An edit fixes the figures and the Hebrew table, but not `structure.tex`.
Harm beyond looks: in the Hebrew file the heading's box covers the caption, so clicking the caption and typing changed the heading: `\section{סיכום}` became `\section{סיכום טובה (א) x}`.
Reproduced: every opening, 3 files, light and dark. Screenshots `d05-dark-3.png`, `d01-fig.tex-1.png`, `d02-default.png`, `a08-cap.png`. Cause not found; it looks as if the page is laid out before captions and stand-in boxes reach their final height. Shipped build: unknown.

### F3. Arrow keys cannot pass a formula in Hebrew text   Severity: major
Steps: caret before `$E=mc^2$` in a Hebrew sentence, press Left repeatedly. Expected: through the formula and out at its left side. Observed: through the formula, then out again on the **right**, where it started, then back in, without end. Right from the other side does the same. Option+Left stays in the formula.
Shift+Left and the mouse do pass it. English text is fine in both directions.
Source: unchanged. Reproduced: 6 of 6 passes, 2 files, both directions.
Cause: `LatexMathField.tsx:1305` turns the key's direction into before or after in the text without allowing for right-to-left. Same code on `main`. Shipped build: same.

### F4. PDF and EPS figures are never shown   Severity: major
Steps: open `fig.tex`. Observed: `pic.pdf` (valid), `pic.eps` and a missing file all show the same dashed, square box. It contains only the caption text; nothing says "missing" or "cannot be previewed". After a successful build the PDF view shows the figure, and Visual still shows the box, in a different shape from the real figure.
PDF is the usual figure format in LaTeX, so many papers will show no figures. PNG works.
Reproduced: 3 files. Screenshots `d04-visual.png`, `d04-pdf.png`, `d01-fig.tex-3.png`.
Cause: `LatexVisualEditor.tsx:3037` loads every figure as an ordinary image and falls back to a box at `:3062`. The same box is on `main`. Shipped build: same.

### F5. The title is drawn over the contents list   Severity: major
`multi/main.tex`: "Multi-file thesis" stands between the heading "Contents" and its first entry. Still so after 8 s. Overlap 404 px. Reproduced: once here, and by T2. Screenshot `h01-main-9s.png`. Cause not found.

### F6. A large file nearly stops the app   Severity: major
`big1800k.tex` (1,734,513 bytes), opened in Visual by default:
- The app did not answer for about 22 s. Visual was ready after 65 s. Page memory 2.06 GB.
- In Source each key took 2.7 to 3.1 s; five keys took 14 s in another run. The text was saved exactly.
- Nothing warns the author or suggests Source. While loading, the status says "Visual has input that has not reached the project file", though nothing had been typed (2 runs).
Reproduced: 3 windows (each figure measured once or twice). Screenshot `g02-visual.png`. Shipped build: likely faster; this is a development build.

### F7. Writing checks misses almost everything   Severity: major
`checks.tex` contains "sentense", "mispelled", "the the", "He go", "Their is" and "txet". Result: "No more matches in supported text."
`latexWritingRules.ts` holds 9 English words, 7 Hebrew words and 8 phrases. The menu calls this "English · common errors". An author will take the answer to mean the text is clean.
For words it knows, Replace once writes exactly that change ("wich" to "which", "in order to" to "to") and undo restores the file. After each replacement it stops and must be started again. The language list is cut off at the bottom (T6 saw this too).
New in #1592. Reproduced: 1 file for the misses, 1 for the replacements. Screenshot `k02-found.png`. Shipped build: same.

### Minor faults
- **F8** ATLAS, two columns: while typing 160 characters the caret went to column 2, back to column 1, then to column 2 again, and was off the page view for a moment twice. Text saved exactly. 1 run; T5 saw it in 2. `m04-atlas.png`.
- **F9** Citation boxes with several keys run out of the column and off the page (ATLAS page 3). Lines before them are stretched. `m04-atlas.png`.
- **F10** Broken files give no explanation. An unclosed brace turns the rest of the paper into source, including `\end{document}`, without a notice. A preamble-only file shows two of its three lines; `\newcommand` is hidden. Typing there is refused with a message. `e01-unclosed-brace.tex.png`, `e01-preamble-only.tex.png`.
- **F11** Renaming a figure's label (`fig:one` to `fig:two`) leaves `\ref{fig:one}` pointing at nothing. No warning. Once.
- **F12** Bold over text and a formula writes three commands: `\textbf{…}\textbf{$E=mc^2$}\textbf{…}`. Correct, but untidy.
- **F13** A new list item takes the tab of the item after it, so a line the author did not touch loses its indent. Once; same kind as T2·F14.
- **F14** Hebrew table: Visual draws a full grid where the source has one `\hline`, and mirrors the left and right columns. The PDF shows neither. `a07-table.png`, `a08-pdf.png`.
- **F15** Raw commands in finished text: `\ref{weaknesses}` in a UMAP footnote, `\alpha` in a contents entry. `w01-blank-2.png`, `d05-1.png`.

## Scenarios
| # | Scenario | Verdict | Evidence |
|---|---|---|---|
| 1 | Hebrew layout: direction, headings, lists, numbers, brackets | pass | a02-max |
| 2 | Hebrew page on opening | fail F2 | a08-cap |
| 3 | Left and Right through Hebrew, English, numbers | pass, always the way pressed; at a direction change the caret jumps to the other end of the word | a03 |
| 4 | Left and Right through inline math | fail F3 | a04 |
| 5 | Cmd+Left/Right, Up, Down | pass. Home and End do not move the caret (they scroll) | a03 |
| 6 | Type Hebrew at start, middle, end of paragraph; heading; list | pass, exact | a05 |
| 7 | Type next to English, number, formula | pass, exact | a05, a06 |
| 8 | Type Hebrew in table cells, Tab to the next | pass | a07 |
| 9 | English and digits inside Hebrew | pass | a05 |
| 10 | Brackets, quotes, 50 %, hyphen | pass; braces and % escaped | a06 |
| 11 | Shift+arrows, Shift+Cmd, mouse drag; copy | pass: highlight and clipboard agree, math copied as `$E=mc^2$` | a07-sel2 |
| 12 | Double-click a Hebrew and an English word | pass | a07 |
| 13 | Backspace and Delete at a boundary | pass | a06 |
| 14 | Bold on and off on a Hebrew word | pass | a06 |
| 15 | Bold across text and formula | partial F12 | a06-bold |
| 16 | Undo 10 Hebrew edits | pass, same bytes | a06 |
| 17 | Hebrew PDF builds and matches | partial F14 | a08-pdf |
| 18 | CRLF, Visual: type, Enter, item, row, equation, paste, undo, redo | pass, no bare LF | b01 |
| 19 | CRLF, Source: the same, and pasting CRLF text | pass | b04 |
| 20 | CRLF UMAP: type, bold, undo | pass, 1,283 lines | c02 |
| 21 | Mixed endings, Source and Visual | pass: old lines unchanged; Visual gives new lines CRLF, Source copies the neighbour | b04 |
| 22 | Display math from the menu | fail F1 | b02 |
| 23 | Aligned equations; Alt+= | pass | b03 |
| 24 | Whitespace file: open only | pass, same hash | c01 |
| 25 | Whitespace file: all four modes and back, then 20 s idle | pass, same hash | c01, c03 |
| 26 | Whitespace file: 8 edits near and far, undo | pass; no final newline added | c01 |
| 27 | New item in a tab-indented list | fail F13 | c01 |
| 28 | PNG figure | pass | d04-visual |
| 29 | PDF, EPS, missing figure | fail F4 | d01, d04 |
| 30 | Figures on opening | fail F2 | d01, d02 |
| 31 | TikZ | pass: LaTeX source and an Edit LaTeX button; no picture | m02-tikz |
| 32 | Edit a caption, the width, a label | partial F11; each change exact | d03, m02 |
| 33 | Missing figure in a build | pass: "Unable to load picture or PDF file 'gone.png'" | d02-pdf |
| 34 | Dark mode | pass: the page stays white, stand-ins fit it | d01-…-dark-2 |
| 35 | Table caption and next paragraph | fail F2 | d05-dark-3 |
| 36 | Unclosed brace: type, repair in Source | partial F10; typing safe, Visual recovers without reopening | e01 |
| 37 | Unclosed environment: the same | pass | e01 |
| 38 | Preamble only | fail F10 | e01 |
| 39 | Empty file | pass; typing writes bare text | e01 |
| 40 | Chapter without a preamble, no main file | pass | e01 |
| 41 | Beamer: slide text, title, overlay item, build | pass | e02 |
| 42 | `.sty` and `.bib` | pass: plain source, edit and undo exact | e02 |
| 43 | 1.7 MB file | fail F6 | g01, g02, g03 |
| 44 | Chapter of `multi` opened alone | pass: the whole thesis is shown, `\norm` and chapter references resolve; citations show keys | h01-intro |
| 45 | Two tabs, main and chapter, typing in turn | pass, nothing lost or stale | h01 |
| 46 | ViT chapter opened alone, edited | pass, right file | n01 |
| 47 | Title over contents | fail F5 | h01-main-9s |
| 48 | ViT: add and delete a sentence | pass | v01 |
| 49 | ViT formula, two ways | pass | v01, v02 |
| 50 | ATLAS: typing at a column break | fail F8, F9 | m04 |
| 51 | Writing checks | fail F7 | k02, k03 |
| 52 | Markdown source view: type, save, undo, redo | pass, same bytes; no status shown in its header | k03 |
| 53 | Wheel scroll through UMAP, 68 pages in about 14 s | pass: no late or empty pages, page number follows; six near-empty views, the ones I looked at were page ends | w01 |

`nohead.tex` has a preamble (it is a paper without headings), so I wrote `nopre.tex` for scenario 40. I measured overlaps between top-level blocks only, so smaller ones may exist.

## Look and feel
- Small files opened within a few seconds, UMAP in 9 s. No console errors apart from a React `flushSync` warning in one run.
- "Rebuild required" stood beside a PDF that had just been built (Hebrew file, once).
- A `\paragraph` heading touches the line under it (`m02-tikz.png`).
- The bottom of many pages in UMAP is empty because the next block did not fit.

## Slips by the tester
- I ran T6's `d` script by mistake. It created one empty file, `test-kit/T6/run/tmp.js`. I stopped it and removed that file; nothing else in T6's folder changed.
- All my windows are closed and none of my processes is left. The Git tree is clean.
