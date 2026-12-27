# T7 saving-recovery: stress-test record
Tester Claude Opus 5.6, 2026-12-25, app: combined tree (local merge 255da258268), `scient.compiler=off`,
`scient.live` / `scienttex` / `compactMath` unset, 1500 x 950, light (one dark check). Headless Chromium, one window at a time.
Scripts: `test-kit/T7/` (`p*.mjs`), raw logs: `test-kit/T7/out/`, screenshots: `test-record/shots/T7/`,
fixtures: `fixtures/T7/` (projects T7-main, T7-lab, T7-crash, T7-multi, T7-files, T7-big; pristine copies in `fixtures/T7/pristine`).

## Summary
41 scenarios: 15 pass, 22 fail, 4 partial, 0 blocked. 20 faults: 2 blockers, 9 major, 9 minor.
In ordinary use without outside edits, saving held up: 2,000 characters typed fast, 30 undos and redos, all line-end styles, switching and closing at once all kept every byte. Trouble starts when something else touches the file, or when a save fails.

Worst first:
1. F1: an outside edit during typing locks Visual, and the rest of the sentence goes to the chat box.
2. F2: Undo can crash the file panel in a paper with a labelled theorem.
3. F16: Markdown can stop saving for good with nothing on screen.
4. F3 and F4: an outside edit to one chapter makes the whole paper read-only, and a file in conflict cannot be left.
5. F5: `Cmd+S` during a failed save ends automatic retrying.
6. F12: `Cmd+Right` at a paragraph's end, then a key, deletes the next block.
7. F6, F7, F8, F13: "Use recovered" drops the outside edit; Source loses focus to the chat box; undo stops at an outside edit; a second window locks.
8. Minor: F9, F10, F11, F14, F15, F17, F18, F19, F20.

I found no fault that points to a merge mistake. This is from reading the code and MERGE-NOTES; neither `main` nor a shipped build was run.

T1's findings: 1, 2, 3, 5, 6, 7 and 8 confirmed. 4 corrected: closing the window normally loses nothing; only a crash or forced quit within about 0.2 s of the last key does.

Review A's findings:
- Confirmed: 1, 4, 5, 8, 9 and 15.
- 2: confirmed when the same line is changed three or more times, and worse than described (F16). Not seen when the outside change is elsewhere.
- 3: confirmed for Markdown with a different message (F18); not seen for `.tex` in one run.
- Refuted: none.
- Not tested: 6, 7, 10, 11, 12, 13, 14.

Could not test, or did not: the desktop app's own quit, a real system crash, `main` and shipped builds for comparison, Windows and Linux, `big2.tex` in Visual, the file notice's "Details" menu for a deleted file, recovery notices in dark mode.

## Faults

### F1. An outside edit while the author is typing locks Visual, sends the rest of the sentence to the chat box, and offers no choice.   Severity: blocker
Steps: open `a16.tex` in Visual, type a sentence at normal speed (55 ms per key); halfway, another program appends a word to a different paragraph of the same file.
Expected: both changes kept (as Markdown does), or a clear question with the author's text safe.
Observed, step by step:
1. Visual stops taking keys in the middle of a word. The paper shows `First paragraph alpha. the quick brown fox jumps o`. Focus moves to the chat box, which receives `er the lazy dog and keeps going`; one letter (`v`) is in neither place. The send button lights up.
2. Header: orange "File changed". Red chip "Edit pending" once a key is refused. Bottom line: "The source changed elsewhere. Your unsaved writing is retained here; resolve the source change before saving." with "Open Source". Nothing on screen resolves it.
3. Ways out tried: `Cmd+Z`, `Cmd+S`, clicking and typing: refused, Visual is read-only from then on. "Open Source": Source shows the outside version **without** the author's sentence; typing there saves to disk, but the header still says "File changed" and Visual stays locked and keeps showing the old text (neither the outside edit nor the Source edit). PDF and back: same. "Reload file from disk": nothing happens.
4. What does work: close the file tab and open it again (or reload the window). Then "Recovery / Unsaved changes" appears; "Use recovered" puts the author's text back **and removes the outside edit** (F6). `Cmd+Z` after it swaps back to the outside version. No route gives both.
Source on disk after step 1: line 20 `Closing paragraph omega. OUTSIDE`; the author's words on line 8 are not saved.
The lock has two forms, by timing after the last key (each measured, `p02`):

