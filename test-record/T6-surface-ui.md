# T6 surface-ui: stress-test record
Tester: Claude Opus 5.6, 2026-12-25. Combined tree (local merge 255da258268), headless Chromium on macOS, `scient.compiler=off`, other flags unset.
Fixtures: `fixtures/T6/{ui,um,edge}`, pristine copies in `fixtures/T6/pristine`. Shots: `test-record/shots/T6/`. Scripts: `test-kit/T6/`.

## Summary
49 scenarios: 26 pass, 14 fail, 6 partial, 3 blocked. 22 faults: 0 blocker, 10 major, 12 minor. No saved work was lost. The one wrong source change was F10 (typing landed in a formula; undoable text, but easy to miss). What gets lost is text typed in panels (F2, F4, F14).

**Faults, worst first**
1. F1 (major) Fit width makes body text 8 px in the default panel, 5 px in the narrowest, 3.8 px with the file list open.
2. F2 (major) Edit LaTeX: Apply is refused after an ordinary autosave; the draft can only be copied by hand.
3. F3 (major) Cmd+S in the Edit LaTeX box sends the next letters to the chat composer.
4. F4 (major) A review comment is refused after an autosave, and Cancel deletes its text.
5. F5 (major) Review comments lose their place after normal edits around them.
6. F6 (major) "Local suggestions" is a canned demo in every user's Document menu.
7. F7 (major) Switching modes loses the place and the caret.
8. F8 (major) The table footer's controls and position text overlap at the default window size.
9. F9 (major, also on `main`) Building the PDF fails with "sources changed" when any project in the app saves a file.
10. F10 (major, probably also on `main`) Cmd+Right at a paragraph's end jumps into the next equation; typing goes into the formula.
11. F11 (minor) Amber warning on every burst of typing.
12. F12 to F22 (minor): see below.

**Review findings** (here "F1-M1" means review F1, item M1; plain "F1" elsewhere is my fault list)
- Confirmed: F1-M1, M2, M3, M4 (= H-M6), M5, m1, m2, m8, m11, m13; H-M5 (the "roughly 5 px" figure is right).
- Partly: F1-M1's second trigger (a second formula straight after applying a first) applied normally the one time I ran it.
- Also seen: M2 needs the comment to be started before the autosave lands (about 0.5 s after typing). Started later, it saves.
- Not refuted: none of the claims I tested was wrong.
- Not tested: F1-M6, m3, m4, m5, m6, m7, m9, m10, m12 beyond opening the panel, m14, m15.

**Could not finish.** The Mac restarted at about 07:34 and the test app's server did not come back (last retry 07:44). I did not try to start it. Left undone:
- Two tabs in the panel, Writing checks on real errors, Markdown's source view, tooltips beyond the zoom button.
- A second run of F5 and of F10's equation case (one run each; the brief asks for two), and of F14.
- The Edit LaTeX panel in a short window (F1-m10), an outside edit during typing (m9), a pop-out window (m6), undo from Visual of a Source edit (M6).
- Object menus were opened by their footers only; I did not try each table or figure property.
- `main` was not run, so "also on `main`" rests on reading its code, and nothing here was checked in a shipped build.

## Faults

### F1. Fit width makes the paper unreadable   Severity: major
Steps: open a 10 pt article at 1500 × 950 with the default panel; then other widths. Expected: body text stays readable (the user guide still promises "never smaller than about 12 pixels").
Observed (font size × measured scale; nominal size 13.28 px):

| Situation | Panel | Zoom | Text shown |
|---|---|---|---|
| Default, window 1500 and 1300 | 540 | 60 % | **8.0 px** |
| Window 1100 | 480 | 53 % | 7.0 px |
| Window 900 | about 377 | 41 % | 5.4 px |
| Window 700, or divider dragged to its minimum | 360 | 38 % | **5.1 px** |
| File list open, window 1500 (the normal way to open a file) | 540 | 29 % | **3.8 px** |
| Document sidebar open (11 pt paper) | 540 | 39 % | 5.7 px |
| Maximized, window 1500 / 1100 / 900 / 700 | | 146 / 97 / 73 / 80 % | 19.4 / 12.9 / 9.6 / 10.6 px |

Only the maximized panel at 1100 px or more reaches 12 px. Split shows the PDF at 30 % (19 % at 700).
Reproduced: three files, by window width, by divider, by file list. Shots 01, 11, 12-*, 13-*. Source: unchanged. `main` was not run; that it kept 12 px is review H's reading.
Shipped build: same (no dev switch involved).

