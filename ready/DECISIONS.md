# Decisions: making the LaTeX Visual work ready to merge

Owner, 2026-12-26: "discuss everything with astra and make sure everything is finished perfect and
ready to merge". Decided by Claude with GPT-6.3 Astra in two rounds (`astra/POSITION-1.md`,
`astra/POSITION-2.md`). Nothing here is merged; "ready" gives no authority to merge.

## Shape

1. **One editor PR** on current `main`, replacing #1592 and its eight extracts (#1602, #1603, #1604,
   #1607, #1609, #1610, #1611, #1612). Branch `claude/latex-visual-ready-20261226`.
   - First commit: all of #1592 (head `688b1e70b9b`) on `main`, the contributor as author. The
     provenance check forbids merging a PR branch, so it is one commit. Conflict settlements are in
     its message and in `MERGE-NOTES.md`.
   - Then one commit per removal and per fix, so the owner can revert any one of them.
2. **One small shared PR** for faults outside the editor: the build's "sources changed" counter
   (T6·F9) and its part in the paper being replaced (T2·F1).
3. **#1617 keeps the save-loop fix** (T7·F16). It is the owner's held PR in the Markdown program.
   This work does not copy it. Whichever of the two lands second needs a rebase in
   `markdownPersistenceRegistry.ts` and `persistenceCoordinator.ts`.

## Bar for "ready to merge"

- **A, must be fixed:** the eight blockers (the seven in `COMBINED-REVIEW.md` plus the open paper
  being replaced on a failed refresh, T2·F1 = T4·F7), and inherited faults that destroy text:
  T2·F3–6, T3·F2–6, T3·F8, T4·F5, T6·F10, T7·F12, T9·F6, T9·F11, T9·F13. Undo must give back the
  original bytes.
- **B, fixed or the feature removed:** everything new or worse in #1592.
- **C, compared with `main` on the same file and width first:** the undecided rows. Worse than
  `main` means B.
- **D, on `main` already:** fixed here when the fix is small and certain; otherwise listed in the
  PR as unchanged from `main`. Rendering gaps on `main` (raw source in real papers, PDF figures,
  the reference list) belong to the owner's rendering program and do not hold this PR, once shown
  unchanged.
- Green CI, a packaged run on Windows, the fixed faults re-run by hand in a dev app with a written
  record, and a final Astra review.

Status per fault: `ready/TRACKER.md`.

## Removed from #1592

ScientTeX live layout, the Ink editor and every path only development builds take; Local
suggestions; Local review comments; Writing checks; moving sections; the Fit width change (the
12 px floor and its tests come back); the 2 MiB limit (back to 1 MiB); the generic warning added to
every Word export; the new limit on Find across formatting (Replace keeps its safeguards).

## Design decisions

- **Outside changes to an open `.tex`** follow the owner's merged rule (#1477): the author's text is
  saved against the verified revision, the replaced version is kept and offered, nothing waits for
  a choice, typing is never locked. One chapter's trouble stays that chapter's. Merging independent
  edits is an improvement over `main`, weighed after the rest.
  How it is built (`a0da239748f`, `b571216ef9a`): Visual tells each file session about keys it has
  not handed over, and a change elsewhere waits for them; the `.tex` exception to "author's text
  wins" is gone; Visual stays editable through a conflict or failed save, as Source and Markdown
  do; Cmd+S is an ordinary save. Known limit, to state in the PR: an edit Visual refused and the
  author left open, plus an outside change, makes saving of that file wait until the edit is
  finished or dropped.
- **"Saved" must be true.** Every math macro is either reversible (a serializer that reads what is
  on screen) or locked as one unit, when created, restored and undone. MathLive's `\Bra`, `\Ket`,
  `\Set` stay editable (they save correctly on `main`); `\bra`, `\ket`, `\braket`, `\set`, `\pmod`,
  `\Braket`, `\phase` are locked until a reversible form exists.
