# Combined review: the LaTeX Visual pull requests

2026-12-25, final. Covers draft PR #1592 ("improve Visual editing and preserve source across
project files", 325 files, +39,181/−4,841) and the eight smaller drafts its author cut from it:
#1602, #1603, #1604, #1607, #1609, #1610, #1611, #1612. None of the nine has changed since 12-23.

## Corrections after the discussion with Astra (2026-12-26)

GPT-6.3 Astra checked this report against the code and the test records
(`astra/POSITION-1.md`, `astra/POSITION-2.md`). The text below is as written on 12-25; read it
with these corrections. What was decided next is in `ready/DECISIONS.md`.

- **Eight blockers, not seven.** A failed background check of the project replaces the open
  paper and its Undo history (T2·F1, T4·F7).
- **451 outcomes were classified**, not 452 (256 pass, 143 fail, 52 partial). One use case has
  no recorded outcome.
- **The 1,339 test cases were counted, not run.** No passing run was established for this review.
- **T5 measured the share of characters that can be edited**, not how faithfully papers are drawn.
  Rendering fidelity is still unmeasured.
- **#1603's keyboard guard is not in the combined tree**, so the hands-on tests say nothing
  about it.
- **T9·F5 (a table row added between two rows)** showed "Draft": the edit was refused in view,
  not silently dropped.
- **Cause B** ("Saved" while work is unsaved) needs owner and context checks beyond comparing
  text, and **cause F** (tests check mechanisms) is stated more strongly than the evidence shows.

## Recommendation

1. **Do not merge #1592, and do not ask for it to be rebased and patched as one PR.** Its core
   idea is sound, but it adds three blockers and makes a fourth worse, reverses two decisions
   already merged on `main`, ships code that only development builds run, and mixes five separate
   pieces of work. Ask for it to be split (section "What #1592 should become").
2. **Merge three extracts once they are updated to `main` and green:** #1607 (labels on pasted
   equations), #1609 (fractions), #1611 (ambiguous PDF jumps).
3. **Merge three after a small change:** #1602 (a damaged recovery entry must not block Discard),
   #1603 (keep the parser fix, drop the keyboard guard that swallows Delete and Backspace),
   #1604 (add a table-drag and a math-drag test).
4. **Hold two:** #1610 (shows wrong citation numbers) and #1612 (edits to a two-argument macro
   are shown and never saved; a macro is replaced by its expansion). Both confirmed in the app.
5. **`main` needs its own fix PR.** Three of the seven blockers and half of all faults found are
   already on `main`. They are not the author's to fix (section "Faults on `main`").

## What this rests on

| Evidence | Size | Result |
|---|---|---|
| Code reviews, Opus 5.6, one per area | 10 reviews of #1592 and the extracts | 3 blockers, 55 major, 81 minor |
| Hands-on tests in a dev app built from #1592 merged into `main` | 9 Opus 5.6 testers in two rounds, 452 use cases | 256 pass, 143 fail, 52 partial |
| Attribution by reading both sides' code | 142 fault rows, about 120 distinct faults | see below |

| Attribution | New in #1592 | Worse in #1592 | Already on `main` | Undecided |
|---|---|---|---|---|
| Round one, 85 rows | 27 | 5 | 40 | 13 |
| Round two, 57 rows | 11 | 6 | 31 | 9 |
| Both rounds, after two corrections | 37 | 12 | 72 | 21 |
| Blocker and major only, same basis | 22 | 9 | 34 | 7 |

The two corrections come from the second reading of round one: the outside-edit lock moved from
"new" to "worse", and one refused math edit from "undecided" to "on `main`". Round two repeats
about twenty round-one faults, so rows outnumber faults. No fault needed the local merge to
explain it.

**The seven blockers**

