# T5 real-papers-loading: stress-test record
Tester: Claude Opus 5.6, 2026-12-25. App: combined tree, local merge 255da258268. Settings: `scient.compiler=off`, others unset. Headless Chromium, 1500×950 (some shots larger). Machine load 13–100 from the other testers, so timings carry the load.

**The run is incomplete.** The Mac rebooted at about 07:34. After it, only an empty Electron shell of the test app came back: port 6090 did not answer and the kit reported "No running Scient server found". I waited, retried twice, checked again at the end, and did not start the app (rule 1). Everything below marked *blocked* was not tested.

## Summary
23 scenarios run: 12 pass, 9 fail, 2 partial. 15 blocked by the outage. The brief asks for at least 25; I did not reach that.

Faults, worst first:
1. F1 (major) GPT-4 report: reference list fills about 244 almost blank pages; "285 pages" for a 95-page paper.
2. F2 (major) Raw paragraphs are cut off mid-sentence with no mark, so text is hidden.
3. F3 (major) Little of some papers is editable or typeset: ATLAS 5 %, Perelman 12 %, GPT-4 36 %.
4. F4 (major) A plain formula edit in ViT is refused, stays on the page as if made, and leaves the file on "Draft".
5. F5 (major) Section numbers, titles, citation numbers and figure numbers are missing or shown as keys, with no notice.
6. F6 (major) Nothing readable until the whole paper is ready.
7. F7 (minor) Caret jumps between columns while typing in a two-column paper.
8. F8 (minor) Page box shows one page less than the page asked for.
9. F9 (minor) Wide table and long citation keys are clipped or overlap the next column.
10. F10 (minor) Bold adds an extra space to the source.

No blocker was seen: no lost file, no damage to untouched text other than the space in F10.

Review findings
- Confirmed: **G-M1 / C1** (nothing shown until all is loaded). The wait here was 1.1–5.7 s at load 17–37, up to 10.9 s at load 91.
- Not reproduced: **G-M2** (never finishes): all 7 papers opened, 2 or more times each except Adam. No failure was injected, so the missing upper bound itself is untested. **G-M5** (hitches when typing): none seen, but these papers are below its size limit. **E-M2** (typing before a heading): no visible flash, longest frame 146 ms; I did not count layout revisions.
- Unclear: **E-M3** (line wraps early): the caret dropped one line and came back within the same word in 8 of 9 typing runs, which fits the claim. Not proved.
- Not tested: G-M3, G-M4, G-M6, E-M1, E-M4 to E-M7, and the minor findings.

## Faults

### F1. The reference list becomes hundreds of blank pages   Severity: major
Steps: open `T5-2303.08774/main.tex` in Visual, go to page 27 or 150. Expected: about 5 pages of references. Observed: 285 pages; pages from about 26 to 269 empty except for page numbers. The reference block is 264,298 px high for 25,248 characters; one entry is 13,164 px. The real PDF has 95 pages.
Screenshots: `gpt4-refs-p26.png`, `gpt4-refs-p27.png`, `page-gpt4-150.png`. Reproduced: 4 windows (page count in each; blank pages in 3).
Cause: natblab labels such as `\bibitem[Brown et~al.(2020)Brown, Mann, …]` are printed whole. `scient-latex.css:2825` sizes the label column `max-content`, about 3,000 px, which leaves the text column no width. Any author-year natbib paper with a `.bbl` is a candidate; only this one was seen. Shipped build: same (CSS).

### F2. Raw paragraphs are cut off with no mark   Severity: major
Steps: open `T5-1207.7214/TheATLASJulyPaper.tex`, go to page 10. Observed: a paragraph ends "Quality criteria are applied  to" and the next begins; the source goes on for several lines. The same in the abstract on page 1, and in Perelman's introduction and the UMAP abstract. Nothing says more text is there.
Screenshots: `page-atlas-010.png`, `load-atlas-final-shots.png`, `load-math-final-shots.png`. Reproduced: 3 papers.
Cause: the raw block has a maximum height with inner scrolling (`scient-latex.css:2362`). This is also why Perelman's paper shows 14 pages for 39. Shipped build: same.

### F3. Much of a real paper is raw source   Severity: major
| Paper | Editable share of text | Raw blocks |
|---|---|---|
| atlas | 5 % (6,857 characters) | 165 |
| math | 12 % | 14 |
| gpt4 | 36 % | 114 |
| vit | 58 % | 16 |
| attention | 64 % | 34 |
| umap | 78 % | 13 |
"Editable" means text inside an editable Visual field. Raw blocks may be editable as source; I did not test that. ATLAS macros come from its own `.sty`; Perelman's from environments he defines (`parag`, `intropar`, `prop`). Adam is one `\includepdf` and shows that command, with the notice "Visual could not safely interpret this document". No other paper gave a notice. Measured once per paper. Shipped build: same expected.