| Outside edit arrives | What the author gets |
|---|---|
| while typing, or 0 ms after the last key | locked, no choice (above): 9 of 10 runs |
| 50 to 400 ms after the last key | locked, closed line "File changed on disk. Compare versions" with two choices |
| 700 ms or later (text already saved) | merged view, nothing asked |

In the second form the choices are "Save my draft over this version" (disk loses the outside edit, nothing says so) and "Use disk and keep my previous draft for this session" (author's text leaves the page; then **two** notices offer it: "Review changes" and "Review previous draft", and the header stays on "Recovery").
Starting in **Source**: same sequence, typing continues in Source and is kept on screen, but saving stops until the author opens the closed line and chooses one side (4 of 4).
Same sequence in a **Markdown** file of the same project: both sides are merged and saved with no question; also with an append every 400 ms during 11 s of typing (27 appends, 120 characters, all present).
Screenshots: `p04-Visual-a16.png`, `p01-look-The .png`, `p01-keys-2.png`, `p01-source-3.png`, `p01-close-3cmp.png`, `p02-Visual-50.png`. Reproduced: 10 times in Visual, 4 in Source.
Cause, first form: `LatexVisualEditor.tsx` `adoptOwnerSource` (10510-10551) sets the new source aside while typing is pending (`deferredSource`). It is released only by a "Discard"-type button that is drawn when `unsynced` is set (about 15090), which this path does not set, so no button appears. `main` (70717f682be) has the same `deferredSource` code and the same message, so this form is probably **not new in #1592**; I could not run `main` to check.
Cause, second form: `markdownPersistenceRegistry.ts:466` switches off "keep my text" for `.tex`. That is new in #1592 (`main:737` has no such exception). It is review A's finding 1.
MERGE-NOTES keeps the #1592 rule on purpose, so neither form comes from a merge mistake. Shipped build: same (no `import.meta.env.DEV` on this path).

### F2. "Something went wrong" on Undo in a paper with a labelled theorem.   Severity: blocker
Smallest file (`fixtures/T7/pristine/m2.tex`): one paragraph, a two-item list, `\renewcommand{\arraystretch}{1.3}` in the body, `\begin{theorem}\label{thm:a}…`.
Shortest keys: caret at the end of the paragraph, `Enter`, type a word, select it and `Cmd+B`, wait for "Saved", `Cmd+Z`, `Cmd+Z`. The second undo replaces the whole file panel with "Something went wrong." and "Try again" (no file name, no reason).
In `structure.tex` one `Cmd+Z` is enough, and it also crashes without bold after a longer run of edits (T1's 30-edit chain, 6th undo).
Controls that do not crash: no `\label` on the theorem (`d6`), no list (`g3`), no `\renewcommand`/`\setlength` line (`g5`, `m6`), no Enter (`wBS`).
Console: `RangeError: Position 53 out of range … at ResolvedPos.resolve … at LatexVisualEditor.tsx (statementLabel) … useLatexReferenceState … <LatexInlineCommandView>`.
Disk: never damaged. At the crash the file holds the state of the last undo that was saved: identical to the original on `m2`; on `structure.tex` it keeps half-undone text (`…changes se w12 w12` / blank line / ` w12ttings.`).
After "Try again": Visual opens again with that text, status "Saved"; the undo history is gone (`Cmd+Z` does nothing), so the author cannot finish undoing and must repair by hand.
Reproduced: 17 crashes over 12 files (keyboard only); T1 saw 4 more. Screenshots `16-undone.png`, `p05-again-m2.png`.
Cause: `LatexVisualEditor.tsx:2094` calls `current.state.doc.resolve(position)` with a position from `getPos()` that is stale while undo swaps the document; the position lies past the end of the shorter document. A range check is missing. `main` has the same unguarded line, so this may not be new; I could not run `main`. Not a merge fault. Shipped build: same code.

### F3. Outside edit to an included chapter: the whole paper's Visual becomes read-only.   Severity: major
Steps: open `main.tex` of T7-multi in Visual, type in the Introduction (lives in `chapters/intro.tex`), another program edits that chapter.
Observed: header "Not saved", red chip "Save failed" (nothing failed to save; the file changed). Every chapter in the root's Visual is read-only, typing in Methods is refused silently. Only hovering the chip says "Could not save chapters/intro.tex. Open its Source view to resolve the save." The root's own Source view offers nothing. The choice exists only after opening `chapters/intro.tex` in its own tab, and keeps one side only. After choosing, the root's Visual works again.
Same result whether the outside edit lands 0 or 200 ms after the last key. Reproduced: 3 times (`p06`, `p07`). Screenshots `p06-200-1.png`, `p06-0-3.png`, `p07-hover.png`.
Cause: `LatexProjectVisualEditor.tsx:357-368, 1308`. Not a merge fault. Shipped build: same.

### F4. A file with a conflict or a failed save cannot be left, and nothing says why.   Severity: major
Steps: bring a `.tex` into the "Compare versions" state (F1, second form) or "Not saved" (F5).
Observed: clicking another file in the list, "New tab", "New thread" and the tab's own close button all do nothing: no message, no dialog. The author sees a dead panel. Resolving the conflict releases it.
Expected: the reason and the choice are shown when the author tries to leave.
Reproduced: 4 of 4 routes in `p03`; also seen in `p02` and `p11`. Screenshots `p03-otherfile.png`, `p03-close.png`. The guard is `useMarkdownPersistenceGuards.ts` (attention files); Markdown rarely meets it because it never stays in conflict. Shipped build: same.

### F5. Cmd+S during a failed save switches retrying off for good.   Severity: major
Steps: folder and file unwritable, type in Visual, `Cmd+S`, make them writable again.
Observed: "Couldn't save: the file is locked or protected" with Retry; Visual turns read-only and further typing goes to the chat box. After the folder is writable again nothing is saved: watched for 36 s, and a second `Cmd+S` does not save either. Only "Retry" does (Source: also one more typed character).
Without `Cmd+S`: saving resumes by itself 0.1 s to 9 s after the folder is writable (retry delays 0.25, 1, 3, 10, 30 s).
In the first 2 s the header says "The project still has unsaved changes. Check the included files for save notices.", for a file that includes nothing.
Reproduced: 2 times in Visual with `Cmd+S`; without it, 3 of 3 resumed (one more run was stopped after 8 s, inside the retry delay). Screenshots `p10-viscmds-2.png`, `p10-vislong-2.png`.
Cause: `ScientLatexSurface.tsx:2002` uses `flushNow({ stopOnConflict: true })`; `persistenceCoordinator.ts:728-747` then refuses while an error stands with no timer. Not a merge fault. Shipped build: same.

### F6. "Use recovered" removes the outside edit.   Severity: major
After F1 or a crash plus an outside edit, "Use recovered" writes the author's whole old file. The comparison does show it (line 20, `Closing paragraph omega. OUTSIDE` in red), but the button's name says nothing about a loss, and there is no way to keep both. `Cmd+Z` straight after brings the outside version back and drops the author's text. Reproduced: 2 times. Screenshot `p01-close-3cmp.png`.

### F7. In Source, an outside edit moves the author's next words into the chat box.   Severity: major
Steps: Source, type, wait for "Saved"; another program edits the file; keep typing without clicking.
Observed: the outside edit appears in 0.2 s, focus drops to the page body, and the next word is typed into the chat box (`TWO`) while the header says "Saved". The author must notice that the caret is gone and the chat box is filling. In Visual the caret stays and typing continues correctly.
Reproduced: 2 of 2. Screenshot `p12-Source-2.png`.
Cause: `FilePreviewPanel.tsx:2023` gives the source editor `key={nativeHistoryGeneration}`, so handing the history back remounts it. The prop is #1592's; `main` has no such key. The merge kept and bridged it (MERGE-NOTES), so check this one on #1592 alone as well. Shipped build: same.

### F8. Undo stops at an outside edit, and in Source while a save is failing.   Severity: major
- Visual: after an outside edit of a saved file, `Cmd+Z` undoes only what was typed since. Earlier typing cannot be undone and there is no message (2 of 2).
- Source: the same, with "History unavailable" (2 of 2).
- Source with "Not saved" standing (after Visual has been open, which is the default view): `Cmd+Z` does nothing and shows "History unavailable" (2 of 2: after `Cmd+S`, and after autosave failed by itself). Before the notice appears, undo works.
Screenshots `p12-Visual-3.png`, `p12-Source-3.png`, `p11-a10.png`. Cause: `ScientLatexSurface.tsx:2880-2924` requires no error and no conflict. The merge's undo bridge meets this path; `main`'s own document history is not used here. Shipped build: same.

### F9. A crash or forced quit loses the last moments of typing in Visual.   Severity: minor
A normal window close loses nothing, at any delay, in either view (the app saves on `pagehide`). When the page or the whole browser ends without that:

| Last key to end | Window closed, Visual (x3) | Window closed, Source (x3) | Page crash, Visual | Page crash, Source | Browser quit, Visual |
|---|---|---|---|---|---|
| 0 ms | 0 lost | 0 lost | **16 of 16** (x3) | 0, 2, 2 of 16 | **16 of 16** (x2) |
| 50 ms | 0 | 0 | **16 of 16** (x2) | 2 of 16 | **16 of 16** |
| 100 ms | 0 | 0 | **16 of 16** | 2 of 16 | **16 of 16** |
| 200 ms | 0 | 0 | 0 | 0 | 0 (long text) |
| 400 ms | 0 | 0 | 0 | not run | not run |
| 800 ms | 0 (saved) | 0 (saved) | 0 (saved) | not run | not run |

The burst was 16 characters at 15 ms per key. In longer typing the loss is the tail: 5, 9 and 10 of 120 characters at 15 ms, 0 of 31 at 30 ms.
So T1's "typing in Visual is lost" is right for a hard end and limited to about the last 0.2 s; it is not "closing the window". Nothing tells the author that something is missing.
Cause: the recovery copy is written after 120 ms of quiet (240 ms for files over 32 KB), at the latest after 1 s of non-stop typing (`editorBackgroundTask.ts`, `LatexVisualEditor.tsx:7931`). `main` uses the same timer. The desktop app's own quit was not tested.

### F10. Saved text is announced as unsaved after reopening.   Severity: minor
Close the window within 200 ms of the last key and open it again: the text is on the page and on disk, yet the header says "Recovery" and the bar "Unsaved changes" opens to "No differences from the file." with only Copy and Discard. At 0 to 100 ms the same action asks the author to restore the text instead. Reproduced: 5 times. Screenshot `p08-Visual-kill-a01-0.png`.

### F11. A read-only file is overwritten without a word.   Severity: minor
`chmod 444` on the `.tex`, folder writable: typing in Visual saves over it, status "Saved", the mode stays 444. Replacing the file through its folder makes this possible; an author who locked a submitted version would not expect it. Reproduced: 1 time by me, 1 by T1. The server checks write access only on another path (`WorkspaceFileSystem.ts:940`).

### F12. `Cmd+Right` at the end of a paragraph selects the next block, and the next key deletes it.   Severity: major
Found by accident; it belongs to tester T3's area. Steps (`d6.tex`, Visual): click at the end of "Obvious.", press `Cmd+Right` (go to end of line, already there), type `ZZ`.
Expected: the caret stays; `Obvious.ZZ`. Observed: the verbatim block below is selected and replaced.
Before: `\begin{verbatim}` / `raw   text  \that{must} stay % as is` / `\end{verbatim}`. After: `ZZ`.
When the next block is a display equation, the text goes into the equation: `\[ a = b + c \]` becomes `\[ a = b + cZZ \]`. From the middle of a line the key works correctly. `Cmd+Z` restores the block.
Reproduced: 4 times (p14 twice, p15 twice). Screenshot `p15-verbatim.png`. Cause not traced. Shipped build: unknown.

### F13. Two windows on one file: typing in one soon after the other locks the second.   Severity: major
Steps: same `.tex` in two windows; type in window 1, then in window 2.
- 1 s between them: both texts saved and shown in both windows (0.1 s).
- 600 ms, 400 ms, 300 ms or 0 ms between them: window 1 saves; window 2 is held or in conflict as in F1, becomes read-only, and twice also said "The local recovery copy could not be stored. Keep this document open until its workspace save succeeds."
Window 2's text survives closing and reopening it: once kept as a conflict, once offered as recovery with the last letter missing. "Use recovered" would remove window 1's text (F6).
`Cmd+Z` in window 1 after window 2 has saved does nothing (F8).
Reproduced: 5 of 5 below 1 s. Screenshots `p17-w2.png`, `p23-w4.png`. Cause: same as F1; each window's save is an outside edit to the other. The recovery message comes from the shared slot in `visualDrafts.ts:90-100`. Shipped build: same.

### F14. Hiding the panel right after typing leaves the words unsaved while it is hidden.   Severity: minor
Steps: type in Visual, hide the right panel at once. Observed: not on disk after 9 s; saved as soon as the panel is shown again. Closing the window meanwhile did not lose the text, and nothing asked. With 300 ms before hiding, or from Source, it saves in 0.1 s.
Risk: an agent or a build started from the chat reads the old file. Closing the tab, switching file and switching mode are all fine (0.1 to 0.6 s).
Reproduced: 3 of 3 at 0 ms. Script `p25`, `p19`.

### F15. File deleted or renamed with unsaved words: no way to keep them, and saving does not resume.   Severity: minor
Observed: "This file is no longer at this location" with "Retry read", Visual read-only, typing goes to the chat box. The words stay on the page, but unlike a failed save there is no "Save a copy" button. When the file comes back, Visual unlocks but the words stay unsaved: 20 s watched, header "Visual has input that has not reached the project file". One more typed character saves everything.
Reproduced: 3 of 3 (delete twice, rename once). Screenshots `p24-details.png`, `p24-back.png`. With nothing unsaved the file reloads by itself correctly.

### F16. Markdown: when another program rewrites the line being typed on, saving stops for good and nothing on screen says so.   Severity: major
Steps: open a short `.md`, type at the end of a paragraph (80 ms per key); every 700 ms another program changes a word on that same line, three or more times.
Expected: the author's text is saved within seconds, or a notice.
Observed: nothing typed ever reaches the file. After typing stops and the outside changes stop: 45 s later still unsaved, no notice, no header status. One more key: no save. `Cmd+S`: no save. Reloading the window first asks for confirmation, then brings the text back with "File changed on disk / Review changes"; the file still has none of it.
On disk afterwards: `First paragraph X2 alpha.`; on screen: `First paragraph alpha.zzz…` (61 letters).
Reproduced: 4 of 4 with 3, 3, 7 and 19 outside changes. With 1 and with 2 changes the text was saved (one run each), and the outside change to that line was replaced with no notice on screen. Changes elsewhere in the file (scenarios 5, 6) are merged correctly.
Screenshots: `p21.png`, `p30-n09.png`, `p30-n09-reload.png`. Scripts p21, p30, p32.
Cause (suspected, from reading): #1592 added an edit-version check to the "keep my text" read (`persistenceCoordinator.ts` 1480-1487), which is review A's finding 2. That alone should retry after 10 s and show "The file changed and couldn't be replaced."; neither happened, so the automatic attempt probably never finishes (`keepingLocal` stays set, 939-975). That surrounding code is also in `main`, so I cannot say whether `main` or a shipped build has the fault. Test `main` before blaming the merge. No dev-only switch found on this path.

### F17. A 1.15 MB paper never opens in Visual.   Severity: minor
`big1.tex` (1,149,845 bytes, 411 pages): "Preparing equations and pages…" with "Retry Visual / Open Source" was still there when the runs ended, at 58 s and at 170 s. The header says "No compiling document found" although the file has `\documentclass` (probably the 1 MiB read limit, `WorkspaceFileSystem.ts:73`; not traced).
Source works, with freezes: typing 4 to 7 characters blocked for 3.0 s, 0.3 s and 4.1 s; saved 3.0, 1.9 and 0.3 s after the last key; only the typed words changed. In two runs the "Source" button did not react within 8 s while Visual was preparing.
`big2.tex` (2,093,985 bytes, just under 2 MiB): in Source two saves took 1.1 s and 0.7 s, file correct. In two earlier runs Source could not be reached (8 s and about 60 s limits). Visual was not measured for this file.
Screenshots: `p27-big1.png`, `error-p20.mjs.png`, `p35-2.png`. Not a merge mistake as far as I can see; `main` not compared.

### F18. Markdown: "This file couldn't be refreshed" stays after the other program has finished.   Severity: minor
Steps: open a 340 KB `.md`, rewrite it in a tight loop for 4 s.
Observed: the notice appears after about 3 s and the page keeps an old version. 15 s after the last write it is still there; one further calm write does not clear it. "Retry read" does.
Reproduced: 2 of 2. The same loop on a 170 KB `.tex` ended on the newest version with no notice (1 run). Screenshot `p28-t1.png`. This is review A's finding 3, with a different message from the one it predicts. New in #1592 according to the review; I did not run `main`.

### F19. One damaged entry in the recovery store makes "Discard" do nothing.   Severity: minor
Steps: leave an unsaved draft, put `null` first in its `…:recovered:…` list in browser storage, reload.
Observed: "Discard" leaves the offer in place. "Use recovered" puts the text in the file, but the bar stays: "No differences from the file. The source changed. Close and reopen this comparison…", header "Recovery".
Reproduced: 2 of 2; without the damage "Discard" works (1 control). Screenshot `p29-2.png`. Review A finding 8, which says #1602 has it too. Needs damaged storage, so rare.

### F20. A chapter's saved text is announced as unsaved in the chapter's own tab.   Severity: minor
Steps: in the root's Visual, type in a chapter, pause 320 ms, type again, `Cmd+S` 60 ms later. Reload, then open the chapter in its own tab.
Observed: the save is correct (both words on disk in 0.1 s), but the older draft stays in browser storage (3 of 3). The root opens clean; the chapter's own tab shows orange "Recovery" and "Unsaved work needs review" (1 run). Accepting an old draft could remove saved words; I did not try it.
Screenshot `p34.png`. Review A finding 9, which says `main` has it too.

## Scenarios
| # | Scenario | Verdict | Evidence |
|---|---|---|---|
| 1 | Outside edit in mid-typing, Visual | fail (F1) | p04, 2 of 2 |
| 2 | Same, Source | fail (F1) | p04, 2 of 2 |
| 3 | Same, 0 to 700 ms after the last key | fail to 400 ms, pass at 700 | p02 |
| 4 | All ways out of the lock | fail (F1) | p01 look, keys, source, reload, close |
| 5 | Same sequence in Markdown, other paragraph | pass, both sides kept | s07 |
| 6 | Markdown, append every 400 ms while typing | pass | s07 |
| 7 | Outside edit in an included chapter | fail (F3) | p06, p07 |
| 8 | Leave a file in conflict | fail (F4) | p03 |
| 9 | Undo after split and bold, about 30 small files | fail (F2) in 12 files | p05 |
| 10 | Close the window 0 to 800 ms after the last key, Visual | pass; F10 | p08 |
| 11 | Same, Source | pass | p08 |
| 12 | Page crash and browser quit, same delays | partial (F9) | p08, p09 |
| 13 | Failed save, no Cmd+S, Visual and Source | pass, resumes | p10 |
| 14 | Failed save with Cmd+S | fail (F5) | p10, p11 |
| 15 | File mode 0444 | fail (F11) | p10 |
| 16 | Outside edit of a saved file, type on, Visual | pass | p12 |
| 17 | Same, Source | fail (F7) | p12 |
| 18 | Undo across an outside edit | fail (F8) | p12 |
| 19 | Undo in Source during a failed save | fail (F8) | p11 |
| 20 | 2,000 characters at 15 ms, Visual, plus a burst of 500 | pass: every character in order; "Saved" never shown while behind (379 samples); disk at most 183 characters behind | p13 |
| 21 | Same, Source | pass (596 samples, at most 26 behind); typing slow, see Look and feel | p13 |
| 22 | 30 edits, undo all, redo all (file without the F2 trigger) | pass: 21 undo steps, byte-identical; redo identical | p14 |
| 23 | Same with a labelled theorem | fail (F2) | s16 |
| 24 | Two windows, 1 s apart | pass | p17, p22 |
| 25 | Two windows, up to 600 ms apart | fail (F13) | p17, p22, p23 |
| 26 | File replaced as `git checkout` does, nothing unsaved | pass, new text shown | p18 |
| 27 | Same with unsaved words | fail (F1) | p18 |
| 28 | File deleted or renamed, nothing unsaved | pass, clear message, reloads when back | p18 |
| 29 | Same with unsaved words | fail (F15) | p18, p24 |
| 30 | Byte-order mark; no final newline; CRLF; mixed line ends | pass in Visual and Source: only the typed word changes; Enter writes the file's own line end | p16 |
| 31 | Switch file, close tab, switch Source/Visual 0 and 150 ms after typing | pass, on disk in 0.1 to 0.6 s | p19 |
| 32 | Hide the panel at once after typing | fail (F14) | p19, p25 |
| 33 | 1.15 MB paper in Visual | fail (F17) | p20, p27 |
| 34 | 1.15 MB paper in Source: open, type, save | partial (F17): saves correctly, freezes up to 4 s | p26 |
| 35 | Just under 2 MiB in Source: open, type, save | partial (F17): saved in 1.1 and 0.7 s; two earlier runs did not reach Source | p20, p26, p35 |
| 36 | Markdown, same line changed outside once or twice while typing | partial: author's text saved, the outside change replaced without a notice | p30 |
| 37 | Same, three or more times | fail (F16) | p21, p30, p32 |
| 38 | Markdown rewritten in a tight loop | fail (F18) | p28, p31 |
| 39 | `.tex` rewritten in a tight loop | pass | p28 |
| 40 | Damaged entry in the recovery store | fail (F19) | p29 |
| 41 | Chapter: type, pause, type, Cmd+S, reopen | fail (F20) | p33, p34 |

## Look and feel
- A chapter heading overlaps the first line under it ("Methods" over "We integrate…"), light and dark: `p06-200-1.png`, `p33-dark.png`.
- The contents list prints over the paper's title and author: `p34.png`.
- A table caption prints over the next paragraph (`p15-verbatim.png`); a run-in heading overlaps its own text.
- The locked state looks almost like the normal page. The only signs are a small orange header word and one grey line at the bottom, while the chat box quietly takes the keys.
- "Save failed" is shown when nothing failed and the file merely changed outside.
- In a paper with a single file the header can say "Check the included files for save notices".
- The crash panel names neither the file nor the reason.
- Markdown files show no saved or unsaved status at all, which is why F16 is invisible.
- Source is slow to type in on a 2,000-character line: 36 ms per key against 20 ms in Visual, and a burst of 500 characters took 4 s against 0.5 s.
- Typing at the end of a paragraph that is followed by a `%` comment line puts the words on the comment's line, before the `%`. The result is correct, but the source looks untidy.
- Dark mode, one check: panel and controls are readable, the page stays white. No new fault seen. The recovery and conflict notices were not looked at in dark mode.