| Blocker | Where it comes from |
|---|---|
| Escape from a display equation, then one letter, replaces the equation when a figure or equation follows | New in #1592 |
| Edits inside a two-argument macro formula show on the page and are never saved; the header says "Saved" | New in #1592, also in #1612 |
| An equation's Label field hands the cursor back to the equation, so the typed label overwrites the formula | New in #1592 |
| Another program changes a `.tex` with unsaved typing: Visual locks mid-word, the rest of the sentence goes to the chat box | Worse in #1592. `main` locks only when the change lands while a key is pending |
| Typing inside `\ket`, `\bra`, `\braket`, `\set`, `\pmod` shows on the page and is never saved; the header says "Saved" | On `main` |
| Math > Display math writes a blank line inside `\[ \]`; the paper no longer builds | On `main` |
| Undo crashes the editor in a paper with a labelled theorem | On `main` (medium confidence) |

The reviewers' three blockers (rows 1, 2 and 4) were all reproduced in the app.

Limits, all of which matter:
- The app was a development build with the dev-only compiler switched off, so editing followed
  the shipped path. A packaged build was not tested.
- macOS only. No Windows or Linux keys, clipboards or file handling.
- `main` alone was not run. "Already on `main`" comes from reading code; 21 rows stay undecided.
- Round one ran six testers at once and four were stopped when this Mac ran short of memory.
  Round two repeated their areas one tester at a time, to the end.
- Some faults were seen once. Each record says how often.

## Judged from first principles

A Visual editor for LaTeX has to keep six promises. This is how the combined tree did.

**1. The source stays the author's: only what they changed is rewritten. Mostly kept.**
In nearly every accepted edit the change on disk was exactly the edit. Comments, spacing,
unknown commands and `verbatim` survived. Edits to included chapters went to the right file and
no other. Hebrew, Windows line endings, mixed endings, tabs and a missing final newline all came
back exact. Undo returned files byte for byte, including a 68-page paper. This is the PR's real
achievement, and the reviews found the mechanism behind it ("patch, read back, compare, refuse")
sound. The exceptions are specific:
- A macro is replaced by its expansion after ArrowRight (`\ratio{x}{y}` becomes `\frac{x}{y}+z`). New.
- Escape from a display equation, then one letter, replaces the equation. New, blocker.
- A label typed in the Label field overwrites the formula. New, blocker.
- Moving a section moves its `\renewcommand` and `\setlength` with it and changes how other sections print. New.
- Enter inside a macro argument or twice in a caption writes LaTeX that does not compile. Worse / on `main`.
- Math > Display math writes an equation that does not build. On `main`, blocker.
- `\to` typed in full becomes `\top`; pasted text with a backslash and `%` loses its ending. On `main`.

**2. No work is lost. Not kept. This is the weakest area.**
- Formula edits that show and never reach the file, under a "Saved" header: two-argument macros
  (new), `\ket` and its relatives (on `main`), a row added between two matrix rows (on `main`).
- An outside change to a `.tex` with unsaved typing locks Visual. Nothing on screen resolves it;
  close, reopen and "Use recovered" drops the other program's change. Worse.
- An outside change to one chapter makes the whole paper read-only. New.
- Cmd+S during a failed save switches the automatic retries off. New.
- A second window on the same file locks. Worse.
- A refused formula edit stays on screen as if made. No key leaves that formula, so words meant
  for the paragraph go into it unsaved. Partly new.
- Text typed into Edit LaTeX and review comments is lost after an ordinary autosave. New.
- On `main` too: the open paper is replaced by a build error when any project saves during a
  background check, and undo is gone; Cmd+Right at a paragraph's end selects the next block and
  the next key deletes it; Markdown saving stops for good when the typed line is rewritten
  outside three times.
- Settled: closing a window normally loses nothing. Only a crash or forced quit within about
  0.2 s of the last key does.

**3. What is shown is true. Not kept.**
- "Saved" is shown over edits that were not saved (promise 2).
- Citation numbers are Visual's own guess and differ from the PDF even after a good build. New.
- Long raw paragraphs are cut off with no mark, so text looks missing. New.
- Fit width shows body text at 8 px by default, 5 px in a narrow panel, 3.8 px with the file list open. New.
- Page counts are wrong (285 for a 95-page paper). PDF and EPS figures are never shown. Section
  and figure numbers are missing without notice. On `main`.