### F4. A formula edit is refused but stays on screen   Severity: major
Steps: `T5-2010.11929/main.tex`, introduction, click `$88.55\%$`, End, type `+9`. Observed: the page shows "88.55% + 9", the message "This edit is unavailable in Visual. Edit this part in Source." appears, the file status stays "Draft" / "Visual has input that has not reached the project file." Source: unchanged. The same edit in UMAP (`$\mathbb{R}^d$` to `$\mathbb{R}^d+9$`) was saved exactly.
Screenshots: `edit-vit-after.png`, `edit-vit-formula.png`. Reproduced: 2 of 2 runs, mouse plus keyboard only; it was the last of ten edits each time, not tried alone. Cause not found. Shipped build: unknown.

### F5. Numbers and titles are missing, without a notice   Severity: major
- Attention and GPT-4: the title block is the word `\maketitle`; headings are plain body text without numbers.
- UMAP and ATLAS: headings have no numbers. ViT: 1, 2, 3, then "Self-supervision" and "Conclusion" have none. Numbering stops after "3 Method", where a heading with a macro is raw.
- Citations show keys (`[cho2014learning,bahdanau2014neural,sutskever14]`) in Attention, ViT, ATLAS and GPT-4. UMAP's are numbered. References show `[theory]`, `[fig:model-arch]`, `[tab:cross]`.
- ViT's macro `\imagenet` is printed as a command inside sentences. Its first figure is shown as LaTeX source.
The built PDFs show numbers and titles (`pdf-compare.png`). Screenshots: `page-attention-001.png`, `page-attention-003.png`, `page-vit-004.png`, `page-vit-012.png`, `page-umap-030.png`. Shipped build: same expected.

### F6. Nothing readable until everything is ready   Severity: major
| Paper | Run 1: readable (load) | Run 2: readable (load) | Typed text shown after click |
|---|---|---|---|
| atlas | 2.5 s (20) | 5.9 s (53) | 0.19 s |
| adam | 1.1 s (37) | not run | not run |
| attention | 3.0 s (17) | 5.1 s (29) | 0.04 s |
| umap | 5.7 s (18) | 5.0 s (47) | 0.12 s |
| vit | 5.0 s (20) | 10.9 s (91) | 0.29 s |
| gpt4 | 4.0 s (20) | 6.9 s (100) | 0.17 s |
| math | 1.9 s (21) | 2.6 s (33) | 0.26 s |
Two runs only, so no medians. "Settled" equalled "readable" in every run: nothing moved afterwards. Until then the panel is blank with "Preparing document…" and no progress (`load-umap-03s.png`). UMAP's blocks were loaded at 3.6 s and hidden for 2 s more. Main was not run for comparison. Shipped build: may be faster; the dev server loads code on demand.

### F7. Caret jumps between columns   Severity: minor
ATLAS, paragraph "For the VBF process", 200 characters at 20 ms. The caret moved −456, +447 and −447 px and the page scrolled −186 px while typing near the column break. Text saved exactly. 2 of 2 runs. `type-atlas-middle-after.png`.

### F8. Page box is one lower than the page asked for   Severity: minor
Type 27 and Enter: page 27 comes to the top, the box says 26. Seen in all 6 papers where pages were visited (page 1 is right). Likely cause: the jump leaves a 24 px gap above the page and the page counter samples the top edge; the correction for the gap applies only when `live` is on (`LatexVisualEditor.tsx`, "Page jumps leave a gap above the requested sheet"). Shipped build: same expected, `live` is off there.

### F9. Clipped table and overlapping citations   Severity: minor
ATLAS page 4: the event-generator table loses its right side at the column edge. Page 1: long citation chips run over the second column's text. The caption shows `$\sqrt{s}=7$` as source. `page-atlas-004.png`, `load-atlas-final-shots.png`.

### F10. Bold adds a space   Severity: minor
UMAP, make "provide" bold. Before `provide`, after ` \textbf{provide}`: one extra space. Seen once with a clean before and after; ViT also ended with extra spaces before `\textbf` in 2 runs, after other edits in the same line. Needs a separate test.

