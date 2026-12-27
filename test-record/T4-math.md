# T4 math: stress-test record

Tester: Claude Opus 5.6, 25 Dec 2026. Combined tree, local merge 255da258268. `scient.compiler=off`, other flags unset. Light mode.

**Status: incomplete.** The test app's backend stopped answering between 07:34 and 07:40. The app window process was restarted at 07:40:04 by someone else; its backend had not come up when this was written. Sections marked "not run" are open.

## Summary

The faults, worst first:

1. **F1 blocker.** Edits in a pair macro show on screen, are never written, and the header says "Saved".
2. **F2 major.** ArrowRight out of a macro, then typing, replaces the author's macro with its expansion.
3. **F3 major.** Any edit touching `\frac{1}{2}` beside other symbols is refused. So are edits in or beside `\sq{2}`.
4. **F4 major.** After a refused edit no key leaves the formula; text meant for the paragraph goes into the unsaved formula.
5. **F5 major.** `\to`, `\le` and `\ne`, typed in full, become `\top`, `\leftarrow` and `\nearrow`.
6. **F6 major.** Adding an upper limit after `\int_0` or `\sum_{i=1}` is refused until something more is typed.
7. **F7 major, cause not found.** The whole editor was replaced by a build error while typing (2 times).
8. **F8 minor.** `\lim`, `\max`, `\min`, `\sup`, `\inf`, `\det` are written as `\operatorname*{\mathrm{lim}}\displaylimits`.
9. **F9 minor.** `_1` typed in `\vect{v}` goes inside the macro: `\vect{v_1}`.
10. **F10 minor.** `$x^2$` typed in a paragraph is plain text, written as `\$x\textasciicircum{}2\$`.
11. **F11 minor.** A click on the last pixel of some formulas puts the caret at their start.

| Review D finding | Result |
|---|---|
| 1 pair macro lost after 8 other formulas | **Confirmed** (one full run, two lost edits in it) |
| 2 ArrowRight expands the macro | **Confirmed**, `\frac` and `\sqrt` forms |
| 3 digit argument refused | **Confirmed**, inside and beside |
| 4 script on `\vect{v}` refused | **Partly.** After ArrowRight or End: refused. Straight after the click: saved, inside the macro (F9) |
| 5 `\frac{1}{2}mv^2` refused | **Partly.** Changing `2` or `m` is refused. A term added at either end saves with the braces kept |
| 6 `\SI{300}{\kelvin+x}` written | **Refuted.** Refused with "This edit is unavailable in Visual. Edit this part in Source."; the typed `x` stays on screen |
| 7 unfinished quantity | **Consistent.** `4.3` to `4.` to `4.5` saves once the number is complete |

**Not run:** `pmatrix`, `cases`, `split`, `gather`, `multline`, `eqnarray`, short rows; optional-argument, `\def`, repeated-argument, `physics` and multi-file macros; undo and redo; copy and paste; Backspace over a formula on purpose; selection across text and formula; adding or removing a number or label; inline to display; the real-paper tables; comparison with the PDF; dark mode; the comparison run with flags.

**Correction to the task's comparison run:** `scient.compactMath=1` has no effect. The code requires the value `"on"` (`compactMathReading.ts:5`), and that flag only changes how formulas are drawn. The general fraction fix is behind `scient.live=on` (`scientTeXSchedule.ts:74`, used at `LatexVisualEditor.tsx` in `onChange`). Both work only in development builds.

## Faults

### F1. Edits in a pair macro are shown but never saved   Severity: blocker
`\newcommand{\pair}[2]{({#1, #2})}`, `_synthetic/macros.tex`.
Steps: click after `a` in `$\pair{a}{b}$`, type `7`. Click the eleven "Formula n" formulas in turn. Click back after `a`, type `8`, wait 10 s, type `9`, click elsewhere.
Expected: `\pair{a897}{b}`. Observed on disk throughout: `\pair{a7}{b}`. The page shows (a897, b). Status "Saved", no message at any point. Source mode shows `\pair{a7}{b}`.
Screenshots: `shots/T4/blocker-pair.png`, `s2-lost-a.png`, `s2-lost-b.png`, `error-s2.mjs.png` (Source).
Reproduced: one full run; both edits made after returning were lost. A second full run is still owed.
Cause: as review D says, `editablePair` in `mathMacroEditing.ts` lacks the `atom.captureSelection` guard that `editableWrapper` has. The live field reported `\pair{a}{b}` while showing `a897`. Shipped build: same (no development check in this code).

### F2. Leaving a macro with ArrowRight and typing replaces the macro   Severity: major
Steps: click in the denominator of `$\ratio{x}{y}$`, ArrowRight once, type `+z`.
Expected `\ratio{x}{y}+z`. Observed `\frac{x}{y}+z`, saved with no message. `\sq{z}` the same way: `\sqrt{z}+w`.
Pressing End instead of ArrowRight keeps the macro: `\ratio{x}{y}+z`, `\sq{z}+w`. `\vect{vx}+1` was also kept with ArrowRight.
Reproduced: `\ratio` 2 times, `\sq` once. Shipped build: same.

