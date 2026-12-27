# T1 saving-recovery: stress-test record (in progress)
Claude Opus 5.6, 2026-12-25, combined tree (local merge 255da258268), `scient.compiler=off`.
Working notes so far (final form replaces this):
- F1 outside edit while Visual holds unsaved typing: Visual read-only for good; Open Source, Reload, Cmd+Z, Cmd+S do not release it; Source edits save while Visual stays locked. Only close+reopen then Recovery > Use recovered (which drops the outside edit). 4x.
- F1b Source: conflict line, saving stops, Visual read-only until a choice; md merges both sides without asking.
- F1c chapter in multi: whole root Visual read-only, choice only in chapter tab. 3x.
- Source after a clean outside edit: focus drops to body, next typing goes into the chat composer. 1x
- Failed save: Cmd+S stops retries, never resumes after 18 s; Visual read-only, only Retry works. Without Cmd+S resumes in 1.2 s. Source undo "History unavailable".
- Read-only (0444) file is overwritten silently as folder is writable.
- Cross-view undo/redo (Visual<->Source, across saves) correct, byte-identical (s15).
- CRASH: undo after split paragraph + bold -> "Something went wrong"; RangeError in statementLabel LatexVisualEditor.tsx (doc.resolve(stale getPos), \label command). 2x (s16, s17). History lost after Try again; user keeps half-undone text.
- Crash count now 4x (s16, s17 sec, s17 para, s16 rerun without bold). Trigger: new paragraph (Enter) + text/bold saved, then undo, in a file with a \label'd theorem. Same unguarded doc.resolve exists on `main` (LatexVisualEditor.tsx statementLabel).
- Undo after an outside edit of a clean file: history gone. Visual: Cmd+Z does nothing, no message; Source: "History unavailable".
- Hard close within ~50 ms of last key: Visual typing (17 chars) LOST, nothing offered (2x: s20 0/1). Source typing offered as recovery (2x), used, not offered again after reload.
- "Use recovered" after an outside edit drops the outside edit (shown in the comparison as line 20).
- Source remounts on outside edit: key={nativeHistoryGeneration} FilePreviewPanel.tsx:2023 -> focus lost -> next keys go to chat composer.
- Typing into a Visual that turned read-only also lands in the chat composer (s14 " THREE", s01 stash).
- s19: typing beside an unknown macro refused ("This edit is unavailable in Visual"), characters dropped as typed.
- Mac rebooted 07:34-07:40; test app was down; run resumed after.