### F2. Edit LaTeX refuses Apply after an autosave (F1-M1)   Severity: major
Steps: type in a paragraph, click an equation at once, Edit LaTeX, wait about 2 s, change the source, Apply.
Expected: the change is applied. Observed: "The source or its owner changed. Copy this draft before reopening the current selection." Neither had changed. Apply never works again in that panel; Cancel or Escape discards the text.
Source: `F = m a` stayed `F = m a`; only the typed paragraph was saved. Control with nothing pending: applied.
Reproduced: 3 times. Shots 21, 22. Cause: `LatexVisualEditor.tsx:12933` binds the draft to the disk revision; checked at `:13161`. Shipped build: same.

### F3. Cmd+S in the Edit LaTeX box sends typing to the chat (F1-m8)   Severity: major
Steps: open Edit LaTeX, press Cmd+S, keep typing. Expected: focus stays. Observed: focus drops to the page body and the next letters appear in the chat composer ("ZZ", "q1", "q2"). A draft thread "ZZq1q2" then sits in the sidebar.
Source: unchanged. Reproduced: 3 times. Shot 24. Shipped build: probably same.

### F4. A comment is refused after an autosave; Cancel deletes it (F1-M2)   Severity: major
Steps: type, select a word at once, Add comment, write, Save to review. Observed: "The selected text or file changed. Compare again or reattach." The form has no way to do either. Cancel, then Add comment: the box is empty.
Source: unchanged. Reproduced: 3 times when started before the save landed; saved normally the once it was started after. Shot 32. Cause: `LatexLocalReview.tsx:155`, `latexReview.ts:91`. Shipped build: same.

### F5. Comments lose their place (F1-M3)   Severity: major
Steps: comment on paragraph 2, then edit paragraphs 1 and 3, then Locate. Observed: the same refusal. The list still shows the comment as "open" with no sign that it is detached. With an edit on one side only, Locate gives no error.
Also: the page never marks commented text; even a successful Locate shows no highlight; a saved comment cannot be edited (only Reply, Reattach, Resolve).
Storage: `localStorage` key `scient-local-review-v1:…`. Nothing in the `.tex` or the project folder. Comments survive a reload. Reproduced: once, plus the one-sided control. Shots 31, 33, 34. Shipped build: same.

### F6. "Local suggestions" is a demo (F1-M4, H-M6)   Severity: major
Document > Local suggestions, no developer flag. The panel calls itself "Private demo · No model or network". On "important role in data science" from the UMAP paper:
- Rewrite, Shorten, Translate to Hebrew, Translate to English: "No local example for this wording. Select another passage."
- Check notation: "Check definitions and indices for i, m, p, o, r, t, a, n, l, e, d, s, c."
- Draft theorem: "Draft theorem. important role in data science State the hypotheses and supply a proof before insertion."
- After eight results the ninth is refused: "Clear finished suggestions first."
- "in order to" to "to" is one of the few that works; accepting it wrote exactly that change.
Escape does not close the panel. Reproduced: 2 files. Shots 07, 09. Cause: `latexPrivateSuggestions.ts` `example()`. Shipped build: same.

### F7. Switching modes loses the place   Severity: major
Steps: caret in a known sentence deep in an 8-page paper, then switch. Expected: the same sentence in each mode. Observed:
- Source opens at line 1. PDF opens at page 1.
- Split: Source at the top, Visual on page 5, the sentence in neither.
- Back in Visual the scroll is kept (not after the full round trip through Split), but there is no caret: focus stays on the mode button and typing does nothing.
- In Split, scrolling or clicking a Source line does not move the PDF.
Reproduced: 5 switches, 4 sentences. Shots 53-modes, 54. Shipped build: probably same. Whether `main` does the same was not checked.

### F8. Table footer overlaps itself   Severity: major
Steps: click in a table cell at the default window size (panel 540). Observed: "Caption", "Label" and the label field are drawn over "Table · row 3, column 1 · 1 of 105 words" (31 and 51 px of overlap at 540; worse at 480). For a figure it starts at 480. The label field still takes clicks but cannot be read.
Reproduced: 3 times, two widths. Shots 90-rc-table, 91-footers. Shipped build: same.

