# T3 alignment through d713ef6f180 on 2026-12-20

## Boundary

- Owned base: `1e15fd88ae070f1f6d0bc92428d6f6f805e6894b`.
- Previous official boundary: `f887baaea9d1d1b05dafc788e8058f692e05e3b6`.
- Frozen official target: `d713ef6f1804eb46abe4249b7992449b4c3bd8a8`, no tag at the target (nearest reachable: `v0.1.18-nightly.20261219.6478`).
- Range: 378 official commits, 727 incoming paths, 348 same-path overlaps with Scient, 84 initially unmerged paths.
- Literal integration merge: `aee47b244054d76576245198c24c7c721ce48a4d`, tree `e583fa896b98ae03844d4e66e66bd1862f597ce1`; parents are the owned base and the frozen official target.

[Scient PR #1549](https://github.com/ScientFactory/scient-desktop/pull/1549) uses
`codex/t3-sync-d713ef6f180-20261220`. Only origin receives pushes. The official
upstream push URL is `DISABLED`.

## What users get

- Long Claude threads no longer spike memory when a turn starts or ends, and opening a long
  thread no longer reads its whole attempt, turn and checkpoint history. One slow Codex resume no
  longer stalls every thread's turn.
- Side chats offer `/fork` and fork buttons; a side chat stays in its thread's project. Moving a
  thread to another machine keeps its unsent message. A first message left unsent by a planned
  restart is sent after it. Usage-limit auto-resume retries a continuation refused right after
  the reset.
- Cursor, OpenCode and ACP agents know their reasoning effort; ACP agents keep every model they
  advertise and integer form answers are not rounded. Claude `/goal` survives the Stop-hook cap,
  Claude scheduled jobs count as background work, and background notices are not lost.
  Antigravity child threads keep their model and thinking level.
- Word, RTF, ODF, PowerPoint and EPUB attachments and previews keep Symbol-font characters, math,
  footnote pictures and styled text. Dictation reports a muted mic; unsent voice recordings
  survive a reload and the 24-hour cleanup; voice model downloads say why they failed.
- Many right-to-left reading-order fixes, Loading states instead of misleading empty states,
  terminal links for more compiler formats, and render and parsing speedups. macOS scroll bounce
  returns. `scient usage limits|tokens|cost` reads usage from the command line.
- Updates on btrfs and XFS back up the database first; long migrations no longer roll back an
  update.

## Composition

- **Same fix, T3's version.**
  - Task folder removal: T3 #59586 now holds the task folder's workspace lease around the whole
    removal. Scient's own `task-folder-removal-lease` region, which took the same lease again
    inside it, is removed: the lease is not reentrant, so keeping both would deadlock every
    removal of a task folder. The file matches T3 there again.
  - Scheduled task saves: T3 #59551 runs the whole save in one writer transaction; Scient's
    `withStoredRevision` transaction is gone and Scient's stale-edit check runs inside T3's.
  - Steer follow-ups after Stop: T3's `stoppedFollowUp` (#60353) replaces Scient's
    `stopHeldSteerFollowUp`. Scient keeps every stopped follow-up held, where T3 drops non-launch
    ones; that one clause is a marked difference.
  - The `:` skill menu uses T3's `providerSkillHasFile` (#59804) instead of Scient's two checks.
  - Minimap wheel: T3 #59921 puts the minimap inside the scroller, so Scient's wheel forwarding
    module is gone. Only a wheel over Scient's opening cover still needs passing on; that is a
    small Scient-owned helper (`scient/chat/timelineOpeningCoverWheel.ts`). The test of the old
    eased glide is removed.
  - `ChatMarkdown` uses T3's exported `threadPanelRoot` instead of Scient's copy.
- **Same problem, Scient's version kept.**
  - Large-upload disk room (T3 #59588): Scient's admission resamples after a release and is
    shared with chunked upload sessions, so concurrent uploads with room to spare are not
    refused. T3's counter is dropped; T3's new test keeps its scenario with one marked stub
    change.
  - Office keep-alive in the file panel (T3 #60004): Scient's document shelf already keeps
    documents mounted, including PDFs and Scient's Office features. T3's keep-alive of the panel
    behind other tabs is taken.
  - Native context estimate: Scient's `getNativeHistoryEstimates` still counts a fork's inherited
    history, which T3's `sumTurnStartHistory` doesn't see; T3's bounded run reads (#60257) are
    ported into it.
- **T3 fixes ported onto Scient code.** Voice-recording persistence (#59982, #60569) into
  Scient's raw-audio control; the device-preference lock (#59872) into Scient's dictation rows;
  T3's paging rowid lookup (#60619) into Scient's packed-history resolver; CDP relay frame sizing
  (#60228) into `scientCdpRelay.ts`; the deleted-source fork check (#59963) onto Scient's
  admission; the side-chat project rule (#59996) with a marked exception for Scratch promotion,
  which moves every conversation in the folder. T3's command-palette list props (#28125), lost in
  an earlier alignment, are restored inside Scient's pinned-footer layout.
- **Not applicable.** T3's launcher matching in `resolveHostCliCommand` (#60252): Scient's command
  hint always names this installation's absolute entry. T3's per-partial phrase reuse (#59985):
  Scient's Words pipeline replaced `customWords.ts` and has no phrase matcher.
- **Scient behaviour kept.** Agent feedback stays off (`ScientAgentFeedbackGate`): T3 moved the
  setting to Maintenance and defaults it to When I ask; the row stays hidden because the server
  reports no capability, the gate turns any saved mode into off, and the CLI command stays
  unregistered. Scient conversation forks still refuse a deleted source. Scient's queue/steer and
  frozen fork semantics are unchanged.
- **Protected boundaries.** Agent feedback sends agent-written reports to the T3 team, so it is a
  telemetry boundary (principle 6), not an agent-access preference. It has been held off since
  T3 #35871 ([product analytics](./scient-product-analytics.md)); T3's new default does not
  activate it, and turning it on is left to the owner. The range loosens no other agent limit and
  Scient adds none. T3 Connect changes (#60582, #60656, #59612, #59528, #60164) are fixes to the
  live relay path and activate nothing new; `infra/relay` gains no migration, variable or secret.
  Release, signing and publication remain separate.
- **Storage.** T3 migrations 165–169 are 175–179 here, bodies unchanged; 175 and 178 are long
  migrations. T3's edit to its migration 149 applies to Scient's 158.
- **Tests.** T3 tests that meet Scient behaviour carry marked edits: Scient's thread tool name in
  fork handoff stories, frozen conversation forks (no live `forkedFrom`, no native fork after a
  provider switch, one native resume on a fork's second turn), the `{ local: true }` fresh test
  layer, the v2 ACP fake agent for `providers/set`, the Scient voice rows, Scient's
  `showSendWhileRunning`, and Scient's `/fork` dialog in side chats. Scient test mocks gained T3's
  new members (`saveThreadIfNewer`, `omittedCompletedRuns`, `isRunShownByLiveFork`, `grouped`). A
  body-aware sweep of tests in main missing after the merge found only the two intended removals.
- **Text and Help.** New T3 strings say Scient (`scient usage`, the shared-home SSH message, the
  MCP gateway sign-in error). Hebrew has 158 new translations. The agent-feedback brand allowlist
  entries follow the moved rows.
- **Translation catalogs.** The catalog merge log lists no key changed on both sides and no
  terminology warning. Each web catalog kept four keys T3 deleted and each mobile catalog two;
  regeneration then dropped them all.
- **Replaced T3 areas.** No incoming commit touches the replaced PDF viewer paths.

### Help pages

- `6e8a33948e2` (#59940) `voice-input.md`: updated (Codex dictation on a ChatGPT connection).
- `16abd434201` (#59996) `thread-sidebar.md`: updated (side chats stay in their project; fork to
  take one elsewhere).
- `cb1e66a92a3` (#13920) `usage.md`: updated (`scient usage` commands).
- `089d7b931f9` (#33737) `thread-sidebar.md`: updated (retries after a refused resume).
- `e314f730428` (#59839) `telemetry.md`: not applicable, agent feedback stays off.
- `b6c202376d4` (#60436) `usage.md`: updated (Unavailable and partial cache savings).

## Verification

Local, on Node 26.14.0 with a clean environment, at the merge tree: per-package typecheck of every
workspace package, `effect-tsgo vp lint` (0 errors), `vp fmt --check`, Knip, branding,
translations (`i18n:check`, `i18n:untranslated`), seam checks (all passed, including test
placement) and upstream provenance against `origin/main`. The full local test gate ran once.
Every failure was traced and fixed or explained:

- migration ledger tests and Scient test expectations that needed the renumbered migrations or
  T3's new behaviour;
- web browser files that failed to import during Vite's dependency re-optimisation (`@pierre/words`
  moved to t3.9); they pass on a rerun;
- `GitVcsDriverCore.test.ts` "matches an ASCII query against accented…": plain Git on a
  case-insensitive macOS filesystem stores `Feature/` and `feature/` in one folder. Same on main;
  CI runs on Linux;
- `FilePreviewPanel.browser.test.tsx` "does not rewrite a file with mixed line endings reloaded
  from disk" fails on this Mac (Ctrl+Home); left to hosted CI.

A live check in the dev candidate covered:

- a Claude turn;
- a side chat;
- `/fork` from the side chat through Scient's fork card to a follow-up answered from the
  inherited history;
- the hidden agent-feedback row;
- the minimap inside the scroller;
- the Hebrew layout.

The record is in `reviews/t3-sync-d713ef6f180-20261220/` in the ScientFactory workspace. Not checked
live: Office keep-alive, voice recording, Windows and Linux.

The first hosted run failed in four jobs, each fixed:

- T3's shared-home SSH tests (#60407) used `~/.t3` in a test harness that names Scient's
  `~/.scient-next`. These tests run only on Linux.
- The packaged-server and WSL qualification scripts expected exit 130 after SIGTERM; T3 #60358
  makes a supervised stop exit 0.
- A clipboard test expected Read Aloud attributes that T3 #50561 now adds only while Read Aloud
  is on.
- A Sources panel test clicked while the closing popover was still in the DOM.

## Review

An independent GPT-6.3 Astra review of the merge commit found:

- Scratch promotion with a destination failed when a side chat shared the folder. T3's new
  side-chat skip now applies only to in-place promotion, and the relocation test covers live and
  archived side chats.
- Office documents kept behind other right-panel tabs (T3 #60004) escaped the document shelf's
  budget and its password rule. A hidden workspace panel now parks its shelf, which keeps or
  releases the document under its rules and unmounts Scient's live grid and notebook; tests cover
  a kept, a dropped and a password-protected document. Uploaded attachments stay mounted as T3
  keeps them (at most three Office tabs). Two re-checks confirmed the fixes; the first caught an
  intermediate version that also kept live notebooks mounted.
- Two stale comments (the migration number and the fork deletion lock).

Outside the merge, it also found: MCP worktree rollback can force-delete a branch that T3's new
layout reuse (#60667) found already existing, because `WorktreeMcpService` does not pass T3's
`deleteBranchIn` as `ThreadLaunchService` does (T3's own omission); a stash restored into a full
composer forgets a skipped voice recording (T3 #59982 code); and legacy live forks of a deleted
source are still refused by Scient's fork planner although the T3 admission check would allow
them. These are follow-ups, not part of this merge. T3's unused `keptDocumentPaths` plumbing is
left in place: removing it would change more T3 lines than it saves.
