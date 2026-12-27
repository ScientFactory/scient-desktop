# T2 structure-references: stress-test record

Claude Opus 5.6, 2026-12-25. Combined tree (local merge 255da258268), headless Chromium 1600×1000, light.
`scient.compiler=off`; `scient.live`, `scient.scienttex`, `scient.compactMath` unset.
Projects: `T2-main` (`fixtures/T2/main`), `T2-arxiv` (`fixtures/T2/arxiv`). Originals: `fixtures/T2/pristine`.
Reference PDFs were made with the installed `tectonic` in `fixtures/T2/build`. Scripts: `test-kit/T2`.

<!--SUMMARY-->

## Faults

### F1. Visual closes by itself while you edit, and undo is gone   Severity: blocker
**Steps.** Edit any file in Visual with ordinary pauses. No special action is needed.
**Expected.** The editor stays open. A failed background check is retried.
**Observed.** The page is replaced by "The environment failed to answer this request (scient_latex_build_failed). Retry opening document". Keys typed after that go nowhere. It does not recover by itself. Retry brings the page back, but Cmd+Z then does nothing.
**Source.** Edits already saved stay on disk. In `bnd3.tex` the joined paragraph could no longer be undone.
**Screenshots.** `07-Backspace-Afterlist.png`, `08-fail-state.png`, `08-after-retry.png`.
**Reproduced.** Four times in my first 25 minutes, after four different edits: joining a heading, joining paragraphs, moving a section, typing one letter (`bnd1`, `bnd3`, `mvC`, `mess1`). It depends on timing; the next 8 scenario runs had none.
**Cause.** After each save Visual asks the server to re-resolve the document. `LatexBuildService.ts:2150` fails that request when *any* file in the project was saved while it ran (server trace: "LaTeX sources changed while the document was compiling"). `useLatexDocumentResolution.ts` then stores `result: null`, so `LatexProjectVisualEditor.tsx:1320` removes the editor. The web catch and the server check are also on `main`, so this is probably not new in #1592. I did not run `main`.
**Shipped build.** Same code path, no development switch. Six testers were loading the server, which makes the window longer; an agent writing files in the project would do the same.

### F2. Citation numbers in Visual are wrong even after a successful build   Severity: major
**Steps.** `num/numA.tex`: `\newcommand{\mycite}[1]{\cite{#1}}`, text `\mycite{aa} … \cite{bb}`, style `unsrt`. `num/numB.tex`: two papers sharing a `crossref` parent, style `plain`. Build, return to Visual.
**Expected.** The numbers of the PDF, or a mark that they are a guess.
**Observed.**

| File | PDF | Visual before build | Visual after build |
|---|---|---|---|
| numA | `[1]` then `[2]`, two entries | `\mycite{aa}` then `[1]`, one entry | same as before |
| numB | `[4]`, `[1]`, `[2]`, four entries | `[3]`, `[1]`, `[2]`, three entries | same as before |
| numC (names) | Beethoven 4, Carter 2, Özer 3, Adams 1 | Beethoven 3, Carter 4, Özer 1, Adams 2 | not known: that build failed, see "Not tested" |

Nothing marks the numbers as provisional.
**Screenshot.** `19-compare.png` (PDF left, Visual right).
**Reproduced.** Two constructions, and before and after a build in each.
**Cause.** `latexCompiledBibliography.ts:98-110` drops the whole compiled list unless its keys equal the keys Visual counted.
**Shipped build.** Same.

### F3. No paragraph can be started after a heading that has a label   Severity: major
**Steps.** Caret at the end of a heading with `\label{…}`, press Enter, type.
**Expected.** A new paragraph under the heading, as happens for a heading without a label.
**Observed.** An empty line appears, every typed letter is refused and disappears, and a bar says "This edit is unavailable in Visual. Edit this part in Source." The file does not change.
**Reproduced.** Six headings in three files: label on the same line, on the next line, before a blank line, before a subsection, and before a comment. By click and by Cmd+Right.
**Screenshots.** `04-Labelhead.png`, `06-Alphahead.png`.
**Cause.** Not traced. **Shipped build.** Unknown.

### F4. Enter in a macro's title field writes LaTeX that does not compile (B-M1)   Severity: major
**Steps.** `\newcommand{\bannerface}[1]{\textbf{#1}}`, `\newcommand{\banner}[2]{{\bannerface{#1}\par}{#2\par}}`. Enter after "Bann" in the title.
**Source.** `\banner{Bannertitle word}{Bannersub word}` → `\banner{Bann⏎⏎Zertitle word}{Bannersub word}`.
**Observed.** Visual shows two clean bold lines. The build fails: "enter2.tex:18 Paragraph ended before \text@command was complete".
**Reproduced.** Two copies. **Screenshots.** `02-a-banner_title.png`, `05-pdf-enter2.tex.png`. **Shipped build.** Same as far as the code shows.