- **Escape never inserts text or selects an object.** It leaves a caret between objects, or the
  nearest text position.
- **A failed background check keeps the paper on screen** with its Undo, for the same document
  only; the build target stays empty until the check succeeds.
- **Tests:** one regression test with each fix that guards real loss; none for removed code. Above
  100 net new cases needs the owner's exception.

Decided while fixing, for Astra's final review:

- **Find sees text across formatting; Replace keeps its safeguards** (`7d677c7e7ff`). A match
  that spans bold and plain text is found and counted but Replace skips it.
- **A label not written yet can be referenced**, and keys may hold `& $ ^` (`6c872dddd3b`).
- **Citation numbers come from the last build** when its list covers every cited key
  (`58a466667f6`); before a first build they are Visual's own count, as on `main`.
- **A paragraph Visual cannot edit is shown whole**, not in a scrolling box (`96e0cbdc7ac`). A
  block taller than a page then overflows its page.
- **An open Edit LaTeX field is tied to its file, range and owner, not to the revision on disk**
  (`cb71eecb7da`), so an autosave no longer refuses Apply.
- **Escape in Edit LaTeX is Cancel** and drops the draft without asking (T6·F14, kept as built).
- **Typing on its way to the file is not a warning** (`f1e0d26515b`): the header shows "Draft"
  or "Saving…" without the amber mark; only a problem to settle is a warning.
- **An unreadable recovery entry is kept as stored** and the readable ones beside it can be
  settled (`03ecd0a1529`).
- **Numbered off removes the equation's label with its number** (`24dea35106c`), unless the text
  refers to the label: then it is refused with the reason (`56b357430ad`).
- **A press on the editor's tools keeps the selected object** (`24dea35106c`), so tools do not
  move under the pointer.
- **Double-click and drag is followed by Visual itself** (`67a5b93cd5f`).
- **Source keeps caret and focus across the remount an outside edit causes**, and Undo works
  while a save fails (`4142f064b7d`, in `FilePreviewPanel.tsx`, a shared file). Kept as built:
  undo history ends at an outside edit.
- **Cmd+S returns the focus to the field it was pressed in** (`844d354644f`).
- **A file that changes during a read is read again on the server**, up to three more times; only
  a file over the limit is "incomplete" (`81bbd4f9976`, shared server code, replaces #1592's rule
  that reported it as truncated).
- **Leaving a file with a failed save** stays as on `main` (the guard reveals the file's notice,
  with a test that asserts no toast). The `.tex` conflict route into it is gone.
- **A long reference label wraps** in at most 35 % of the line (`e8cb78eec17`).
- **Backspace or Delete beside a table, figure, equation or verbatim block selects it first**; only
  a second, fresh press removes it, and a held key never does (builder K, `b2c3f24ba5a`).
- **Enter at the end of a heading starts a paragraph without the heading's label or star**
  (builder K, `2595e4c60ab`).
- **Cmd+Left and Cmd+Right stay at the paragraph's own edge** (builder K, `d185fa3cb46`).
- **Enter is refused, with the usual "Edit this part in Source" notice, where a blank line would
  end a TeX argument**: a macro's short field, class title fields, and a second line break in a
  caption, title, date or link text. The abstract keeps paragraphs (builder K, `641f05290d2`,
  `dbaae62541a`).
- **The PDF build failing with "sources changed" stays as on `main` for now.** Draft PR #1675
  narrows the save count to the workspace, and Astra found two ways that lets a stale build or
  export through (a hard-linked file saved from another workspace; a paper that inputs a file
  from another project). The second needs the recorder to keep inputs outside the workspace,
  which is more than a small fix. One person meets the fault rarely (it needs a save elsewhere
  during the seconds a build runs), so the safe app-wide count stays and #1675 is parked with
  the findings written in it.

- **A formatting shortcut right after Shift+Arrow acts on the range the author sees** (builder K,
  `8b1711a4544`; the range-only read it needs restored in `9994314fd44`). This was the cause of
  the intermittent Undo test above a labelled theorem.