### F9. PDF build fails with "sources changed" though nothing changed   Severity: major, also on `main`
Steps: edit, wait for Saved, open PDF. Observed: about half the builds failed with "LaTeX sources changed while the document was compiling. Rebuild after the edits settle." The old PDF stays, and the only sign is three icons without words.
Cause: `WorkspaceFileMutations.ts:1265` keeps one save counter for the whole app run, so a save in any project invalidates a running build (`LatexBuildService.ts:1735`, `:1884`). Six testers saving at once made it frequent; one user with agents writing files would meet it less often. The same counter is on `origin/main`, so #1592 did not add it.
Reproduced: I read this message twice, on two papers (UMAP, `long.tex`); five more builds in the same session ended with the same failure icons and the old PDF, without my opening the message. Shots 51, 55b, 56. When it succeeds, the PDF shows the edit after 2.3 to 3.3 s.

### F10. Cmd+Right jumps into the next equation   Severity: major
Steps: caret already at the end of "Text between the two equations.", press Cmd+Right, type " zz". Expected: text at the end of the line. Observed: the caret enters the next equation.
Before: `F = m a`. After: `F = m azz`. Before a table, the whole table is selected and typing is ignored (2 times).
Reproduced: once for the equation, twice for the table. Likely the editor library's own arrow handling, so possibly on `main` too; not checked.

### F11. Amber warning on every burst of typing (F1-M5)   Severity: minor
Sampled every 20 ms: Saved, then amber "Draft", then amber "Pending", then Saved, on every burst; 0.6 to 2.4 s in Visual, about 1 s in Source. The Pending text says "Check the included files for save notices" for a single-file paper. Never wrong the dangerous way: Saved appeared 20 to 40 ms after the disk changed.
With Edit LaTeX changed, two warnings show at once (amber "Draft", red "Edit pending") and the header controls shift 75 px. Shots 40-status-strip, 23. Rated minor because no work is at risk; it is the most visible annoyance here.

### Minor faults
- **F12** Accept fails on the first word after `\item ` or `\noindent ` (F1-m1): "Select a single literal prose run or place the caret in prose…". 2 of 2. Shot 35.
- **F13** Undoing an accepted suggestion leaves it "accepted" in the history, with no Reopen (F1-m2). Shot 36.
- **F14** Escape in Edit LaTeX drops a changed draft without asking (F1-m11).
- **F15** "Local preview" of a labelled equation shows the same LaTeX source again, not a formula. Inline math does render. Shots 20, 23.
- **F16** The page field goes to the right page and then shows one less (3 becomes 2, 2 becomes 1). 4 times.
- **F17** After an edit the space above display equations shrinks (about 25 to 17 px at 100 %) until the file is reopened. Shots 27.
- **F18** Visual does not match the PDF: text after a display is indented without a blank line; an inline `tabular` is centred on its own; a `\paragraph` heading sits on its own line almost touching the next; 7 pages against 8. Shots 01, 50, 93-runin.
- **F19** Outline: math is dropped from titles ("Section with settings" for α). Bare ↑ ↓ arrows move whole sections; on `structure.tex` the one I tried was refused with "Cannot move this section safely."
- **F20** The footer names things wrongly: "FigureLayout", and "Section" for a table or figure.
- **F21** The zoom tooltip promises Option+Up and Option+Down; they do nothing while the caret is in the text (they work with focus on the zoom button).
- **F22** "Ask in chat" appears at the page's left edge, 137 to 212 px from the selected words, in 2 of 3 tries. Shot 71-ask-b.