### F5. Two Enters in a table caption break the build   Severity: major
**Steps.** In a plain `table`, caret in the caption, Enter twice, type.
**Source.** `\caption{Captionword of table.}` → `\caption{Capt⏎⏎Zionword of table.}`.
**Observed.** Visual shows a two-paragraph caption. The build fails: "head2.tex:28 Paragraph ended before \addcontentsline was complete". One Enter writes a harmless single line break. The title field handles Enter correctly.
**Reproduced.** The double Enter once, with a failed build; the single Enter once in another file. **Screenshot.** `05-caption.png`. **Shipped build.** Unknown.

### F6. Backspace or Delete beside a table, equation or listing deletes all of it   Severity: major
**Steps.** Caret at the start of the paragraph after the block, press Backspace; or at the end of the paragraph before it, press Delete.
**Expected.** The first key selects the block, as it does for an unknown environment.
**Observed.** One key removes the whole unselected `table` (8 lines, with caption and label), `\[…\]` or `verbatim`. No message. Cmd+Z restores the exact source.
**Inconsistent.** An unknown environment is only selected. After a list, and after a figure shown as source, the key is refused with a message.
**Reproduced.** Both keys, three block kinds each. **Screenshots.** `07-Backspace-Aftertab.png`, `07-Delete-Afterfig.png`. **Shipped build.** Unknown.

### F7. Moving a section silently changes how other sections print (B-M2)   Severity: major
**Steps.** Document sidebar, arrow "Move Setone down", where Setone holds one setting.
**Observed.** Accepted without a message for `\renewcommand{\arraystretch}{2.5}`, `\setlength{\parindent}{3cm}` and `\small`. In the PDFs the table that follows loses its row spacing, its indent and its small type.
**Screenshot.** `10-pdf-compare.png` (three before/after pairs). **Reproduced.** Three settings, one run each. **Shipped build.** Same.
**Related.** The arrows are shown when the move can never work. A `\newcommand` anywhere in the body refuses every move in the document ("Cannot move this section safely"). From `latexSectionSwap.ts`, so do `\bibliography`, `\input`, `\include` and `\setcounter`, so most real papers would be refused (code reading for those four).

### F8. The citation dialog refuses keys LaTeX accepts (F2-2, F2-4)   Severity: major
**Observed.** Picking an entry whose key holds `&`, `$` or `^`, including the ADS key `2019A&A...629A..54U`, leaves **Insert citation** disabled with no reason. Typing the key says "Check for missing or duplicate keys.", which is not the cause. A key defined twice is disabled in the list and refused when typed.
**LaTeX check.** I compiled each key with BibTeX. `&`, `$`, `^`, `_`, `:`, `-`, `.`, `+`, `/`, `(`, `'`, `*` all work. `#`, `~`, `%` and a space do not, so refusing those is right.
**Not refused.** A key missing from the `.bib` (`missing2099`), which is right.
**Reproduced.** Picking and typing, two files. **Screenshot.** `17-cite-amp.png`. **Cause.** `LatexReferenceDialog.tsx:288-305`; `main` refused only `{ } \ %` and spaces. **Shipped build.** Same.

### F9. The cross-reference dialog calls valid labels missing (F2-3)   Severity: major
**Observed.** `\item\label{step:2}` and the prose label `res:sub-1.a` appear under "Missing or ambiguous targets", and **Insert** is disabled for them and for a label not written yet.
**Reproduced.** Two files. **Screenshot.** `17-ref-typed.png`. **Cause.** `LatexReferenceDialog.tsx:294-305`. **Shipped build.** Same.

### F10. The title is drawn on top of the contents list in a report   Severity: major
**Observed.** `multi/main.tex` (`report`, `\maketitle`, `\tableofcontents`): "Multi-file thesis" and "C. Tester" are printed between and over the lines of the contents.
**Screenshot.** `18-multi.png`. **Reproduced.** Once, about 5 s after opening. **Shipped build.** Unknown.

### F11. Text beside a block is drawn in the wrong place   Severity: minor
**Observed.** In `bnd3.tex` the paragraph after a table is drawn level with the table's caption. In `enter1.tex` the text of a `\paragraph{}` heading is drawn above and to the right of its heading.
**Screenshots.** `07-Backspace-Lastpara.png`/`j06.png`, `02-a-banner_title.png`. **Reproduced.** Two files.