### F3. Common edits beside a numeric fraction or root are refused   Severity: major
| Source | Edit | Field shows | File |
|---|---|---|---|
| `\frac{1}{2}mv^2` | `2` to `3` | 1/3 mv² | unchanged (2 runs) |
| `\frac{1}{2}mv^2` | `2` to `23` | 1/23 mv² | unchanged |
| `\frac{1}{2}mv^2` | `m` to `n` | 1/2 nv² | unchanged (7 times) |
| `\sq{2}` | `2` to `23` | √23 | unchanged (3 runs) |
| `E=\sq{2} m` | `m` to `n` | E=√2 n | unchanged (2 runs) |
| `\vect{v}` | ArrowRight or End, `_1` | v₁ | unchanged (3 runs) |

What the author sees: "Not saved yet. Your input is kept here." at the bottom left while the formula has focus, and an amber "Draft" in the header. When the caret leaves, the message goes and nothing marks the formula: it reads 1/2 nv² while the file has `mv^2`. "Draft" stays. Prose typed elsewhere still saves. Source mode shows the old formula without a comment. The message gives no reason and no way forward. Undo removes the refused edit and the status returns to "Saved".
Screenshots: `m1.png`, `m1b.png`. Shipped build: same; the general fix runs only with a development flag.

### F4. No key leaves a formula that holds a refused edit   Severity: major
Steps: in `$\frac{1}{2}mv^2$` change `m` to `n`. Press End, then Escape, Tab, Enter, ArrowRight or Shift+Tab three times, then type `Q`.
Expected: the caret moves to the text, as it does from a clean formula with all five keys. Observed: the caret stays; `Q` joins the formula and is not saved.
Only a mouse click elsewhere gets out. Reproduced: all five keys, one formula each. Screenshot: `exit-refused.png`.
Also seen after F6: " end" typed after Escape was written into the formula, `\(\int_0^1end\)`.

### F5. Exact command names turn into other commands   Severity: major
Steps: in a formula type `\to` and press Space, Enter or Tab. Observed: `\top` is inserted and saved; `x\to 0` typed straight through gives `x\top0`.
Of 84 common commands tried with Space, the ones that changed meaning: `\to` to `\top`, `\le` to `\leftarrow`, `\ne` to `\nearrow`. (`\ge` to `\geq` is harmless.)
Reproduced: `\to` 7 times with Space, Enter and Tab; `\le` 3 times; `\ne` once.
Cause: these names are missing from the command list, so the menu's first item, a longer command, is taken (`latexCommandChoices`, `latexCommandCompletion.ts:191`). An exact name should never be replaced. Screenshot: `m5.png`. Shipped build: same.

### F6. Adding a second limit is refused until more is typed   Severity: major
Steps: new formula, `\int` Enter `_0` ArrowRight, pause, `^1`. The field shows the right integral; the file keeps `\int_0` and "Not saved yet" appears. `\sum_{i=1}` then `^n`: same. Typing another character afterwards saves everything.
Upper limit first, then lower, saves. `x_1` then `^2` saves. With F4 the author cannot leave by keyboard at this point.
Reproduced: integral 2 times, sum 2 times. Cause not found.

### F7. The editor is replaced by a build error while typing   Severity: major
Observed twice (`prio-default.tex`, `newE.tex`): the page disappeared, with "The environment failed to answer this request (scient_latex_build_failed). Retry opening document". The server had answered with status 500. The first time, formulas held refused edits. I did not test whether these survive.
Not reproduced on purpose, and six testers were loading the app, so load may be part of it. Even so, a failed build request should not remove the open document. Screenshot: `error-s3.mjs.png`.

### F8. Operator names are written in a private spelling   Severity: minor
`\lim`, `\max`, `\min`, `\sup`, `\inf` and `\det` typed in a formula are written as `\operatorname*{\mathrm{max}}\displaylimits_{x}`. Expected `\max_{x}`. `\lim` and `\max` were seen on disk; the others in the field only. The code that converts this back exists (`mathOperatorRendering.ts:67`) but did not apply. Existing `\argmax` was not tested.

### F9. A subscript typed after a click in `\vect{v}` goes inside the macro   Severity: minor
Click the `v`, type `_1`: saved as `\vect{v_1}`, which prints a bold subscript. The caret gives no hint that it is inside. 2 runs.

### F10. `$...$` typed in a paragraph is literal text   Severity: minor
`$x^2$` is written `\$x\textasciicircum{}2\$`; `\(x\)` becomes `\textbackslash{}(x\textbackslash{})`. This looks deliberate (input rules are off). LaTeX authors will type `$` first, and nothing points them to Alt+= or the Math menu.