- Only part of a real paper is typeset and editable: ATLAS 5 %, Perelman 12 %, GPT-4 report 36 %, UMAP 78 %. On `main`.
- Captions, figures and headings are sometimes drawn over each other on opening. Undecided.

**4. Editing is predictable. Not kept.**
One sentence, "This edit is unavailable in Visual. Edit this part in Source.", answers a labelled
heading, a pasted path, a copied list, a cut paragraph and a formula. It never says why or what
would work. New: double-click-drag no longer selects by words, and the first click on Numbered is
ignored. On `main`: one Backspace beside a table deletes the table; Backspace at the start of a
matrix cell flattens the grid; Rows & columns is locked for most real alignments; undo inside a
fraction leaves the caret outside it; arrow keys cannot pass a formula in Hebrew text.

**5. It is quick. Kept once open, not while opening.**
Typed letters appear in 2–10 ms and reach the disk in under a second, in papers of 3,000 lines.
Nothing runs while idle. But the page is blank until the whole paper is ready (1–6 s here,
11 s under load), where `main` shows text as it loads. New. A 1.7 MB paper now opens for editing
and freezes the app for 22 s, with 3 s per key in Source; `main` avoids that only by refusing to
edit anything over 1 MiB.

**6. The design is as simple as the promises allow. Not kept.**
| | `main` | #1592 |
|---|---|---|
| LaTeX editor code, without tests | 100,056 lines | 117,477 lines |
| Checks for "development build" in that code | 2 | 14 |
| Test cases | 868 | 1,339 (limit for one PR: +100) |
| Largest file | 13,377 lines | 15,365 and 16,475 lines |

About 3,700 lines (a second layout engine and a second editor) cannot be reached in the product.
About 140 of the new tests cover code no user runs. `.tex` files now have two undo histories
and six places where unsaved work can live.

## Why the faults happen: six causes

The faults are many, the causes are few. Fixing causes will clear most of the list.

**A. "Refuse when unsure" protects the source and spends everything else.** A refused edit is
left on the screen, the status is ambiguous, the message is generic, and the keyboard is trapped.
Refusal is the right last resort for promise 1. It needs three rules it does not have: a refused
edit is undone on screen or marked on the object itself; the message names the reason and opens
Source at that spot; and the refusal rate on ordinary actions in real papers is measured and kept low.

**B. Staleness is judged too coarsely.** Edit LaTeX and comments are tied to the whole file's
saved revision, so any autosave cancels them. PDF builds and the background check are tied to one
save counter for the whole app, so a save in any project fails them (on `main`). An outside
change anywhere in a file is a conflict for the whole file, and in #1592 for the whole paper. In
each case the fix is the same: compare the text the action depends on, and carry on when that
text is unchanged.

**C. Two versions of the truth.** Development and shipped builds edit through different code.
Visual lays out pages and numbers citations itself, beside the compiler. And "Saved" means "what
the editor would write equals the file", not "what the page shows equals the file", so an edit
the writer drops reads as saved. That one gap is behind three of the worst faults (pair macros,
`\ket`, the middle matrix row). The rule to add: after each edit, what the page shows is checked
against what was written, and a difference shows as unsaved on the object.

**D. One PR, five projects.** Mathematics, saving, page layout, review tools and references have
different risks and different reviewers. Bundled, a blocker in one holds the rest, and the
saving part has to be redone anyway because `main` rewrote that code (journal store, shared
history) while the PR was open.