### F12. Cmd+Opt+0 cannot turn a heading into a paragraph   Severity: minor
**Observed.** The shortcut shown in the menu is refused ("This edit is unavailable in Visual"). The menu item itself works. **Reproduced.** Four headings, two files.
**Cause.** Probably the shortcut runs the editor's plain paragraph command, while the menu first unwraps the heading (`LatexVisualEditor.tsx:11457`). Not proven.

### F13. One unknown command makes its whole paragraph uneditable source   Severity: minor
**Observed.** A paragraph with `\unknowncmd{arg}` turns into monospace source and refuses typing. Known macros, comments, extra spaces, `\noindent`, groups and `\\` do not cause this. **Reproduced.** Two files. **Screenshot.** `11-messy.png`.

### F14. Small source changes the author did not make   Severity: minor
- A new list item takes the next item's indentation: `  \item Itemtwo` becomes `\item Itemtwo`. Tab then writes the nested list without indentation.
- Inserting a reference to an equation adds `\usepackage{amsmath}` to the preamble. It is needed for `\eqref`, but nothing says so.

### F15. Formatting in the document title is shown as code   Severity: minor
`\title{Structure \textbf{stress} paper}` shows `\textbf{stress}` in grey, lower than the line. Same for `\emph`. Screenshot `01-tools.png`.

### F16. The status bar shows the internal name "MacroField"   Severity: minor
Seen with the caret in a macro's field. Screenshot `02-a-banner_title.png`.

## Scenarios
| # | Scenario | Verdict | Evidence |
|---|---|---|---|
| 1 | Enter in a bold or italic run | pass | splits into two `\textbf{}` / `\emph{}` paragraphs |
| 2 | Enter in a macro banner title and subtitle | fail | F4 |
| 3 | Enter in a `\newcommand*` argument | pass | kept as source; Enter adds a paragraph after it |
| 4 | Enter in title | pass | ignored, no change (author: not tested, my typing landed elsewhere) |
| 5 | Enter in a table cell and a bold cell | pass | moves to the next cell |
| 6 | Enter in a caption | fail | F5 |
| 7 | Enter at the end of an unlabelled heading | pass | new paragraph; a trailing `% comment` survives |
| 8 | Enter at the end of a labelled heading | fail | F3 |
| 9 | Enter inside a heading | partial | unlabelled: two headings; labelled: key ignored, no message |
| 10 | Move section with `\renewcommand`, `\setlength`, `\small` | fail | F7 |
| 11 | Move a plain section, then Cmd+Z | pass | exact move, exact undo |
| 12 | Backspace after list, figure, table, equation, verbatim, heading | fail | F6 |
| 13 | Delete before the same blocks | fail | F6 |
| 14 | Split and join paragraphs | pass | exact; `% comments` survive |
| 15 | Type beside comments, extra and trailing spaces, macros, groups | pass | 12 of 13 paragraph kinds, exact; the other is F13 |
| 16 | New list item, indent, outdent | partial | F14 |
| 17 | Bold on a selection; bold and unbold in a list item | pass | exact |
| 18 | Italic across two paragraphs, undo | pass | one `\emph{}` per paragraph, exact undo |
| 19 | Paragraph to section, undo | pass | exact |
| 20 | Heading level change | pass | exact |
| 21 | Heading to paragraph by shortcut / by menu | fail / pass | F12 |
| 22 | Edit a cell with `&` and `%` | pass | escaped; row comment survives |
| 23 | Insert row above and below, undo | pass | exact |
| 24 | Insert and delete a column | pass | column format updated, `\hline` and comment kept |
| 25 | Edit a caption with `&`, `%`, `_` | pass | escaped |
| 26 | Citation dialog, 15 keys picked and typed | fail | F8 |
| 27 | Duplicate key in the dialog | fail | F8 |
| 28 | Cross-reference dialog | fail | F9 |
| 29 | Insert two citations; insert an equation reference | pass | `\cite{kf_g6,kg:h7}`; see F14 for the reference |
| 30 | Citation numbers, macro and crossref | fail | F2 |
| 31 | Citation numbers with natbib, before a build | pass | shows keys, `[knuth1984]`, not guesses |
| 32 | Outline click | pass | jumps and puts the caret in the heading |
| 33 | Build with an error | pass | names file and line; Visual still opens |
| 34 | Multi-file outline and label list | pass | chapters, equation 2.1 and figure 3.1 listed |

<!--LATE-->

## Look and feel
- A PDF build of a short paper takes about 4.5 s. A file opens in 2 to 4 s once the window is up.
- Refused edits show a clear bar with **Open Source**, but it does not say what is wrong or why.
- Files added by another program do not appear in the files column until it is closed and reopened.
- Light mode only so far.
