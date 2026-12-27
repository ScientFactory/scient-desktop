# T9 math: stress-test record

Tester: Claude Opus 5.6, 25 Dec 2026. App: combined tree, local merge 255da258268 (`main` 70717f682be with #1592 688b1e70b9b). Settings: `scient.compiler=off`, all other flags unset, light mode except one dark check. macOS, headless Chromium, Mac keys. Continues T4.

## Summary

**Counts: 152 scenarios. 85 pass, 45 fail, 22 partial, 0 blocked.** Repeats of one scenario are one row.

Faults, worst first:

| | Severity | What the author sees |
|---|---|---|
| F1 | blocker | Typing inside `\ket`, `\bra`, `\braket`, `\set` or `\pmod` shows on the page and is never saved |
| F2 | blocker | Pair macro (T4 F1): the second edit is shown and never saved, once 8 other formulas were opened |
| F3 | blocker | The equation's Label field cannot be used; typing a label overwrites the equation |
| F4 | blocker | Math > Display math writes a blank line inside `\[ \]`; the document no longer builds |
| F5 | major | A row added between two rows of a matrix or align is never saved |
| F6 | major | Backspace at the start of a cell flattens the whole matrix or align into one line |
| F7 | major | Rows & columns is disabled for any align with a label, `\nonumber` or comment |
| F8 | major | Undo in `\[\frac{1}{2}\]` moves the caret out of the fraction; the next key is refused and Undo then does nothing |
| F9 | major | Undo from the text does not remove a refused edit |
| F10 | major | Ordinary edits are refused: `/2` after a symbol, `^` where a `_` already exists |
| F11 | major | ArrowRight out of a macro, then typing, replaces the macro by its expansion (T4 F2) |
| F12 | major | The number switch ignores the first click, and always refuses a labelled equation |
| F13 | major | Very fast clicking between formulas sends keys to the wrong one, or loses them |
| F14 | major | Saving stopped for 12 to 13 seconds, twice |
| F15 to F22 | minor | See below |

Review D findings:

| Finding | Result |
|---|---|
| 1 pair macro | **Confirmed**, 8 is the exact limit |
| 2 ArrowRight out of a macro | **Confirmed**, also for a `\renewcommand` macro (`\overline`) |
| 3, 4 | Not run again; T4 confirmed them |
| 5 edits beside a numeric fraction | **Partly.** `m` to `n` in `\frac{1}{2}mv^2` is refused (3 runs). Typing after `\frac{1}{2}x` and `2` to `23` in a lone inline `\frac{1}{2}` save |
| 6 typing after a unit | Not run again; T4 found a refusal and no damage |
| 7 unfinished quantities | Not run again; T4 found the delete-and-retype case saves. `4.3(1)` not tested |
| 8 prefixed units | **Confirmed** |
| 10 short align row | **Refuted** for `a &= b \\ c`: saved (row 66) |
| 12 braces dropped | **Confirmed** |
| 9, 11, 13 | Not tested |
| Section 7, scenario 8 (20 quick formulas) | **Fails** at machine speed (F13) |
| Review H, undo scenario (27, Undo, 8) | **Fails** (F8) |

T4 observations:

| T4 | Result |
|---|---|
| F1 pair macro, F2 ArrowRight | **Confirmed** |
| F3 fraction edits | **Confirmed** for `m` to `n`; other edits beside a fraction save (rows 67 to 73) |
| F6 second limit | **Confirmed**, trigger found: `^` added where a `_` is already in the source. T4 saw `x_1` then `^2` save; it was refused here in 2 formulas |
| F8 operator spelling | **Confirmed**; it renders and builds the same, so harmless |
| F11 right-edge click | **Partly.** The caret does jump to the start, but on `f(x)`, `a+b` and `x`, which T4 found fine. `E=mc^2`, `\alpha+\beta_1` and `\frac{a}{b}`, which T4 found affected, were fine up to 97 % of the last glyph; T4 clicked nearer the edge |
| Scenario 26 `\text{$ if $}so` | **Not reproduced**, 3 variants |
| F4, F5, F7, F9, F10 | Not tested on purpose; F7 was never seen in about 70 windows |
| T8 F1 blank line in display math | **Confirmed** (F4) |

Not tested: `main` for comparison (F3 and F1 compared by reading code only); `scient.live`; the packaged app; Windows and Linux keys; Hebrew with math (T8 did it); 300 formulas scrolled under load; a macro redefined while an edit is unsaved; closing the tab within 100 ms; book and chapter numbering against the PDF; PDF builds of the two real papers. Reason: outside the kit, or time.

Screenshots are in `/Users/yaacov/REPOs/ScientFactory/reviews/latex-visual-prs-20261225/test-record/shots/T9/`. Scripts and full output are in `/Users/yaacov/REPOs/ScientFactory/reviews/latex-visual-prs-20261225/test-kit/T9/` and its `out/`.

## Faults

### F1. Typing inside `\ket`, `\bra`, `\braket`, `\set` or `\pmod` is never saved   Severity: blocker
Steps: `\usepackage{amsmath}`, formula `$x\equiv a \pmod{n}$`. Click after `n`, type `k`. Or `\usepackage{physics}` or `{braket}`, `$\ket{a}$`, click after `a`, type `b`.
Expected: `\pmod{nk}`, `\ket{ab}`. Observed: the page shows (mod nk) and |ab⟩. The header says "Saved" and there is no message. No other condition is needed; it is the first edit.
Source before / after: `$x\equiv a \pmod{n}$` / `$x\equiv a \pmod{n}$`. `$\ket{a}$` / `$\ket{a}$`. In a display equation, Backspace then `k` shows (mod k); the file keeps `n`.
After a reload the old text is back and no recovery is offered.
Screenshots: `rp-type.png`, `rp-type-reload.png`, `mkc-end.png`, `k2pmod.png`.
Reproduced: `\ket` 4 formulas, `\bra` 3, `\braket` 2, `\set` 1, `\pmod` 4; five separate windows. By click and typing, and by Backspace.
Not affected: `\Set`, `\Ket`, `\bmod`, and `\norm` from `physics`. A `\ket` the author defines with `\newcommand` is a locked unit: typing lands beside it and is saved.
Cause: MathLive defines these with `captureSelection: false` (`mathlive.mjs:3304`, `3332` to `3342`), so the caret can enter. `apps/web/src/scient/latex/mathMacroEditing.ts` gives a serializer only to shapes it knows, so MathLive writes the original arguments. An editable macro with no serializer should be impossible.
Shipped build: same by reading; there is no development check on this path. `main` appears to have it too (by reading, not run).

### F2. Edits in a pair macro are shown but never saved   Severity: blocker
Steps: `\newcommand{\pair}[2]{({#1, #2})}`, `$\pair{a}{b}$`. Type `7` after `a` (saved). Open 8 other formulas. Return, type `8` or more.
Expected: `\pair{a78}{b}`. Observed: the page shows (a78, b), the header flips for about 200 ms and says "Saved", with no message.
Source before / after the second edit: `$\pair{a7}{b}$` / `$\pair{a7}{b}$`.
Limit: 6 and 7 other formulas are safe, 8 and 9 are not. That is the pool size.
Afterwards: Source mode shows `\pair{a7}{b}`; back in Visual the lost text is still drawn. Undo twice restores the file exactly, but the page still draws the lost text. Reload shows the truth, with no recovery notice.
Also in `$w+\pair{a}{b}$`, `\[ z=\pair{a}{b} \]` and a labelled `equation`. Not in `\ratio`, `\sq`, `\nrm`. `(#1, #2)` without inner braces and three-argument macros are locked units.
Screenshots: `b1-k8.png`, `b2-6.png`, `b3-behind.png`, `b3-source.png`, `b3-back.png`, `b3-undo2.png`, `b3-reload.png`.
Reproduced: 7 formulas in 5 windows, after T4's runs.
Cause: `mathMacroEditing.ts:180-195`, `editablePair` compares the restored body with the original arguments, finds a difference and installs no serializer (review D1). Shipped build: same by reading.

### F3. The equation's Label field cannot be used, and typing in it overwrites the equation   Severity: blocker
Steps: click a numbered equation. In the bottom bar click the Label field, press Cmd+A, type `eq:uno`.
Expected: the label becomes `eq:uno`. Observed: the field gets focus for about 2 ms, then the formula takes it back. The keys go to the equation.
Source before / after: `c = d` / `eq:uno`. `p = q` / `eq:new`. `g = h` / `eq:deux`. Without Cmd+A: `p = q` / `p = qeq:new`. The header says "Saved".
So a label cannot be added, changed or removed in Visual. Screenshots: `l1-before.png`, `l1-after.png`, `c5-ren.png`, `c3-l1.png`.
Reproduced: every click, more than 10, at 60 % and 146 % zoom, at once or after 3 seconds; also when focus is set by script.
Cause: `LatexVisualEditor.tsx:1522`, `onEdit={() => mathField.current?.focus()}`; `LatexReferenceLabelControl.tsx:38` runs `onEdit` on focus. On `main` it is `onEdit={() => setSourceOpen(false)}` (line 1684), so this is new in #1592. A stack trace from the running app confirms the caller.
Shipped build: same.

### F4. Math > Display math makes the document unbuildable   Severity: blocker
Steps: caret at the end of a paragraph, Math > Display math, type `z=1`.
Source after: `\[`, a blank line, `z=1\]`. Expected no blank line. A file with exactly this text gives "This document did not build", `a_blank.tex:7 Missing $ inserted`.
Screenshots: `c1-ins.png`, `lk-pdf-a_blank.png`. Reproduced: 1 insertion here plus T8's; 1 build. The build used a separate file with the same text. `Alt+=` and Aligned equations are not affected. Shipped build: unknown.

### F5. A row added between two rows is never saved   Severity: major
Steps: in `\begin{pmatrix} a & b \\ c & d \end{pmatrix}` caret after `b`, Rows & columns > Add row below, `p`, Tab, `q`.
Expected: `a & b \\ p & q \\ c & d`. Observed: the page shows three full rows, "Draft", "Visual has input that has not reached the project file". The file is unchanged, even with every cell filled and after 3 s.
Same in `align`, `align*`, `aligned`, and `cases` through the menu. A row after the last one saves: `c & d\\p  &q`. Rows in `gather`, `multline` and `split` save.
Removing a row from `align` is also refused (3 formulas), and in three-row `cases` (2). Then 14 Undos leave the header at "has input". In one picture the numbers (9) and (10) are printed over each other.
Screenshots: `rw-mid1.png`, `rw-mid2.png`, `rw-rem3.png`, `rp-grid6.png`, `rp-grid.png`. Reproduced: 9 formulas, 5 windows. Shipped build: may differ.

### F6. Backspace at the start of a cell destroys the grid   Severity: major
Steps: `align` with `a &= b \\ c &= d`, caret at the end, Backspace three times, type `x`.
Expected: at most `c` and its `&` change. Observed: the third Backspace merges all rows.
Source before / after: `a &= b \\` `c &= d` / `xa=bc`. Three rows: `a &= b \\ c &= d \\ e &= f` / `a = b`, `c`, `e = f` with no `&` or `\\`. Matrix, two Backspaces: `\begin{pmatrix} a & b \\ c & d \end{pmatrix}` / `abc`.
Undo restores it. Screenshots: `rp-grid3.png`, `rp-grid4.png`, `ml-D5.png`, `bs-al-bs.png`. Reproduced: 5 formulas, 3 windows (3 saved, 2 stayed refused).
Related, once: after a row added with Cmd+Enter at the end of `align`, Tab from the last cell leaves the grid. More typing saved `\begin{gathered}\begin{aligned}…\end{aligned}=q\\ r\end{gathered}=s` inside the `align` (`rw-last3.png`).
Shipped build: unknown.

### F7. Rows & columns is locked for most real alignments   Severity: major
Steps: click in an `align` that has a `\label`, `\nonumber` or a comment; open Rows & columns. All four commands are disabled: "Edit imported row numbering in Source to preserve its labels and tags." Always so in `eqnarray`, `alignat` and `subequations`. A `pmatrix` with one comment gives the same text, though it has no numbering.
No other way in: `&` is written `\&` (`c &= d` / `c &= d\&e`), `\\` is refused, Enter leaves the formula, Shift+Enter does nothing.
Screenshots: `e3-menu.png`, `e4-A.png`, `amp-al-amp.png`. Reproduced: 7 formulas. Shipped build: unknown.

### F8. Undo inside a fraction leaves the caret outside   Severity: major
Steps: `\[\frac{1}{2}\]`, caret after 2, type `7`, Undo, type `8`.
Expected: `\[\frac{1}{28}\]`. Observed: the source is `\[\frac{1}{2}\]` again, but the caret is behind the fraction. `8` gives ½8, refused. Undo by key (5) and by toolbar (1) does nothing. Only Backspace clears it.
Screenshots: `u1-B.png`, `u2-F.png`. Reproduced: 2 of 2. This is the scenario a #1592 test covers (review H). Shipped build: unknown.

### F9. Undo from the text does not remove a refused edit   Severity: major
Steps: `$\frac{1}{2}mv^2$`, change `m` to `n` (refused). Click in the text, Undo 4 times.
Expected: the refused `n` goes away. Observed: the page still shows `n`, "Draft" stays. The file never changed. Clicking back in the formula and pressing Undo works; Redo brings the refused edit back.
Screenshots: `u1-B2.png`, `u2-R.png`. Reproduced: 2 of 2. Shipped build: may differ.

### F10. Ordinary edits are refused   Severity: major
"Not saved yet. Your input is kept here." appears bottom left. The file is unchanged in each case:

| Source | Typed | Shown |
|---|---|---|
| `$a$` | `/2` | `\frac{a}{2}` |
| `$a+b$` | `/2` | `a+\frac{b}{2}` |
| `$a$` | `f(x)/2` | `\frac{af(x)}{2}` |
| `$\int_0$`, `$\int_0 f$` | `^1` | `\int_0^1` |
| `$\sum_{i=1}$` | `^n` | `\sum_{i=1}^{n}` |
| `$x_1$`, `$x_1+y$` | `^2` | `x_1^2` |
| `\foo{g}` made with `\def` | `h` | `\mathsf{g}` and h |
| `$\boldsymbol{\Delta}^\text{op}$` (UMAP) | `x` | `^{\text{opx}}` |
| `$\max_{x} f$`, caret after max | `y` | max y |
| align row `a &= \frac{1}{2} b` | `+1` | ½+1b |

A refused exponent stays refused while the caret is in it. It is saved once the caret leaves and another character is typed: `$x_1+y$` / `$x_1^2+zy$`. The other order saves: `$x^2+y$` / `$x_1^2+y$`.
Screenshots: `s2-sl0 $a$.png`, `s2-sl3 $\int_0 f$.png`, `s1-lim.png`. Reproduced: `/` 3 formulas, `^` 6. Shipped build: may differ.

### F11. ArrowRight out of a macro replaces it   Severity: major
Steps: `$\chg{x}$` with `\chg` redefined as `\overline{#1}`; click `x`, ArrowRight, type `+y`.
Expected: `$\chg{x}+y$`. Source after: `$\overline{x}+y$`, saved with no message.
The author's macro is lost. T4 saw it with `\ratio` and `\sq`. The End key is safe. `\foo`, `\vv` and `\dv` are kept.
Screenshot: `mkb-end.png`. Reproduced: 1 here plus T4's. Cause: review D2. Shipped build: same by reading.

### F12. The number switch   Severity: major
Steps: click `\[ e = f \]`, click Numbered. Nothing happens. On press, "Edit LaTeX" disappears and the switch moves 38 px left (387 to 349), so the click misses. The second click works: `\begin{equation}`, `e = f`, `\end{equation}`, and `\eqref` numbers update.
Reproduced: 3 of 3. The Label field moves the same way.
On a labelled equation the tooltip says "Numbering is on. Click to turn it off." A click answers "This edit is unavailable in Visual. Edit this part in Source." In a labelled `align` the switch is disabled.
Screenshots: `c3-sw.png`, `c4-sw.png`. Shipped build: unknown.

### F13. Fast work between formulas loses keys   Severity: major
Steps: 20 paragraphs `formula $a+b$ end.`; click after `b`, type `xy`, click the next at once.
Expected: `$a+bxy$` 20 times. Observed: 12 exact. Three got the neighbour's keys, `$a+bxyxy$`. Two went to the text, `$a+b$ xyend`. Three were unchanged. The header says "Saved".
Zero delay between actions is faster than a person, and this is one run, so treat it as a sign and not as a rate. With normal pauses all other edits in this record went to the right formula.
Same family: `Alt+=` right after a click inserted at the previous caret place, 2 of 4; with 250 ms it is right. Cmd+C within 60 ms of a Shift+click across paragraphs lost the formulas, once; after 0.5 s it is right.
Screenshots: `q8.png`, `s2-new.png`. Shipped build: may differ.

### F14. Saving stops for 12 to 13 seconds   Severity: major
After quick typing and Undo in an `align`, the header said "The project still has unsaved changes. Check the included files for save notices." and the file was behind, once from 17.4 to 30.7 s and once from 4.9 to 17.0 s. Then everything arrived at once. Normal saves took 0.6 to 0.9 s.
There were no save notices to check. Nothing was lost. Seen 2 times in about 70 windows; not on request, in about 8 more tries. Cause not found. A development build may be a factor. Screenshot: `u2-stall.png`.

### F15. Some formulas are drawn wrongly   Severity: minor
`\widehat{xyz}` has a small hat over y only; the PDF has a wide one. In that align row the spaces after `=` are missing. `\dv{f}{x}` and an emptied `\vv{}` appear as red command text, though edits in them save.
Screenshots: `lk-max.png`, `lk-pdf-looks.png`, `mkc-start.png`. Reproduced: 1 run each.

### F16. Some math is shown as source   Severity: minor
`\SI{5}{\milli\meter}`, `\qty{5}{\kilo\gram}`, `\qty(a+b)` (review D8). In math_0211159, theorem environments declared inside a group `{\swapnumbers \newtheorem…}` are unknown, so 14 blocks appear as LaTeX with every formula in them. Screenshots: `mkd-start.png`, `r2-raw.png`.

### F17. Inline to display to inline splits the sentence   Severity: minor
`Case 4: inline $a+b$ after it.` / three paragraphs, `Case 4: inline`, `\(a+b\)`, `after it.` Undo restores it. Reproduced once.

### F18. Typed brackets   Severity: minor
`a(b)` is written `a\left(b\right)`; `a[b]` is `a\left\lbrack b\right\rbrack`. Typing `(y)` before `f(x)` gave `\left(y)f(x\right)`, which rewrites the author's own `)`. Existing `\bigl( \bigr)` and `\left( \right)` are kept.

### F19. Operator names   Severity: minor
Typed `\max` is written `\operatorname*{\mathrm{max}}\displaylimits_{x}`. It renders and builds like `\max`. Existing `\max_{x}` and `\lim_{x\to 0}` are kept when text beside them changes.

### F20. A first click at the right edge puts the caret at the start   Severity: minor
`f(x)` at 88 % and 97 % of the last glyph; `a+b` and `x` at 97 %. `f(x)` then `(y)` gave `(y)f(x)`. First clicks in some matrix and align cells land before the letter that was clicked. Inside an open field clicks are accurate.

### F21. Copy and paste   Severity: minor
The first Cmd+A in a formula selects one slot, and copies the expansion: `$\mathbf{v}$` for `\vect{v}`. The second or third gives the whole, with macros. Copying a whole align from inside drops its label, comment and indent. Pasting `\frac{a}{b}` in a paragraph does nothing and says nothing (2 runs).

### F22. Small keyboard and spelling points   Severity: minor
`\frac{1}{23}` Backspace gives `\frac12` (review D12). An emptied inline formula left by a click keeps `$e$` in the file and "Draft" until Backspace is pressed again. Backspace at the start of a denominator or root dissolves it (`x+\frac{ab}{cd}` / `x+abcd`); before `\left(` it gives `\left.`. Tab leaves the formula and never visits filled slots. Arrows stop twice at each fraction with no visible move. Removing the first row of a grid leaves a line of spaces in the source; it still builds. React logged one `flushSync` error.

## Scenarios

Before / after are the source text. "same" means the file did not change. A new keyboard or editing step ran in a fresh formula.

| # | Scenario | Verdict | Evidence, before / after |
|---|---|---|---|
| | **Pair macro** | | |
| 1 | `\pair{a}{b}`: 7, open 6 or 7 others, return, 8 | pass | `\pair{a}{b}` / `\pair{a78}{b}` |
| 2 | Same with 8 or 9 others | **fail** | `\pair{a7}{b}` / same; shown (a78, b). F2 |
| 3 | In `$w+\pair{a}{b}$` | **fail** | `$w+\pair{a7}{b}$` / same. F2 |
| 4 | In `\[ z=\pair{a}{b} \]` | **fail** | `\[ z=\pair{a7}{b} \]` / same. F2 |
| 5 | In a labelled `equation` | **fail** | `z=\pair{a7}{b}+\ratio{p}{q}` / same. F2 |
| 6 | Behind, then Source, Visual, reload | **fail** | `\pair{a7}{b}` in Source; page still draws the lost text; reload drops it. F2 |
| 7 | Behind, then Undo twice | **fail** | `\pair{a7}{b}` / `\pair{a}{b}`, file identical to the first; page still draws the lost text. F2 |
| 8 | `\ratio`, `\sq`, `\nrm` with 8 or more others | pass | `\ratio{a}{b}` / `\ratio{a87}{b}`; `\sq{a}` / `\sq{a87}`; `\nrm{a}` / `\nrm{a87}` |
| 9 | `\tri` (3 arguments), `(#1, #2)` macros | pass | locked units: `$\tri{a}{b}{c}$` / `$78\tri{a}{b}{c}$`; `$\inn{a}{b}$` / `$78\inn{a}{b}$` |
| | **Undo and redo** | | |
| 10 | Inline: type, Undo, Redo inside | pass | `$a+b$` / `$a+b+c$` / `$a+b$` / `$a+b+c$` |
| 11 | Undo after leaving the formula | pass | `$a+b+c$` / `$a+b$`, identical to the first file |
| 12 | Undo across two formulas, one with a macro and double spaces | pass | `$\ratio{x}{y} +  z+w$` / `$\ratio{x}{y} +  z$`, then `$a+b+c$` / `$a+b$`; identical |
| 13 | Redo 6 times, Undo 8 times | pass | both edits back, then identical to the first file |
| 14 | `align` with label, `[2pt]`, comment: type, Undo | pass | `x &= y + 1 \label{a}\\[2pt]` / `x &= yk + 1 …` / first text |
| 15 | Toolbar Undo and Redo after replacing a whole formula | pass | `$a+b$` / k / `$a+b$` / k / `$a+b$` |
| 16 | Type in Visual, Undo in Source | pass | `$a+b+e$` / `$a+b$`, identical |
| 17 | `\[\frac{1}{2}\]`: 7, Undo, 8 | **fail** | `\[\frac{1}{27}\]` / `\[\frac{1}{2}\]`; 8 refused. F8 |
| 18 | Undo after that refused 8 | **fail** | `\[\frac{1}{2}\]` / same; shown ½8. F8 |
| 19 | Refused `m` to `n`: Undo inside, Redo | pass | `$\frac{1}{2}mv^2$` / same; the field follows |
| 20 | Refused `m` to `n`: Undo from the text | **fail** | `$\frac{1}{2}mv^2$` / same; `n` stays on the page. F9 |
| 21 | Prose typed and undone while an edit is refused | pass | `End words.` / `End words. More.` / `End words.` |
| 22 | Save delay in 9 edits in a row | pass | 0.62 to 0.73 s each |
| 23 | Quick typing and Undo in `align` | partial | file right in the end; stalled 12 to 13 s in 2 windows. F14 |
| | **Multi-line math: editing cells** | | |
| 24 | `pmatrix`, several lines, comment | pass | `a & b \\ % first` / `a &7 b \\ % first` |
| 25 | `bmatrix`: replace a cell | pass | `a & b \\ c & d` / `a & b \\ q & d` |
| 26 | `pmatrix`: replace the first cell | pass | `1 & 0 \\ 0 & 1` / `2 & 0 \\ 0 & 1` |
| 27 | `cases`: value, condition | pass | `1 & x>0 \\` / `2 & x>0 \\`; `1 & x>0 \\` / `1 & xy>0 \\` |
| 28 | `cases`: inside `\text` | pass | `0 & \text{otherwise}` / `0 & \text{otherwiZse}` |
| 29 | `aligned` in `equation` | pass | `&= c` / `&=+1 c` |
| 30 | `split` with a comment | pass | `a &= b \\ % why` / `a &=+1 b \\ % why` |
| 31 | `gather` | pass | `c = d` / `c = d+1` |
| 32 | `multline` | pass | `a+b+c \\` / `a+b+c+1 \\` |
| 33 | `eqnarray` | pass | `c &=& d` / `c &=& d+1` |
| 34 | `alignat{2}` | pass | `e &= f & g &= h` / `e &=+1 f & g &= h` |
| 35 | `align` in `subequations` | pass | `c &= d \label{eq:s2}` / `c &= d+1 \label{eq:s2}` |
| 36 | `equation*` with `\tag` | pass | `a=b \tag{A}` / `a=b+1 \tag{A}` |
| 37 | `align`: empty the first cell | pass | `a &= b \\` / `&= b \\` |
| 38 | `align` cell after `\frac{1}{2}` | **fail** | `a &= \frac{1}{2} b \\ c &= \sqrt{2} d`, `+1` / same. F10 |
| | **Multi-line math: rows, columns, keys** | | |
| 39 | Row between two, `pmatrix` on one line | **fail** | `a & b \\ c & d` / same. F5 |
| 40 | Row between two, `pmatrix` on several lines | **fail** | `a & b \\` `c & d` / same. F5 |
| 41 | Row between two, `align` | **fail** | `a &= b \\ c &= d` / same; shown with p =q. F5 |
| 42 | Row between two, `align*` and `aligned` | **fail** | `a &= b \\ c &= d` / same. F5 |
| 43 | Row between two, `cases`, menu | **fail** | `1 & x>0 \\ 0 & x<0` / same; shown with 7. F5 |
| 44 | Row in the middle, `cases`, Cmd+Enter, 8, Tab, `x=9` | partial | `0 & x<0 \\` / `0 & x<0\\  & 8 \\x=9` before the old `5`; row saved, Tab went on to the next row |
| 45 | Row after the last, `pmatrix` | pass | `c & d` / `c & d\\p  &q` |
| 46 | Row after the last, `align` | pass | `c &= d` / `c &= d\\p  &=q` |
| 47 | Row after the last, `cases` | pass | `0 & b \end{cases}` / `0 & b\\p  & \end{cases}` |
| 48 | Row in `gather`, `multline` | pass | `a = b \\` / `a = b\\p \\`; `a+b \\` / `a+b\\p \\` |
| 49 | Row in `split`, Cmd+Enter in mid-row | pass | `a &= b \\` / `a &=\\  &p b \\`, the row is split at the caret |
| 50 | Cmd+Enter in mid-row, `pmatrix`, `align` | pass | `a & b \\ c & d` / `a& \\ p &q b \\ c & d`; `a &= b \\` / `a& \\ p &=q= b \\` |
| 51 | Two rows by Cmd+Enter and Tab at the end of `align` | **fail** | `a &= b \\ c &= d` / nested `gathered` and `aligned`. F6 |
| 52 | Tab after the last `align` cell, `=q` | **fail** | `c &= d` / same, refused. F6 |
| 53 | Remove a row, `pmatrix`, first and last | pass | `a & b \\ c & d` / `c & d`; `a & b \\` `c & d` / `a & b` |
| 54 | Remove a row, two-row `cases` | pass | `1 & x>0 \\` / a line of spaces, second row kept; it builds |
| 55 | Remove a row, `align` | **fail** | `a &= b \\ c &= d` / same, or `a &= b` with Draft left. F5 |
| 56 | Remove a row, three-row `cases` | **fail** | middle row: / same. F5 |
| 57 | Add a column, `pmatrix`, last and middle | pass | `a & b \\ c & d` / `a & b&p \\ c & d&q`; `a & b \\` / `a &p& b \\`, `c& & d` |
| 58 | Remove a column, `pmatrix` | pass | `a & b \\ c & d` / `a \\ c`; / `b \\ d` |
| 59 | Rows & columns with a label or comment, `eqnarray`, `alignat`, `subequations` | **fail** | disabled; Cmd+Enter: / same. F7 |
| 60 | Type `&` in a cell | **fail** | `c &= d \\ % keep` / `c &= d\&e \\ % keep`; `a & b` / `a &\&e b`. F7 |
| 61 | Type `\\` in a cell | **fail** | `c &= d` / same, refused; Undo clears it. F7 |
| 62 | Enter in a cell | partial | leaves the formula, next key goes to the text: `Case 2` / `eCase 2` |
| 63 | Shift+Enter in a cell | partial | no new row: `c & d` / `c & de` |
| 64 | Backspace into the row above, `align` and `pmatrix` | **fail** | `a &= b \\ c &= d` / `xa=bc`; `a & b \\ c & d` / `abc`. F6 |
| 65 | Home, Backspace before an `align` | pass | / same, no damage |
| 66 | Short row `a &= b \\ c` in `align*`: `c` to `dc` | pass | `a &= b \\` `c` / `a &= b \\d` `c` (same meaning) |
| | **Beside fractions, roots, limits** | | |
| 67 | `\frac{1}{2}x`, type y | pass | `$\frac{1}{2}x$` / `$\frac{1}{2}xy$` |
| 68 | `\sqrt{2}x`, type y | pass | `$\sqrt{2}x$` / `$\sqrt{2}xy$` |
| 69 | `\frac{1}{2}`, 2 to 23 | pass | `$\frac{1}{2}$` / `$\frac{1}{23}$` |
| 70 | `x+\frac{12}{3}`, `x+\frac{n}{2}`: add digits, terms | pass | / `x+\frac{12}{34}`; `x+\frac{n}{2k}`; `x+\frac{n+1}{2}` |
| 71 | `x+\frac{1}{23}` Backspace | partial | / `x+\frac12`, braces dropped. F22 |
| 72 | `x+\frac{1}{k}`, k to 2 | partial | / `x+\frac12`. F22 |
| 73 | `2^{10}+x`, type y | pass | / `2^{10}+xy` |
| 74 | `/2` after a symbol | **fail** | `$a$` / same; `$a+b$` / same. F10 |
| 75 | New term `+x/y`, ArrowRight, `+1` | pass | `$a$` / `$a+\frac{x}{y}+1$` |
| 76 | Upper limit on an existing `\int_0`, `\sum_{i=1}` | **fail** | / same. F10 |
| 77 | `^2` on an existing `x_1`, `x_1+y` | **fail** | / same. F10 |
| 78 | The same, then leave the script and type z | pass | `$x_1+y$` / `$x_1^2+zy$` |
| 79 | `_1` on an existing `x^2+y` | pass | / `$x_1^2+y$` |
| 80 | Change an existing limit | pass | `$\int_0^1 f$` / `$\int_0^2 f$` |
| 81 | `_1^2` typed straight through | partial | `$x+y$` / `$x_{1^2}+y$`; the caret stays in the subscript |
| 82 | `\sum_{i=1} a_i`, End, `+1` | pass | / `$\sum_{i=1} a_i+1$` |
| | **Create, convert, number, label** | | |
| 83 | Alt+= in mid-sentence, then text after it | pass | `Alpha words here.` / `Alpha words\(x^2\) more here.` |
| 84 | Alt+= at once after a click | **fail** | 2 of 4 at the previous place: `\(\)Case 0: formula here end.` F13 |
| 85 | Math > Inline math | pass | `Beta words here.` / `Beta words\(y+1\) here.` |
| 86 | Math > Display math, and build | **fail** | / `\[`, blank line, `z=1\]`. F4 |
| 87 | Math > Aligned equations | pass | / `\begin{align*}` `p{} &=q {} \\` `{} & {}` `\end{align*}` |
| 88 | Literal `\frac{b}{c}+d` then Enter or Tab | pass | `$x$` / `$x+\frac{b}{c}+d$`; same on leaving |
| 89 | Literal `\sum_{i=1}^n a_i`, `\int_0^1f(x)dx` | pass | / `\(\sum_{i=1}^{n}a_{i}\)`, `\(\int_0^1f(x)dx\)` |
| 90 | `\text` in a formula, 3 ways | pass | `$a$` / `$a\text{ if so}+b$`; `$a\text{or}$`; `\text{ if}` / `\text{ iff}` |
| 91 | `\text{for all}b` typed with braces | **fail** | `$a$` / `$a\text{for}all\rbrace b$`, wrong and saved |
| 92 | `^\infty`, Space, ArrowRight, b | pass | `$a$` / `$a^{\infty}b$` |
| 93 | Typed `\max _x`, `\det A` | partial | `$a$` / `$a+\operatorname*{\mathrm{max}}\displaylimits_{x}$`; builds right. F19 |
| 94 | Beside existing `\max_{x}`, `\lim_{x\to 0}`, `\sin`, `\log` | pass | `$\max_{x} f$` / `$\max_{x} fg$`; `$\lim_{x\to 0} f$` / `$\lim_{x\to 01} f$` |
| 95 | Type after the word max in `\max_{x} f` | **fail** | / same, refused. F10 |
| 96 | Typed `(b)`, `[b]` | partial | `$a$` / `$a\left(b\right)$`; `$a\left\lbrack b\right\rbrack$`. F18 |
| 97 | Typed `(y)` before `f(x)` | **fail** | `$f(x)$` / `$\left(y)f(x\right)$`. F18 |
| 98 | Inside `\left(…\right)`, `\bigl(…\bigr)` | pass | `$\bigl(a+b\bigr)$` / `$\bigl(a+b+c\bigr)$` |
| 99 | Inline to display and back | partial | `inline $a+b$ after it.` / three paragraphs with `\(a+b\)`. F17 |
| 100 | Numbered on, unlabelled | partial | first click: same; second: `\[ e = f \]` / `\begin{equation}` `e = f` `\end{equation}`; `\eqref` (1) to (2). F12 |
| 101 | Numbered off, labelled `equation` | **fail** | `c = d` with `eq:one` / same, refused. F12 |
| 102 | Change a label | **fail** | `c = d` / `eq:uno`, the equation is replaced. F3 |
| 103 | Add a label | **fail** | `p = q` / `eq:new`, the equation is replaced. F3 |
| 104 | Remove a label | **fail** | `c = deq:uno` / `c = dq:uno`; Backspace went to the equation. F3 |
| | **Delete, select, copy, paste** | | |
| 105 | Backspace behind an inline formula | pass | `one $a+b$ two.` / `one  two.` |
| 106 | Shift+Right into a formula, Delete | partial | `$c+d$` / `$d$`; it selects parts, not the formula |
| 107 | Empty an inline formula, leave | partial | `$e$` / same with Draft; Backspace again: `one  two.` F22 |
| 108 | Backspace after a display formula | pass | `\[ x=y \]` / removed |
| 109 | Select all and Backspace twice, labelled equation | pass | whole `equation` with `\label{eq:one}` / removed |
| 110 | Undo 12 times after all of these | pass | identical to the first file |
| 111 | Drag over text and formula, copy, paste | pass | / `one $\ratio{x}{y} +  \vect{v}$ two.` |
| 112 | Drag over three paragraphs with `align` | pass | macros, comment and breaks kept; label pasted as `eq:a-copy` |
| 113 | Shift+arrows and Shift+click, copy | partial | same LaTeX after 0.5 s; plain text without formulas within 60 ms. F13 |
| 114 | Cmd+A in a formula, copy | partial | 1st `$\mathbf{v}$`, 2nd `$\vect{v}$`, 3rd `$\ratio{x}{y}+\vect{v}$`. F21 |
| 115 | Cut a whole `align` from inside, paste back, Undo | pass | file identical to the first |
| 116 | Paste `$a^2+b^2$`, `\(c^2\)`, `\[ x^2 \]`, `\begin{align}…` in text | pass | `Target one.` / `Target one. $a^2+b^2$`; the others become the same LaTeX |
| 117 | Paste `$\ratio{1}{2}$` into an align cell | pass | `a &= b \label{eq:z}\\` / `\ratio{1}{2}a &= b \label{eq:z}\\` |
| 118 | Paste a copied formula in Source | pass | / `\begin{align}` `\ratio{1}{2}a` `\end{align}` |
| 119 | Paste bare `\frac{a}{b}` in text | **fail** | `Target five.` / same, no message. F21 |
| | **Macros and packages** | | |
| 120 | Optional argument, `\vv` | pass | `$\vv{x}$` / `$\vv{xy}$`; `$\vv[k]{x}$` / `$\vv[kz]{x}$`; End, `+1`: `$\vv{x}+1$` |
| 121 | Optional argument, `\lp` | pass | `$\lp{u}$` / `$\lp{uw}$`; `$\lp[1]{u}$` / `$\lp[1]{}$` |
| 122 | `\foo` from `\def`: type inside | **fail** | `$\foo{g}$` / same, refused. F10 |
| 123 | `\foo` from `\def`: ArrowRight, `+2` | pass | `$\foo{g}+1$` / `$\foo{g}+2+1$` |
| 124 | `\renewcommand` macro: inside | pass | `$\chg{x}$` / `$\chg{xy}$` |
| 125 | `\renewcommand` macro: ArrowRight, `+y` | **fail** | `$\chg{x}$` / `$\overline{x}+y$`. F11 |
| 126 | `\sqd`, `\avg`, `\pd` (argument used twice, or complex) | pass | locked: `$\sqd{a}$` / `$b\sqd{a}$`; `$\avg{s}$` / `$\avg{s}t$`; `$2\avg{s}$` Backspace / `$2$` |
| 127 | `\eps`, `\argmax`, `\mathbb`, `\boldsymbol`, `\mathcal` | pass | `$\eps+1$` / `$\eps+10$`; `$\argmax_{x} f(x)$` / `$\argmax_{x} fg(x)$`; `$\boldsymbol{\beta}$` / `$\boldsymbol{x}$` |
| 128 | `\dv`, `\pdv`, `\norm` of `physics` | pass | `$\dv{f}{x}$` / `$\dv{fg}{x}$`; `$\pdv{a}{b}$` / `$\pdv{aZ}{b}$`; `$\norm{a}$` / `$\norm{aZ}$` |
| 129 | `\ket`, `\bra`, `\braket` of `physics` | **fail** | `$\ket{a}$` / same; `$\bra{a}$` / same; `$\braket{a}{b}$` / same. F1 |
| 130 | `\ket`, `\bra`, `\braket`, `\set` of `braket` | **fail** | `$\set{a}$` / same; `$\braket{a\|b}$` / same. F1 |
| 131 | `\pmod{n}`, inline and display, `\pmod n` | **fail** | `$x\equiv a \pmod{n}$` / same. F1 |
| 132 | Reload after typing in `\pmod` | **fail** | old text, typing gone, no notice. F1 |
| 133 | `\Set`, `\bmod`, beside `\pmod` | pass | `$\Set{a\|b}$` / `$\Set{aZ\|b}$`; `$a \bmod n$` / `$a \bmod nZ$`; `$x\equiv ak \pmod{n}$` |
| 134 | `\ket` and others defined by the author | pass | locked: `$\ket{a}$` / `$\ket{a}Z$`; `$\braket{a}{b}$` / `$Z\braket{a}{b}$` |
| 135 | `\SI{5}{\meter}` | pass | `$x=\SI{5}{\meter}$` / `$x=\SI{50}{\meter}$` |
| 136 | `\SI{5}{\milli\meter}`, `\qty{5}{\kilo\gram}`, `\qty(a+b)` | **fail** | shown as source. F16 |
| 137 | Macros from another file, edited in a chapter | pass | `$\norm{x}$` / `$\norm{xk}+1$`; `$\int f(x)\,\dd x$` / `$\int f(x)\,\dd k x+1$` |
| | **Keyboard and mouse** | | |
| 138 | Tab and Shift+Tab in a filled formula | partial | leaves at once, never visits slots; / same. F22 |
| 139 | Arrow keys through a fraction and scripts | partial | right order, with extra stops that do not move the caret. F22 |
| 140 | Up, Down, Home, End, Shift+Left | pass | `$a+b+c$`, two Shift+Left, z / `$a+bz$` |
| 141 | Backspace at the start of a denominator, root, bracket | partial | `$x+\frac{ab}{cd}$` / `$x+abcd$`; `$x+\left(a+b\right)$` / `$x+\left.a+b\right)$`. F22 |
| 142 | Backspace at the start of a formula, numerator | pass | / same |
| 143 | Replace the only character | pass | `$q$` / `$r$` |
| 144 | First click at the right edge, 7 formulas | partial | `f(x)`, `a+b`, `x` to the start; 4 right. F20 |
| 145 | Clicks across matrix, align and cases cells | partial | right half of a letter correct; one or two clicks landed in the text or selected all. F20 |
| 146 | 20 formulas, no pause | **fail** | 12 of 20 `$a+bxy$`; others `$a+bxyxy$`, `$a+b$ xyend`, `$a+b$`. F13 |
| 147 | Type, then Source at once | pass | `$a+bxy$` / `$a+bqxy$` |
| | **Real papers and looks** | | |
| 148 | math_0211159, 12 edits | pass | 12 exact, e.g. `\frac{1}{2N}.` / `\frac{1}{2Nx}.`; `$$<E>=-\tau^2\int_M{(R+\|…` / `(R+S+\|…` |
| 149 | math_0211159, all formulas shown | **fail** | 14 blocks shown as source. F16 |
| 150 | UMAP, 12 edits | partial | 11 exact, e.g. `\hom_{\text{\bf FinEPMet}}(…)`, `\FinSing(Y)` / `\FinSing(YZ)`; `\boldsymbol{\Delta}^\text{op}` / same, refused. F10 |
| 151 | Page against PDF, 146 % | partial | same except `\widehat`, spacing after `=`. F15 |
| 152 | 60 % zoom and dark mode | pass | readable; no text lost in dark mode |

## Look and feel

- Formulas are sharp, sit on the baseline and look like the PDF, apart from F15. Matrices, cases and numbered rows are well aligned.
- 60 % zoom, the default in this window, is readable but tiny; `lk-60.png`. All fine work needed 146 %.
- Dark mode: the page stays white and the frame round the open formula is faint but visible; `lk-dark.png`.
- A formula opens in place without the text jumping. The bottom bar does jump: buttons move 38 px at the moment of a click (F12).
- "Saved" is shown while text on the page is not in the file (F1, F2). This is the worst thing in the area, because the author has no reason to check.
- A refused edit is explained only at the bottom left, far from the formula, and the message goes when the caret leaves.
- "Edit imported row numbering in Source" is not understandable for a matrix with a comment.
- Undo and Redo in ordinary formulas are exact, across formulas, from the toolbar and in Source: every file returned to its first state byte for byte.
- Real papers feel solid. 292 formulas in math_0211159 and 664 in UMAP were shown after about 7.5 s; 23 of 24 edits were exact, saved in under 1 s, with the authors' macros kept.