## Scenarios
| # | Scenario | Verdict | Evidence |
|---|---|---|---|
| 1 | Every toolbar menu and submenu opens | pass | 04, 05, 06 |
| 2 | More Document actions | pass; ends in a stray divider | 03 |
| 3 | Local suggestions, ten actions, real paper | fail F6 | 09 |
| 4 | Fit width at 4 windows, 3 dividers, file list, maximized | fail F1 | 11, 12, 13 |
| 5 | Zoom 25 to 500 % in 5 % steps; caret where clicked at 7 zooms | pass | 14 |
| 6 | Ctrl+scroll zoom | pass; Cmd+scroll only scrolls | 14 |
| 7 | Zoom keyboard shortcut | fail F21 | |
| 8 | Edit LaTeX, nothing pending | pass | |
| 9 | Edit LaTeX across an autosave | fail F2 | 21, 22 |
| 10 | Edit LaTeX on a second formula straight after a first | pass | 23 |
| 11 | Cmd+S in the box | fail F3 | 24 |
| 12 | Escape in the box | fail F14 | |
| 13 | Unapplied draft across Source, Split, PDF, Visual | pass, kept | 24-roundtrip |
| 14 | Comment, nothing pending; reload | pass | 31 |
| 15 | Comment across an autosave; Cancel | fail F4 | 32 |
| 16 | Comment after edits on both sides | fail F5 | 33 |
| 17 | Suggest, compare, accept, undo | partial F12, F13; source exact | 35, 36 |
| 18 | Delete local review asks first | pass | 36 |
| 19 | Status while typing, Visual and Source | fail F11 | 40 |
| 20 | Mode switching keeps the place | fail F7 | 53 |
| 21 | Split follows | fail F7 | 54 |
| 22 | PDF after an edit | partial F9 | 55, 56 |
| 23 | Paper that does not compile, four modes | pass: "broken.tex:6 Undefined control sequence" | 60 |
| 24 | Missing package (UMAP) | partial: right advice, same error listed three ways | 52 |
| 25 | Bold, Italic, Underline, Strikethrough, Code, Clear on a selection | pass: `\textbf \emph \uline \sout \texttt` | 80 |
| 26 | Bold and Underline with a bare caret | pass | 80 |
| 27 | Menu ticks follow the caret | pass | |
| 28 | Cmd+B, Cmd+I, Option+C then B, undo to the same bytes | pass | |
| 29 | Section, Quote, Long quotation, Right-aligned, Right to left | pass; RTL adds `% !TEX program = xelatex` and `bidi` | 82 |
| 30 | Copy and apply bold | pass | 83 |
| 31 | Insert Figure, Result, Code block, Literal text, Page break, Part | pass | 84, 85 |
| 32 | Right-click on text, heading, formula, table, figure, list, TikZ | no menu anywhere | 90 |
| 33 | Object footers | fail F8, F20 | 91 |
| 34 | Outline | partial F19 | 92 |
| 35 | Page field | fail F16 | 93 |
| 36 | Reference click | pass: jumps, highlights, "Back to reference" | 93-ref |
| 37 | Tab order, focus ring, Escape from menus | pass: logical order, one ring, focus back on the page | 93-focusring |
| 38 | Header at 4 widths × 4 modes | partial, see look and feel | 72 |
| 39 | Dark mode | pass | 70 |
| 40 | Word count follows typing | pass (57 to 60) | |
| 41 | Empty file | partial: typing writes bare `Hello`, which cannot compile | 94, 95 |
| 42 | Preamble only | pass: notice with Open Source | 94 |
| 43 | Empty document body | pass; writes `Hello there\end{document}` on one line | 94 |
| 44 | Long name, deep path | pass; both shortened | 95-long |
| 45 | Cmd+Right at a paragraph end | fail F10 | |
| 46 | Markdown file: open, type, save, undo to the same bytes | pass | 96-md |
| 47 | Markdown source view, then a second tab | not finished | app went down |
| 48 | Two files in two tabs | blocked | app went down |
| 49 | Writing checks on misspelled text | blocked (only opened, shot 07) | app went down |

## Controls that do nothing useful
- Local suggestions (F6), all ten actions on ordinary text.
- "Move section" arrows where the move is always refused (F19).
- "Compare selected" in Local review, when only comments exist (no checkbox to select).
- "Reviewer A / B": a selector with no people behind it.

## Look and feel
- **Biggest impression: the page is too small to read** at the size the app opens with. I had to maximize or zoom every time.
- The review, suggestions and checks panels look unfinished: plain browser selects, rows of equal outlined buttons, and internals on screen (`review.tex · 181–202`, "cond paragraph mentions", `ocument}`). They take a third of the pane and are mostly empty. "Accept selected" is below the fold.
- The Writing checks select is 15 px tall and its text is cut off (shot 07-Writingchecks).
- The Edit LaTeX panel shows a character offset (`review.tex · 358`) and a stray dot in the footer.
- "Rebuild required" appears after the first edit and stays. It squeezes Search to a lone icon sitting 6 px high, and in Source it is cut to "Rebuil…" beside a "Rebuild" button.
- Build failure is three unlabelled icons, two of them the same (shots 51, 60).
- At window 900 the file name shrinks to 8 px and is covered, and Reload is half cut off. At 700 Reload is off screen. The Ω button covers line 1 of Source at every width.
- "Show outline" turns into "Hide sidebar". Insert repeats Long quotation, alignment and Part from Text; only some of its items have icons.
- The Bold shortcut reads "⌘B / ⌥C → B", which I had to look up.
- The shortcuts dialog's filter shows a lower-case "writing".
- UMAP's title shows the word "Title" three times around raw commands (shot 08).
- Speed felt fine: a small file opens in about 7 s and UMAP in 11.5 s, including about 4 s of my script's own waits.