## Edits in real papers (item 4)
UMAP, 10 kinds: paragraph word, caption word, list item, table cell, heading, added sentence, deletion and formula each saved as exactly the edit. Bold: F10. Abstract: no target, the abstract is raw.
ViT: abstract, paragraph and list item saved, each in the right file (`main.tex`, `01_introduction.tex`, `06_appendix.tex`) and no other source file changed. Formula: F4. Caption, table cell, heading: my script found no target.
**Open question:** in both ViT runs the added sentence is neither on disk nor visible on the page. In run 2 the deletion is not on disk either. I cannot say whether the app or my script is at fault; test this first.
Attention, GPT-4, Perelman, ATLAS: blocked. The second ViT run was cut off by the reboot before its output was recorded.

## Scenarios
| # | Scenario | Verdict | Evidence |
|---|---|---|---|
| 1–7 | Open each of the 7 papers; does it finish? | 7 pass | table in F6 |
| 8 | Readable text before everything is loaded | fail | F6 |
| 9 | Work done while idle (6 papers, 3 s) | pass | 0 layouts in every paper |
| 10 | Typing in UMAP, start/middle/end | pass | below |
| 11 | Typing in Perelman, start/middle/end | pass | below |
| 12 | Typing in ATLAS, start/middle/end | partial | F7 |
| 13 | Page count against PDF: GPT-4 | fail | F1, 285 against 95 |
| 14 | Page count against PDF: Perelman | fail | F2, 14 against 39 |
| 15 | Page count against PDF: Attention | pass | 16 against 15 |
| 16 | All text of a paragraph visible | fail | F2 |
| 17 | Share of text that can be edited | fail | F3 |
| 18 | Titles, numbers, references true | fail | F5 |
| 19 | Jump to a page | fail | F8 |
| 20 | Two-column table and citations | fail | F9 |
| 21 | Ten edits in UMAP | partial | F10 |
| 22 | Edits in ViT, included files | fail | F4; right files changed |
| 23 | Open without a lasting edit: main file identical | pass | hash, 7 of 7 |
| 24 | Reopen in the same window | blocked | script fault, then the outage |
| 25 | Edits in four more papers | blocked | outage |
| 26 | Source, Split, Visual, PDF and back; hash | blocked | outage |
| 27 | Mouse-wheel scroll through a paper | blocked | outage |
| 28 | Included file opened by itself; `synth/multi` | blocked | outage |
| 29 | Hebrew: display, caret, typing, selection | blocked | outage |
| 30 | Windows line endings | blocked | outage |
| 31 | Tabs, trailing spaces, no final newline | blocked | outage |
| 32 | Figures (PDF, PNG, EPS, missing), TikZ | blocked | outage |
| 33 | Dark mode | blocked | outage |
| 34 | 9 MB file; 1.7 MB file | blocked | outage |
| 35 | Unclosed brace; unclosed environment | blocked | outage |
| 36 | Empty file; preamble only | blocked | outage |
| 37 | Beamer, `.sty`, `.bib` | blocked | outage |
| 38 | PDF mode in the app; memory over all papers | blocked | outage |

Typing 200 characters at 20 ms (9 places, one run each, ATLAS middle twice): last character on screen 2–10 ms after the key, on disk 0.6–0.9 s after, 95th-percentile frame 19–33 ms, longest 68–146 ms. The file changed by exactly the typed text in 9 of 9. Screenshots were taken mid-typing; I looked at two of the after-typing ones.

Fixtures for 29–37 are ready in `fixtures/T5/edge/` (pristine copies in `_pristine/edge/`); that folder is not yet registered as a project. Scripts are in `test-kit/T5/`.

## PDF builds with tectonic (outside the app)
Built: Perelman 39 pages, Attention 15, GPT-4 95 (its citations print as `?`). Failed: UMAP (`bclogo.sty` not found), ViT and Adam (pdfTeX-only drivers under XeTeX), ATLAS (`AC_atlaslogo.eps` cannot be included). So UMAP, ViT, ATLAS and Adam have no page comparison. For the three built papers I compared 2 PDF pages each by eye, not three.

## Look and feel
- The app stays quick once a paper is open. No jumps after opening, no console errors in any paper.
- 34 blocks in Attention and 114 in GPT-4 switch between typeset text and code font on the same page; there is no explanation except in Adam.
- Lines before long citation keys are stretched ("progress in recent years" across a full line).
- ATLAS: two windows ran into my time limit after all output was printed; other ATLAS windows closed in 0.1 s. Cause unknown.
- Page memory after opening one paper: 460–750 MB (dev build).

## Slip by the tester
`06-type.mjs` was written inside the Git tree by mistake (`apps/web/src/scient/latex/`), because an earlier `cd` carried over. I moved it out in the next step; `git status` was clean afterwards. Nothing imports it.