**E. Merged decisions were reversed without saying so.** Keep-local without asking (#1477) and
the 12 px Fit width floor are gone, their tests deleted or inverted, and the user guide still
promises the old behaviour. `main`'s regression test for the drag fix (#1600) would have been
disarmed by the PR's test helper.

**F. The tests check mechanisms, not promises.** 1,339 cases pass, and two rounds of ordinary
use found about 120 faults, 49 of the 142 rows new or worse in this PR. No test mounts the editor
the way the app does, types, and reads the file back.

## Verdict per pull request

| PR | What it does | Verdict | Condition |
|---|---|---|---|
| #1592 | The whole rework | **Do not merge. Split.** | See next section |
| #1602 | Keeps unsaved drafts through retries and a second view | **Merge after change** | One damaged recovery entry makes Discard do nothing; `main` skips such entries. Fix that, update to `main` |
| #1603 | Verbatim examples no longer parsed as document | **Merge after change** | Keep the parser line and its unit test. Remove the Delete/Backspace guard: it swallows keys silently |
| #1604 | Tells clicks from drags on embedded objects | **Merge after change** | Add a table-drag and a math-drag test. Works with #1600 |
| #1607 | Unique labels on pasted equations | **Merge** | Read `application/x-latex` before `text/plain`, as #1592 does |
| #1609 | Keeps authored fractions through math edits | **Merge** | Safer than #1592's version, which adds a dev-only branch. Does not fix `\frac{1}{2}mv^2` |
| #1610 | Citations from linked BibTeX before a build | **Hold** | Wrong numbers confirmed in the app (macro-wrapped `\cite`, `crossref`). Use the compiler's list when there is one, mark guesses. Has a conflict in one test file |
| #1611 | Declines ambiguous PDF jumps | **Merge** | A style file in the answer should not cancel a good jump |
| #1612 | Keeps reversible macros when editing arguments | **Hold** | Carries the pair-macro blocker, macro expansion after ArrowRight, and refusals `main` does not have (`\sq{2}`, `\vect{v}`, a `\def` macro) |

The six CI failures on the extracts are in Markdown tests they do not touch; `main` has since
fixed all but one (`richCatchUp`).

## What #1592 should become

**Keep, as separate PRs on current `main`:**
1. **Mathematics and macros** (with #1609, #1612). First fixes: the missing guard for
   two-argument macros, no expansion on ArrowRight, the Label field keeping its own cursor,
   refused edits not left on screen, a way out by keyboard.
2. **Saving and recovery** (with #1602). Rebuild on `main`'s journal and single history. Never
   lock typing on an outside change (decision 1). One chapter's conflict stays that chapter's.
   Cmd+S must not stop retries.
3. **Opening and layout.** Keep the worker and caches, which the review found correct. Show text
   as it loads again. Remove the height limit on raw blocks, or mark the cut. Keep the 2 MiB
   limit only if a file that size stays usable.
4. **References and build** (with #1610, #1611). Compiler numbers. Dialogs accept every key and
   label LaTeX accepts (`&`, `$`, `^`, duplicates).
5. **Editing interactions** (with #1603, #1604, #1607). Escape from an equation, double-click-drag,
   triple-click, paste into cell ranges.

**Remove from the PR:**
- The second layout engine and second editor (ScientTeX live, Ink): about 3,700 lines no user reaches.
- Every edit path that only development builds take.
- "Local suggestions": a canned demo in every user's Document menu.
- Local review and Writing checks, until they are designed: comments are refused, detached and
  lost, and Writing checks knows nine English words.
- The Fit width change. Restore the 12 px floor and its tests.
- Section move, unless it checks what a section's settings affect. Today it is refused in most
  real papers and wrong in the rest.

## Faults on `main` worth their own PR

Blockers first. Causes are from reading code; the testers' records have the steps.

| Fault | Cause, where found |
|---|---|
| Typing inside `\ket`, `\bra`, `\braket`, `\set`, `\pmod` is never saved, header says "Saved" | The math library writes these macros back from their original text, so the editor sees no change |
| Math > Display math writes a blank line inside `\[ \]`; the build fails | `displayMathBodyRange` counts both line breaks of an empty equation as leading space |
| Undo crashes the editor in a paper with a labelled theorem | An unguarded position lookup in `statementLabel` |
| The open paper is replaced by a build error during ordinary editing; undo is lost | A failed background check stores an empty result and the editor is removed. The check fails when any project saves a file: one save counter for the whole app |
| PDF build fails with "sources changed" though nothing changed | The same counter |
| An outside change while a key is pending locks Visual | The new text is set aside (`deferredSource`) and only a button that is not drawn releases it |
| Markdown saving stops for good, silently, when the typed line is rewritten outside three times | A second conflict arrives while the first is being settled; neither ends (likely) |
| A row added between two matrix or `align` rows is never saved | The row fits in two places, so the writer refuses |
| Backspace at the start of a cell flattens the grid; Rows & columns locked with a label or comment | The math library's own deletion; an old restriction |
| Cmd+Right at a paragraph's end selects the next block; the next key deletes it | No handling of that key |
| One Backspace or Delete removes a whole table or equation | No guard; the editor library's default |
| Typing refused after Enter at the end of a labelled heading | The new paragraph inherits the heading's label. Likely fix: `keepOnSplit: false` on that attribute |
| `\to` becomes `\top`, `\le` becomes `\leftarrow`, `\ne` becomes `\nearrow` | Missing from the command list, so the first longer match is taken |
| `\max`, `\lim` written as `\operatorname*{\mathrm{max}}\displaylimits` | The reverse mapping compares with `max`, the field returns `\mathrm{max}` |
| Pasted text with a backslash and `%` loses its ending | Any text with a backslash is treated as LaTeX |
| Copying a paragraph and the list after it drops the list | The block copy gives up when the selection ends inside the last item |
| A long author-year reference list becomes hundreds of blank pages | The label column takes its full width and leaves the text none |
| PDF and EPS figures are never shown | Every figure is loaded as an ordinary image; a PDF or EPS fails and leaves an unlabelled box |
| Arrow keys cannot pass a formula in Hebrew text | The exit rule ignores text direction |
| Undo inside a fraction leaves the caret outside it | The better version in #1592 runs only behind a developer switch |
| Switching modes loses the place; Source opens at line 1, PDF at page 1 | The mode switch passes no position |

## Decisions for the owner

1. **Outside changes to a `.tex` with unsaved text.** `main` keeps the author's text and offers
   the replaced version in a notice. #1592 asks, and in practice locks the editor. Neither merges
   the two, though they usually touch different lines. Recommendation: merge when the changes do
   not overlap, offer "Compare versions" only when they do, and never stop typing. Until that
   exists, keep `main`'s rule.
2. **Fit width.** Restore the 12 px floor, or accept a true-to-page view that needs zooming.
   Recommendation: restore.
3. **Review comments, Writing checks, Local suggestions.** In or out of the product now.
   Recommendation: out of this PR; design them separately.
4. **Test growth.** +471 cases against a limit of 100 needs an explicit decision. Splitting and
   removing the unreachable code cuts about a third.
5. **Passing this on.** Nothing has been posted to the PRs. Say whether the verdicts go to the
   author as PR comments, and whether the `main` faults become one fix PR.
6. **Windows run and a `main`-alone comparison.** The combined tree is a local commit. Running it
   on the Windows lab machine means pushing a test-only branch. Not done without a yes.

## Not yet tested

- `main` alone in the app. It would settle the 21 undecided rows; `ATTRIBUTION-2.md` lists the
  exact checks.
- A packaged build; Windows and Linux.
- Files over 2 MiB (`huge.tex`, 9 MB) and the notices for them.
- The desktop app's own quit, a real system crash, closing within 100 ms inside a formula.
- Seven findings of the saving review (A 6, 7, 10–14), three of the math review (D 9, 11, 13),
  and most of the layout and loading reviews (E, G) beyond what the faults above cover.
- Book and chapter numbering against the PDF; 300 formulas scrolled under load.

## Where everything is

Folder: `/Users/yaacov/REPOs/ScientFactory/reviews/latex-visual-prs-20261225/`
- `reviews/` the ten code reviews. `test-record/` the testers' records (T1 to T9),
  `ATTRIBUTION.md`, `ATTRIBUTION-2.md`, and screenshots under `shots/`. `fixtures/` the papers
  used. `test-kit/` the driver and every tester's scripts. `MERGE-NOTES.md` how the 29 merge
  conflicts were settled.
- Dev app: "Scient (Dev) · latex-combined", from
  `/Users/yaacov/REPOs/ScientFactory-worktrees/scient-desktop-latex-combined-20261225`, local
  commit `255da258268` = `main` `70717f682be` + #1592 `688b1e70b9b`. Never pushed. It keeps its
  own accounts and data, and the testers' projects are still in it. Stop it with
  `pnpm dev:app:stop` from that folder.