### F11. Clicking the last pixel puts the caret at the start   Severity: minor
For `E=mc^2`, `\frac{a}{b}` and `\alpha+\beta_1` a click about 1 px inside the right edge puts the caret before the formula, so the next character lands in front. At 60% zoom this gave `_1\vect{v}` and `+u\frac{1}{2}mv^2`. `a+b`, `x` and `f(x)` are fine. Measured at 60% and 146%; only the last pixel at both.

## Scenarios

| # | Scenario | Verdict | Evidence |
|---|---|---|---|
| 1 | Pair macro, first edit | pass | `\pair{a7}{b}` |
| 2 | Pair macro after eleven other formulas | **fail** | F1 |
| 3 | `\ratio` denominator, ArrowRight, `+z` | **fail** | F2 |
| 4 | `\ratio`, End, `+z` | pass | `\ratio{x}{y}+z` |
| 5 | `\ratio` denominator `y` to `w` | pass | `\ratio{x}{w}` |
| 6 | `\sq{z}`, ArrowRight, `+w` | **fail** | F2 |
| 7 | `\sq{2}` to `23` | **fail** | F3 |
| 8 | `E=\sq{2} m`, change `m` | **fail** | F3 |
| 9 | `\vect{v}`, click, `_1` | partial | F9 |
| 10 | `\vect{v}`, ArrowRight or End, `_1` | **fail** | F3 |
| 11 | `\vect{v}`, `x`, ArrowRight, `+1` | pass | `\vect{vx}+1` |
| 12 | `\frac{1}{2}mv^2`: `2` to `3`, `2` to `23` | **fail** | F3 |
| 13 | `\frac{1}{2}mv^2`: `m` to `n` | **fail** | F3 |
| 14 | `\frac{1}{2}mv^2`: add a term at the end | pass | `\frac{1}{2}mv^2+u` |
| 15 | `\SI{300}{\kelvin}`, ArrowRight past K, `+x` | partial | refused with a message; not damaged |
| 16 | `\SI{4.3}{\kelvin}`, End, `+z` | pass | `\SI{4.3}{\kelvin}+z` |
| 17 | `\SI{4.3}`: delete `3`, wait, type `5` | pass | `\SI{4.5}{\kelvin}` |
| 18 | Refused edit: leave, write prose, Source, back | partial | F3 |
| 19 | Undo of a refused edit | pass | status back to "Saved" |
| 20 | Leave a clean formula: Escape, Tab, Enter, ArrowRight, Shift+Tab | pass | caret on the right side each time |
| 21 | Leave a refused formula with the same keys | **fail** | F4 |
| 22 | New inline formula with Alt+= | pass | `\(a+b\)` |
| 23 | `x/y`, `\frac`, `\sqrt`, Greek, `e^{-x}`, `\mathbb`, `\mathrm`, `\cdot` | pass | conventional LaTeX |
| 24 | `(a/b)` and `f(x)` | partial | `\left(..\right)` around every typed bracket |
| 25 | `\text{if so}` with Alt+= | pass | `\text{if so}` |
| 26 | `\text` started from the paragraph | **fail**, once | `\text{$ if $}so`; not repeated |
| 27 | Integral and sum with limits | **fail** | F6 |
| 28 | `\to`, `\le`, `\ne` | **fail** | F5 |
| 29 | `\lim`, `\max` | **fail** | F8 |
| 30 | `$x^2$`, `\(x\)` typed in a paragraph | partial | F10 |
| 31 | Right-edge clicks | partial | F11 |
| 32 | Edit a cell in the middle of a 3-row `align` | pass | only that cell changed; `\label`, `\nonumber`, `[2pt]` and the comment kept |
| 33 | `align`: End, then type | partial | refused, message names Source |
| 34 | `equation` with label, add a term | pass | `E = mc^2+1`, label and indent kept |
| 35 | `equation` with a comment and a line break | pass | `+ \gamma+1`; comment, spacing and break kept |

Counts: 16 pass, 12 fail, 7 partial. Several scenario groups were not run (see Summary).

Limits: 26 was seen once. In headless Chromium `|` typed without Shift was swallowed; with Shift+Backslash it gives `\left|x\right|`, so the first result comes from the test method.

## Look and feel

- At the default 60% zoom formulas are too small to aim at: `\vect{v}` is 5 px wide, a denominator about 3 px high. Maximizing the panel (146%) helps.
- The editing frame is four faint corner marks; at 60% they overlap the lines above and below.
- "Not saved yet" is at the far bottom left, away from the formula.
- App start plus file open took 20 to 45 s with six testers active; not a fair speed measure.

## Note on my own work

I once wrote a test script (`ui.mjs`) into the source tree by mistake, at `apps/web/src/scient/latex/`. I moved it out within minutes, and `git status` was clean before and after the later runs. No source file was changed.