- **A click in a line that is not drawn yet keeps the caret where it points** (builder K,
  `a3c32934f38`): the editor reads the caret before the line is hidden again. The test from
  `main` (`404c0615b6a`) had failed on the branch since the rebase.
- **Numbered off on a labelled equation is saved** (builder M, `ea8a6e01d8b`): the edit planner
  now drops the single outer label with the number.
- **Edits beside a numeric fraction, a root or a root macro are kept** (builder M, `1d14ab956d8`),
  and a fraction, second limit or script typed onto a formula (`5237c8b1bf1`). Comments,
  author-only groups and ambiguous places are still refused.

- **The footer at 540 px and less** (builder K, `d036c39fac6`): the fields keep their width, the
  position text truncates first, the word count leaves the line when it does not fit whole, and
  at 500 px and less the options stand 2 px apart. For a table at 480 px neither is shown.
- **A repeated click keeps what it selected, and a word drag stays by words across a formula**
  (builder K, `165608292e6`). Left as is: a fourth fast click briefly selects up to the formula.
- **Text with a blank line pasted into a caption or a short macro argument is refused**, with the
  usual notice (builder K, `2b3eaafef24`). In a macro's short title any pasted line break is
  refused. Dropping text was not tested.
- Builder K checked that Backspace and Delete right after Shift+Arrow act on the range the author
  sees in the shipped editor (`syncBeforeMotion` in `latexWritingKeys.ts`; 8 of 8 forced cases).

Open points for the final Astra review:

- **Edit LaTeX Apply over a part that changed outside** (builder K, from reading `a0da239748f`,
  not from a test): in the full app Apply can write the author's draft over the changed part and
  then offer the other version back. That is the owner's rule for outside changes (#1477), but it
  differs from the Edit LaTeX panel's own refusal ("The source or its owner changed. Copy this
  draft…"). Decide which holds and test it by hand.
- **Seen by builder K in the document writer only, not in the app:** in a CRLF file, a paragraph
  added to a macro's long argument is written with LF line ends. Check in the hands-on re-test;
  list it if it shows.

## Test growth (2026-12-27, with Astra)

The gate allows 100 new test declarations and 40 s of CI time; the branch had +357 and +79 s.
Astra read every added test against the keep bar (`astra/TEST-TRIM-AUDIT.md`) and found 149
declarations to remove: about 45 plain deletions (layout, focus, call counts on mocks, scheduling
constants, duplicates at another layer) and about 105 by folding cases with one body into tables
or moving them into an existing test. Decided:

- Apply the list. Plain deletions are on the branch (`1a6de850e31`, 357 → 320 by the gate's
  count). Folds, moves and the five weak assertions Astra named go to Windows builder T, which
  runs each file before and after and breaks one row per new table to see it fail.
- Do not go below what the list leaves (about 197 after the removal builder's eleven) by packing
  unrelated data-loss tests into large tables. The remainder is the owner's `test-growth-ok`
  decision, with this line in the PR: "Test growth: LaTeX Visual adds source-preserving editing
  across equations, macros and included files, with focused regressions for lost input, stale
  writes, recovery, conflicts, exact undo and PDF-sensitive source changes."
- Time: Astra's estimate after the list is 31 to 49 s. CI decides; if it stays above 40 s, the
  next cut is more mounted rows in `mathReadingNodeView` and `latexCorpus`.

Commit ids in this file and in `TRACKER.md` from before 2026-12-27 are from the branch before its
rebase onto `e3e291058c0`; the same commits are on `claude/latex-visual-ready-20261227` under new
ids, in the same order.

## Where work runs

This Mac: editing, commit hook, seam and provenance checks. Type-checks, test files and dev-app
runs: the Windows machine `yaelbit_labpc3` (checkouts under
`C:\Users\yaacovc\AAA-REPOS\ScientFactory-worktrees\`) and CI.
