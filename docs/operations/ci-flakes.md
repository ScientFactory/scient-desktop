# CI flake register

A test that failed CI on content that also passed it, with no fix merged yet.

## Quarantine

A failure that exactly matches an open quarantine row does not fail the required
`Check`. It does not stop a pull request from merging, and it does not
fail main's required check.

- **Exact match.** A match needs the job, the failed step, the test id and the
  failure signature. `Check` reads each failed job's log. A job passes only when
  every failed test, failed suite and unhandled error in it matches an open row, and
  vitest's own counts agree. A failure it cannot read blocks.
- **Still visible.** The test still runs, and its job stays red. `Check`'s summary
  lists each quarantined failure with its row.
- **Expiry.** A row has an owner and expires 7 days after it was quarantined. From
  the day after expiry it blocks again, unless the cause is fixed (the fix removes
  the row) or the owner extends it.
- **Later checks still run.** A failed job passes only if every later check in it
  still ran, so a check added after a row's step needs `always()` or `!cancelled()`
  in its condition. Otherwise the row stops matching. A Node test checks each row's
  step against the workflows.
- **No matching row.** These failures block as before. So does a cancelled job, a
  job that failed outside its row's step, and anything in setup, build, typecheck,
  format/lint, documentation or provenance. Those are never quarantinable.
- **Read from the base branch.** `Check` reads the rows from the base branch
  (main), never from the tested change. So a change cannot
  quarantine its own failure: add a row in its own pull request first.
- **Releases.** Releases still need a CI run with no failed job, so a quarantined
  failure needs a clean rerun before that commit ships.

The machine-readable rows are in
[`.github/scripts/ci-quarantine.json`](../../.github/scripts/ci-quarantine.json),
and the matching is in `ci-quarantine.cjs` beside it. Each row's id and expiry
must also appear in the table below (a Node test checks this).

Each new signature gets an owner and an investigation on the day it first
appears. The daily CI care task adds every occurrence of a row to its line below:
date, run link and running count. Rows that are near expiry or frequent go first
for a fix.

## When a pull request fails on a listed flake

Match every failure of the run against the rows below.

- **Rerun once.** If every failure matches a listed, unquarantined signature, rerun the
  failed jobs once on the same head. If they fail again, stop and tell the user.
- **Never rerun** a typecheck, build, provenance or unknown failure to get a pass.
  Investigate a failure that matches no row, and list a newly confirmed flake with an
  owner before trying to deliver again.

## When main is red

Nothing stops a pull request from merging while main is red. No release can start from a
commit whose run failed; an earlier commit that passed, and a Beta already accepted from
one, stay eligible. The issue "CI on main needs attention" names the run, its failed jobs
and every pull request landed since the last green commit. They are candidates, not proven
causes. The issue updates itself, and closes when the newest main commit and the newest
finished full run, nightly or manual, have passed.

- **A listed flake.** If every failure matches a row below, rerun the failed jobs of that run.
  Nothing else clears that commit, not even another green run of it.
- **Only the nightly failed.** If the same commit's push run passed, look first for a flaky
  test or something that changed outside the repository.
- **Anything else** belongs to whoever landed the cause. Fix it at once, or revert the
  pull request and fix it without hurry. Say in the issue who is on it.
- **A fix or revert** is a normal pull request. Its own run fails too if it does not
  repair main.
- **The newest commit has no result.** Rerun a cancelled run. If only CI has no run, start it
  with `gh workflow run ci.yml --ref main`. Otherwise land another commit.

Outside an admin merge, only a quarantine row waives a failure.

### Admin merge

Only with the owner's explicit approval for that PR's reviewed head and its accepted
failures. One informed approval can cover both the temporary protection change and the
merge.

- **Conditions.** All checks finished; the head contains current main; every failure
  matches an open flake signature and every other underlying check passed (a red
  aggregate qualifies only when accepted flakes alone caused it). Never bypass unknown,
  build/typecheck, format/lint, documentation or provenance failures. Recheck head,
  checks and main immediately before merging; a head pin does not lock main. If the
  conditions can't hold, stop.
- **Procedure.** Inspect the `Main` ruleset and record its pre-state, temporarily add the `Repository admin` role as bypass actor, merge the pinned
  head with a merge commit, then remove that bypass at once in `finally`, on success or
  failure, and verify restoration. The bypass is repository-wide while present. This
  assumes no standing bypass actors; if live controls differ, stop and report rather
  than disabling protection or substituting another actor. Preserve unrelated fields and
  concurrent edits; don't restore a stale full snapshot. Report unexpected state or
  unverified restoration immediately.
- **After.** Verify the merge is on main, and give the main-push CI link. This is not permission to release or monitor.

## Quarantined rows

None.

## Listed, not quarantined

These block. A run that fails only on them may be rerun once
([above](#when-a-pull-request-fails-on-a-listed-flake)).

| Test                                                                                                                                                             | Signature                                                                                                                                   | First seen                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Status                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Test Server 5 › Test › `CodexCapacityIngress.native.test.ts` › commits first decoded Codex capacity before terminal and consumes it after complete server reopen | `All fibers interrupted without error` at `LiveStreamBudget.retainLiveStream` (line 348) after `capacity-race:replacement`                  | 2026-12-13, [PR run 49150660508](https://github.com/ScientFactory/scient-desktop/actions/runs/49150660508/job/151196758687) (1) and [PR run 49163897924](https://github.com/ScientFactory/scient-desktop/actions/runs/49163897924/job/151238968054) (2). Both passed on attempt 2 on the same head.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Listed. Owner: orchestration. Trace the interrupting fiber and the stream lease as the replacement session closes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `apps/web` browser shards (any file)                                                                                                                             | `VITEST_BROWSER_CONNECTION_CLOSED`: `[birpc] rpc is closed` with a call pending; the whole shard fails                                      | 2026-11-13, [run 43396429320](https://github.com/ScientFactory/scient-desktop/actions/runs/43396429320) (Web 2 and Web 6); 2026-11-17 in queue runs [43986372349](https://github.com/ScientFactory/scient-desktop/actions/runs/43986372349) and [43986947612](https://github.com/ScientFactory/scient-desktop/actions/runs/43986947612) (Web 5 both times)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Not quarantinable (decided with Codex, 2026-11-17). It names no test, and a real page crash or server stall prints the same signature, so a row could hide a regression. That holds until independent evidence names a harness cause. Owner: web test harness. In [run 43999402658](https://github.com/ScientFactory/scient-desktop/actions/runs/43999402658/attempts/1) (Web 3), the orchestrator page's API socket closed cleanly, within 4 ms of that session's tester socket. That was about 195 s into the shard, with no page close, crash or browser disconnect before it. Both 11-17 shards logged `[vite] server connection lost` first, and one also logged `Remote environment endpoint http://localhost:20854/.well-known/t3/environment timed out after 10000ms`. That points at the vitest server stalling, not the page. No occurrence in the 723 Web shard jobs from 03:00 to 23:00 on 11-17, after 12 shards replaced 6 (#974), against 10 in 318 before. Those 10 closed 166–268 s after the orchestrator connected, after 86–112 files, so neither a fixed timer nor a file count explains them, and shorter shards may only hide the fault. It came back when web shards were cut to 8: Web 7 of [PR run 45507130425](https://github.com/ScientFactory/scient-desktop/actions/runs/45507130425) closed about 265 s after the orchestrator connected, with no memory or disk pressure, against none in 502 twelve-shard Web jobs on PR runs from 16:36 to 23:21 on 11-24, so web keeps 12 shards |
| Windows packaging › Installer and native runtime › Install 0.6.21 and upgrade to the candidate (`apps/server/src/overleaf-packaging-probe.ts`)                   | `AssertionError [ERR_ASSERTION]: Installed publication helper unavailable` during first connect                                             | 2026-11-09, [run 42634721220](https://github.com/ScientFactory/scient-desktop/actions/runs/42634721220); same head passed on rerun in [run 43207604615](https://github.com/ScientFactory/scient-desktop/actions/runs/43207604615); again 2026-11-11 in [queue run 43087673122](https://github.com/ScientFactory/scient-desktop/actions/runs/43087673122) and 2026-11-16 in [PR run 43968539280](https://github.com/ScientFactory/scient-desktop/actions/runs/43968539280)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Not quarantinable while its failure skips the installed voice check, which needs the installed candidate. Owner: native publication. Diagnostics show both 10 s artifact-permission probes timing out, plus a separate PowerShell ACL command failure                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Windows packaging › Installer and native runtime › Install 0.6.21 and upgrade to the candidate, waiting for the background 0.6.21 install                        | `The action 'Install 0.6.21 and upgrade to the candidate' has timed out after 10 minutes.`, with no output from the step                    | 2026-11-25, PR run [45521239615](https://github.com/ScientFactory/scient-desktop/actions/runs/45521239615/job/138893996533) (attempt 1); attempt 2 on the same head passed (1)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Listed. Cause unknown. The background download and install of 0.6.21 started at 00:54:14 and had written no result by 01:09:51. It logged only at the end, so nothing named the stage it was in. The wait is now its own step, "Finish installing 0.6.21". It fails 10 minutes after the background start, or as soon as that process ends without a result. The failure names the last stage logged and gives the installer bytes downloaded, the install folder's item count and the background process tree. The download fails if it cannot connect in 30 s or stops for 60 s, and each stage logs its start time. No retry. Owner: native publication. Next: the stage of the next occurrence decides the fix                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Overleaf Windows › Require every Overleaf platform file without skips › `OverleafCoordinator.platform.test.ts`                                                   | `4 skipped` in this suite only, then `Error: Incomplete Overleaf qualification` with 82 passed and 4 skipped                                | 2026-12-15, [queue run 49520618077](https://github.com/ScientFactory/scient-desktop/actions/runs/49520618077/job/152459211827) removed #1424 (1). [PR run 49518728928](https://github.com/ScientFactory/scient-desktop/actions/runs/49518728928/job/152452792833) ran all 86 tests. The [rerun](https://github.com/ScientFactory/scient-desktop/actions/runs/49520618077/job/152465548846) passed the no-skips step on the same queue commit.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Listed. The same `privateFoldersAndIdentityHost` check returned false for the coordinator and true for `WorkspaceApplier.crash.platform.test.ts` in the same job. The check discards the reason. Capture which operation failed on the next occurrence, private folder creation or directory identity. Owner: native publication.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Overleaf Windows › Sign in in a Chrome and an Edge window on Windows › `unit` `chromeWindow.real.test.ts` › brings Chrome's sign-in back, read by Chrome itself  | `Chrome did not request the page within 45 s` or `Error: Test timed out in 120000ms.` with no page request in the Chrome window abort logs. | Closed as settled on 2026-12-07, then 12-11: PR run [48807086519](https://github.com/ScientFactory/scient-desktop/actions/runs/48807086519/job/150060445251), passed on the same head on attempt 2 (10); queue run [48810540234](https://github.com/ScientFactory/scient-desktop/actions/runs/48810540234/job/150072724507), which removed #1229 (11). On 12-14, [queue run 49290107921](https://github.com/ScientFactory/scient-desktop/actions/runs/49290107921/job/151655363556) reached 120 s with no requests (12). On 12-17, [PR run 50125733168](https://github.com/ScientFactory/scient-desktop/actions/runs/50125733168/job/154559942517) had no request at 45 s (13). Chrome showed a blank page loading the loopback address. The [rerun](https://github.com/ScientFactory/scient-desktop/actions/runs/50125733168/job/154571613115) passed. On 12-18, [PR run 50313450173](https://github.com/ScientFactory/scient-desktop/actions/runs/50313450173/job/155197532901) had no request at 45 s (14). | Listed. Chrome first requested the page during process listing after 45 s. [#1366](https://github.com/ScientFactory/scient-desktop/pull/1366) measures the first request without intervention and fails late launches directly. Check the abort trace and window capture if the page never loads. #1394 moved the fixture to runner temp and enforces the first request deadline. Startup delay unresolved. Owner: Accounts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Overleaf Windows › Sign in in a Chrome and an Edge window on Windows › `unit` `chromeWindow.real.test.ts` › brings Edge's sign-in back, read by Edge itself      | `Edge did not request the page within 45 s` or `Error: Test timed out in 120000ms.` with no page request in the Edge window abort logs.     | [PR on 2026-11-14](https://github.com/ScientFactory/scient-desktop/actions/runs/43543762156) (1), [PR on 11-30](https://github.com/ScientFactory/scient-desktop/actions/runs/46507323217/job/142161488845) (2, first request after F5, attempt 2 passed). Closed on 12-07. [Queue on 12-11](https://github.com/ScientFactory/scient-desktop/actions/runs/48810540234/job/150072724507) removed #1229 (3).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Listed. Two page loads after the stall probe make the first launch inconclusive. #1366 removes the reload and second launch and retains the same 45 s limit as Chrome. Startup delay unresolved. Owner: Accounts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Overleaf Windows › Sign in in a Chrome and an Edge window on Windows › `unit` `chromeWindow.real.test.ts` › brings Edge's sign-in back, read by Edge itself      | `AssertionError: expected [] to deeply equal [ [ '127.0.0.1' ] ]` on `outcome.units` after `outcome.outcome` was `read`                     | 11-28, PR run [46133493187](https://github.com/ScientFactory/scient-desktop/actions/runs/46133493187/job/140943715286), passed on the same head on attempt 2 (1)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Listed. Cause open. The test reached the read assertion and got no units. Trace the cookie read and the test page's requests on the next occurrence. Owner: Accounts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

### January 1, 2027

- Test Web 5 reached the 15-minute job limit in the [#1785 queue](https://github.com/ScientFactory/scient-desktop/actions/runs/53109039848/job/164458767930)
  and [#1787 PR](https://github.com/ScientFactory/scient-desktop/actions/runs/53109693895/job/164460857308).
  In each run 111 of the 112 Chromium files reported passing. Only
  `src/scient/markdownEditor/ui/ScientMarkdownControls.browser.test.tsx` started
  without reporting a result. Its last output named the narrow-panel link editor case.
  The logs do not establish where execution stopped. The other files continued for
  nearly two minutes, followed by over ten minutes without test output. Nothing stopped the page, not
  even the 30 s limit of its tests, which fits a page whose thread never returns. Browser records were
  off at the time. Now a page that stays on one step for 90 s is named on the job's log, with its test
  and whether it still answers. Look for `Browser page`.
  The [queue retry](https://github.com/ScientFactory/scient-desktop/actions/runs/53109039848/job/164464879287)
  passed all 25 controls tests in 40 seconds on the same commit, `864e39e890e`.
  Editors and the web test harness team own identifying the last unfinished operation.

- Test Web 5 › Test › `ScientLatexSurface.session.browser.test.tsx` › keeps native Undo for Source input before Visual takes over in chapter.
  The draft lacked a `q` typed a moment earlier, in a [PR run on 2026-12-31](https://github.com/ScientFactory/scient-desktop/actions/runs/52915921450/job/163824405768)
  and the [#1785 queue retry](https://github.com/ScientFactory/scient-desktop/actions/runs/53109039848/job/164464879287).
  The textbox can appear before the editor attaches, once by 372 ms in 24 local runs, and a key pressed then is
  probably lost. The test now waits for the attached editor and then for the letter. Not proven: in 48 throttled
  runs the letter was never late. If it fails again, Source loses keys while it opens. Owner: Editors.
- Test Server 3 › Test › `AntigravityAdapter.test.ts` › adopts a parked worker, retries a cancelled wake and clears Waiting on a quiet kill.
  Exceeded 120 s in one [PR run](https://github.com/ScientFactory/scient-desktop/actions/runs/52747123562/job/163254738858) on 2026-12-30 and passed on rerun.
  The test moves its clock without knowing that the adapter has finished reading files. Slower file calls hang it
  at two different steps, and the log did not say which one was reached. A stopped test now prints how far it got.
  Owner: providers.
- `WordCards.browser.test.tsx` › drags selected text without losing its anchor (copy comment).
  Seen once on a Mac right after a restart, at a load near 60, never in CI: `expected undefined to be defined`. So a
  paragraph lacked its expected text after the drop or after Undo; the log did not keep which. Unexplained. The next
  35 runs of the case passed, 18 of them with the page's CPU slowed 6 to 20 times. Owner: Editors.

### December 28, 2026

- Test Web 5 › Test › `composerDraftSync.sessions.test.ts` › deletes a draft session hydration dropped unless another window edits it first.
  Took 15.2 s of its 15 s in one [PR run](https://github.com/ScientFactory/scient-desktop/actions/runs/52147229036/job/161249685968) and under 0.6 s
  on the [rerun](https://github.com/ScientFactory/scient-desktop/actions/runs/52147229036/job/161254778568). A long memory collection is likely, not
  proven: each simulated window left about 10 MB and the file reached 2.2 GB. Windows now share most of their
  modules. CI owns tracing collections if it returns.

### December 24, 2026

- Lint › Check › `vpr check`.
  The [queue job for #1629](https://github.com/ScientFactory/scient-desktop/actions/runs/51655669264/job/159672437553) hit its 10-minute limit during this step. GitHub retained the timeout annotation but no job log.
  The [rerun](https://github.com/ScientFactory/scient-desktop/actions/runs/51655669264/job/159681000874) passed on the same queue commit (`3f948f5a5a8`). The step took 2 min 46 s and the full job took 6 min 43 s.
  From 2026-12-23 to 12-28 thirteen jobs in twelve runs stopped in this step and lost their runner, two of them in the queue. The latest is
  [PR run 52359127069](https://github.com/ScientFactory/scient-desktop/actions/runs/52359127069/job/161946358864). The step then used
  [13.6 to 14.7 GB](https://github.com/ScientFactory/scient-desktop/actions/runs/52229990667) of the runner's 16. The lint tool update in #1717
  cut that to [about 7.5 GB](https://github.com/ScientFactory/scient-desktop/actions/runs/52454654372) on 2026-12-29. Running out of memory is
  the likely cause, not proven. CI owns closing this if no run that contains #1717 loses its runner by 2027-01-05.

### December 18, 2026

- Test Web 7 › Test › `LatexSourcePieceDraft.browser.test.tsx` › keeps an unapplied draft when the source changes before its paragraph.
  [One PR run](https://github.com/ScientFactory/scient-desktop/actions/runs/50290426552/job/155128134746) exceeded 30 s.
  The [rerun](https://github.com/ScientFactory/scient-desktop/actions/runs/50290426552/job/155147830062) passed. Editors owns locating the stalled operation.
- Overleaf Windows › Require every Overleaf platform file without skips › `NativeFilePublication.resource.test.ts` › admits only an executable host artifact with an intact production receipt and protocol.
  The native permissions check exceeded 10 s in [one PR run](https://github.com/ScientFactory/scient-desktop/actions/runs/50353566018/job/155338356734).
  The [rerun](https://github.com/ScientFactory/scient-desktop/actions/runs/50353566018/job/155355749258) passed. Native publication owns timing the permission check.
- Real R and Julia on Windows › Run on what people have › `KernelLanguages.live.test.ts` › plain project environment.
  The rename of the staged uv payload failed with `EPERM` in [one PR run](https://github.com/ScientFactory/scient-desktop/actions/runs/50332211821/job/155266233464).
  The [rerun](https://github.com/ScientFactory/scient-desktop/actions/runs/50332211821/job/155321326072) passed. Compute owns tracing open handles at publication.

### December 16, 2026

- Test Server 12 › Test › `storageCleanup.test.ts` › removes a task folder's clean worktrees and keeps the one with uncommitted work.
  The dirty checkout survived. Its reason was `Git: Git index is locked. Status will resume when the index lock is removed.`
  instead of `Has uncommitted changes (1 file)`. One [PR run](https://github.com/ScientFactory/scient-desktop/actions/runs/49834135782/job/153550187523).
  All 167 tests passed on the [same commit](https://github.com/ScientFactory/scient-desktop/actions/runs/49834135782/job/153557655966).
  Storage owns tracing which command held the nested checkout's index lock during inspection.

## Fixed

### January 2, 2027

- Test › `packages/provider-cursor` `adapter.test.ts` › reports the goal the SDK saves and continues it only when allowed.
  The second “continue?” report was missing in [this PR run](https://github.com/ScientFactory/scient-desktop/actions/runs/53226686822/job/164831714947).
  The fault was in the test's fake backend. Earlier cases close a session with its run still open, and the SDK retries
  that run seconds later. The next case counted the retry as its own request, so it stopped the goal one turn early.
  A forced late retry failed the same way. The fake backend now refuses retries.
- Test Web 6 › Test › `IssueDetailPanel.browser.test.tsx` › shows Edit title / Edit description while the pointer is over its heading.
  Opacity stayed 0 for 30 s in both rows, in [this PR run](https://github.com/ScientFactory/scient-desktop/actions/runs/53223982273/job/164821189588)
  and [run 53212273212](https://github.com/ScientFactory/scient-desktop/actions/runs/53212273212/job/164783756583). By their timings, only
  these two of eight runs had it on the page that `ScientNotebookSurface` had used. That test emulates a touch screen, and
  turning the emulation off gives a page the machine's own pointer: none on a Linux runner, so hover styles stayed off.
  All three tests that emulate touch now use `emulateTouch`, which restores hover and checks it.

### January 1, 2027

- Test Web › Test › `LatexVisualEditor.activation.browser.test.tsx` › Insert › Table › Insert table with 1 column × 1 row.
  The focus was on the 3 × 3 size in one [PR run](https://github.com/ScientFactory/scient-desktop/pull/1799), and twice
  around December 29. The fault was in the test. The size picker sends its first focus to 3 × 3, and the test moved to 1 × 1
  before the menu had taken that focus. Acting the moment the menu appears failed the same way, for the matrix picker too.
  The test now waits for the menu's own focus.
- `CommandBlock`, `DiffFilePathCopyButton` and `AuthorizedClientsSettings` `.browser.test.tsx` had the `MarkdownCopy` fault
  below, though none is recorded as failing: “Copied” lasts 1 to 2 s, and a slow click can return after that.
- Test Web 6 › Test › `WordCards.browser.test.tsx` › does not quote on the third click after a slightly moving double click.
  “Ask in chat” never appeared in one [probe run](https://github.com/ScientFactory/scient-desktop/actions/runs/53179507785).
  The fault was in the test: the editor counts clicks within 500 ms, and a busy runner sent the second one later. A 600 ms
  gap failed the same way. The test now holds the clock still, and gaps up to 1.5 s pass.
- Test Web 3 and 5 › Test › `fileOverwriteRecovery.scient.browser.test.tsx` › when the file is gone, then the file is not text.
  The unreadable notice was absent, last in [this PR run](https://github.com/ScientFactory/scient-desktop/actions/runs/52073103041/job/161012409056).
  The fault was in the app. After a refused save, a failed read of the file was shown as “Not sure the save finished”,
  which also blocked the choices. Reads delayed by 15 to 60 ms failed 16 of 24 times before and none after.
- Test Web 5 › Test › `LatexVisualEditor.captionFinish.browser.test.tsx` › a second Enter in a caption is refused.
  The notice was absent in one [PR run](https://github.com/ScientFactory/scient-desktop/actions/runs/52690916631/job/163067591212). The fault was
  in the app: accepting the first Enter, 180 ms after it was typed, removed the notice about the second.
- Test Web 5 › Test › `ChatView.browser.test.tsx` › a tool call's start and finish reach the timeline without rendering the chat screen.
  Six PR runs since 2026-12-27. The fault was in the test: the screen also renders when the minute changes (two extra
  renders) and when a shown “Loading messages...” ends (three). The test now holds both still.
- Test Web 6 › Test › `mathFieldHistory.browser.test.tsx` › stays in the equation a step rebuilt.
  The fault was in the test. It found the equation by text that the next drawing replaced. It now waits for the drawing
  of the current TeX.
- Test Web 4 › Test › `MarkdownCopy.browser.test.tsx`, both cases. The label reverts before a slow click returns
  (1,711 ms in the [queue run for #1745](https://github.com/ScientFactory/scient-desktop/actions/runs/52688832046/job/163060653481); 1,560 ms on a branch
  of [#1800](https://github.com/ScientFactory/scient-desktop/pull/1800) cut before the fix). The test now watches for it during the click.
- Test Server 5 › Test › `TaskFolders.scient.test.ts` › keeps a thread's own files beside Windows links.
  [One PR run](https://github.com/ScientFactory/scient-desktop/actions/runs/52970518761/job/164005446343). The failing command was
  `git worktree remove`, not the fixture's setup: the driver refreshes a new checkout's index about a second later, and
  Git found its files in the folder it was deleting. The app stops that refresh first. The test now removes the
  checkout the same way.
- Test Web 2 › Test › `LatexSlideView.browser.test.tsx` › preserves the space after a boxed word. Two keys arrived more than
  500 ms apart, which makes two Undo steps. The test now types them at one history time.
- Test › `replay.test.ts` › are a step for an undo only if they were one then. One paste of 20,001 cells took 80% of the
  test. It now asks directly whether such a copy can still be pasted.
- Test 3 › `scient-wsl-qualification.test.mjs`. Importing Electron downloaded its binary. The test now replaces it.
- Lint › Test CI selection and workflow coverage. Both hung jobs left an `unzip` behind. Node stops it with a signal that
  `unzip` handles itself, and sends that signal once. It now uses one that `unzip` cannot handle. Inferred: the hang was
  not reproduced with the real program. Reopen if an `unzip` is left behind again.
- Test Web 7 and 2 › Test › `composerDraftSync.sessionPictures.test.ts` › restores the picture after the sender erases a follow-up.
  #1676 fixed it on 2026-12-29. It was slow, not hung: it loaded several hundred files inside one test's 15 s and took
  11 s or more also when it passed.
- Test Web 6 and 7 › Test › `sheetAnalytics.scient.browser.test.tsx` › measures the real grid: ready with its first cells, and typing, pasting and undo in it.
  Edits made with the keyboard were reported as made with the toolbar. Two runs on 2026-12-31:
  [nightly](https://github.com/ScientFactory/scient-desktop/actions/runs/52942961297/job/163913585209) and
  [PR](https://github.com/ScientFactory/scient-desktop/actions/runs/52914652190/job/163820246477).
  The fault was in the Excel editor. It looked up how an edit was made once the workbook had carried it out,
  and a click in between changed the answer. It now looks when the edit is asked for. The test
  presses the toolbar while a paste is under way, which fails every time without the fix.

### December 31, 2026

- Test Server 1 › Test › `ServerBrowser.test.ts` › a desktop tab's first snapshot lists what its page logged and requested on load.
  In the [queue run for #1774](https://github.com/ScientFactory/scient-desktop/actions/runs/52968695345/job/163999327765)
  it failed with `ENOENT` on `DevToolsActivePort`. The [PR job](https://github.com/ScientFactory/scient-desktop/actions/runs/52951228814/job/163941474414)
  passed on an identical tree. The test read the file as soon as the browser launch returned, but
  nothing makes Chrome write it before then. It now waits for the file to change until it is complete. Delaying the
  file by 300 ms gives the same error with the old test and passes with the new one. The
  failure did not recur unforced in 39 local launches on Windows. It also failed the
  [queue run for #1735](https://github.com/ScientFactory/scient-desktop/actions/runs/52974269701/job/164017818321),
  which did not have the fix yet. Owner: Scient Browser.

### December 30, 2026

- Any job › Checkout. GitHub's download of the file contents broke off or went silent. Broken ones failed with
  `fatal: early EOF`, `bad pack header` or an SSL timeout, then `could not fetch 6350b9784d… from promisor remote`: ten or more
  runs since 2026-12-12, last on [main](https://github.com/ScientFactory/scient-desktop/actions/runs/52648627287/job/162928287839)
  on 12-30. Silent ones hung for up to 27 minutes: 20 or more runs since 12-25, some in the queue
  ([1](https://github.com/ScientFactory/scient-desktop/actions/runs/52316527154/job/161800458593),
  [2](https://github.com/ScientFactory/scient-desktop/actions/runs/52502090976/job/162426643105)).
  A sparse checkout downloads contents during `git checkout`, which the action does not retry, and nothing limited
  a silent connection. Each checkout in CI now ends a download after a minute of silence and names the
  repository twice, so git asks again. A failure of both downloads still fails the job. The object named
  is only the first in the tree.

### December 28, 2026

- Test Web 3 › Test › `latexReadingAnchor.browser.test.tsx` › stays still while a formula above it on its page is drawn late.
  The written line moved 0.74 to 1.07 px where the test allows 0.51. Seven runs from 2026-12-26 to 12-27: two in the queue
  ([1](https://github.com/ScientFactory/scient-desktop/actions/runs/52060062499/job/160970980848), [2](https://github.com/ScientFactory/scient-desktop/actions/runs/52072495229/job/161010455488)) and five on pull requests
  ([1](https://github.com/ScientFactory/scient-desktop/actions/runs/52022510753/job/160849990831), [2](https://github.com/ScientFactory/scient-desktop/actions/runs/52072178371/job/161009469660),
  [3](https://github.com/ScientFactory/scient-desktop/actions/runs/52074496034/job/161016892732), [4](https://github.com/ScientFactory/scient-desktop/actions/runs/52149723957/job/161258434311),
  [5](https://github.com/ScientFactory/scient-desktop/actions/runs/52171091386/job/161326269011)).
  The fault was in the test. It measured from before the key, but only the key makes the editor hold the written line.
  A layout pass still due at that point moved the line by 0.3 px first. In [40 traced shard runs](https://github.com/ScientFactory/scient-desktop/actions/runs/52230662267)
  five failed this way, and each held the line within 0.46 px of its place at the key.
  The three tests that watch the written line now measure from the key, with the same limit. A forced move before the key
  failed the old tests 5 of 12 times and the new ones none of 12. Removing the hold still fails all three.

### December 26, 2026

- Test Web 2 › Test › `ChatView.previewState.scient.browser.test.tsx` › recovers again when a retry reuses the run and its ending is missed too.
  After the Stop button disappeared, line 263 expected three subscriptions to `reply-retried` and saw two in the [queue run for #1650](https://github.com/ScientFactory/scient-desktop/actions/runs/51629743301/job/159586069327).
  The [rerun](https://github.com/ScientFactory/scient-desktop/actions/runs/51629743301/job/159600003446) passed on the same merge commit (`d942775f68b`), as did all ten tests in the file on three local Chromium runs.
  The [PR #1668 run](https://github.com/ScientFactory/scient-desktop/actions/runs/51889162191/job/160426346483) failed with `No live subscription for reply-then-queued`.
  Stop can appear from the sidebar before the chat subscribes. Delaying registration by 750 ms reproduced both failures and the held-message case.
  All three now wait for the first answer from the chat before publishing updates. The same delay passed with the subscription counts unchanged.

### December 24, 2026

- Test Web 5 › Test › `responseFollow.browser.test.tsx` › stops at a substantial message mid-run, and follows the work after it once the reader reads down to the end.
  The last wait for the end failed with `expected false to be true` in PR runs
  [51480682187](https://github.com/ScientFactory/scient-desktop/actions/runs/51480682187/job/159092388454) and
  [51482226929](https://github.com/ScientFactory/scient-desktop/actions/runs/51482226929/job/159100943290).
  An earlier test left `message-11` streaming, so the report here, which has the same id, resumed that reveal and was still short when the reader scrolled.
  The streaming test now uses its own message id.
  It also showed an app bug that is still open: a reader held within the end's allowance (three lines) who scrolls the rest of the way does not rejoin the follow,
  so the message they just read keeps holding the view while the run works.
- Test Web 5 › Test › `responseFollow.browser.test.tsx` › rests between changes: no frame loop while the run works and nothing changes.
  It failed with `expected 6 to be less than or equal to 2` in
  [PR run 51475758726](https://github.com/ScientFactory/scient-desktop/actions/runs/51475758726/job/159076031465). The fault was in the test:
  the browser measured the revealed row only after the count began, and the follow's glide over the last line was counted as a loop.
  The test now waits for that measurement, then wakes the follow once at rest before counting. Holding the measurement until the count
  made the old test fail 11 of 12 runs and the new one none of 12. An idle loop added to the follow or to the reveal still fails it.

### December 23, 2026

- Test › Test › `apps/mobile-nitro/src/state/composerDrafts.test.ts` › keeps a queued message's existing mention when the run starts during the edit.
  It hit its 5 s timeout four times, each time while still loading modules inside the test:
  [queue run 51108812755](https://github.com/ScientFactory/scient-desktop/actions/runs/51108812755/job/157823717015) on 12-22, then on 12-23 PR runs
  [51262284841](https://github.com/ScientFactory/scient-desktop/actions/runs/51262284841/job/158347153281) and [51268276600](https://github.com/ScientFactory/scient-desktop/actions/runs/51268276600/job/158366745100) (#1590),
  and [queue run 51273676804](https://github.com/ScientFactory/scient-desktop/actions/runs/51273676804/job/158384655075), which removed #1589.
  The file now loads its modules before any test starts, taken unchanged from T3's pingdotgg/t3code#63238.
  With a 50 ms test limit the old file failed 3 of 3 runs and the new one passed 3 of 3.

### December 21, 2026

- Test Server 9 › Test › `ChromeTabs.test.ts` › a Chrome write waits while the person types, masks their edit, and goes on once they pause.
  [Queue run](https://github.com/ScientFactory/scient-desktop/actions/runs/50609354161/job/156162090153) expected `agent` after the snapshot and got `human` at line 590.
  The [same test on the queue base](https://github.com/ScientFactory/scient-desktop/actions/runs/50608645582/job/156159872797) passed.
  One occurrence on December 20.
- Test Server 11 › Test › `HumanControl.test.ts` › distinguishes individual relay presses from real trusted input in a loaded page and after navigation.
  [Queue run](https://github.com/ScientFactory/scient-desktop/actions/runs/50609354161/job/156162090207) timed out after 120 s.
  The [same test on the queue base](https://github.com/ScientFactory/scient-desktop/actions/runs/50608645582/job/156159872903) passed.
  [Queue Server 3](https://github.com/ScientFactory/scient-desktop/actions/runs/50609593841/job/156162853529)
  also timed out on December 20 (2 total). Later that day
  [PR Server 3](https://github.com/ScientFactory/scient-desktop/actions/runs/50677804232/job/156376402951)
  still saw a pause after observation at line 638 (1).

Playwright can finish a key before the activity observer on a different session receives it.
Delaying the first repeated key by one event loop turn left only 9,900 ms of simulated use.
The relay waited for 10,000 ms on a clock that had stopped. Delaying the last key instead
reproduced both ownership failures. The same delay on the second letter of the draft test
split one continuous use into two. The tests now wait for the observer's typing event for
each letter before moving the clock. All four forced cases passed. The hosted logs show
the symptoms but do not record event ordering.

- Linux packaging › AppImage and native runtime › Qualify extracted package › packaged desktop launch.
  [Queue run](https://github.com/ScientFactory/scient-desktop/actions/runs/50805896697/job/156791864416)
  failed with `Packaged desktop launch/shutdown failed` at `qualify-linux-packaged-runtime.mjs:278`
  and removed #1413, which leaves the launch and the smoke unchanged. The same job passed on
  that PR's head and on main that day (1).

The app started slowly, and its backend was still starting when the smoke sent SIGTERM 8 s
after launch. The smoke failed about 8 s after `before-quit`, consistent with its shutdown
deadline. The log cannot distinguish a main process that failed to exit from inherited
output that failed to drain, so the cause is unknown. The check now writes output to files,
as on Windows, and still requires main to exit within 8 s. After a 2 s settle, it waits up
to 15 s, then fails if any process it can see running from the package is still there, and
names each one. It also names, without failing, any other process still holding the output.
The failure message now gives the exit code, signal and whether a forced kill was needed.
Owner: Linux packaging.

### December 19, 2026

- Test Web 12 › Test › `LatexVisualEditor.documentBoundary.browser.test.tsx` › keeps the end in view through the layout that follows opening.
  The caret ended 3.275 to 3.295 px outside the reading area in
  [queue Web 12](https://github.com/ScientFactory/scient-desktop/actions/runs/50359352892/job/155358104975) on December 18 (1),
  then on December 19 in [PR Web 12](https://github.com/ScientFactory/scient-desktop/actions/runs/50475440880/job/155745759963) (2,
  [passed on rerun](https://github.com/ScientFactory/scient-desktop/actions/runs/50475440880/job/155750665255)),
  [queue Web 12](https://github.com/ScientFactory/scient-desktop/actions/runs/50477809749/job/155753238122) (3) and
  [PR Web 12](https://github.com/ScientFactory/scient-desktop/actions/runs/50480804347/job/155762335368) (4).
  An earlier December 19 [PR Web 12](https://github.com/ScientFactory/scient-desktop/actions/runs/50447698944/job/155658544038)
  also saw 3.275 px before the fix (5 total, [rerun passed](https://github.com/ScientFactory/scient-desktop/actions/runs/50447698944/job/155661215291)).
  The assertion reported neither the side nor the held line, so the cause is inferred, not
  reproduced. The reading anchor returns the held line to its offset after every layout pass,
  so the same overshoot each time suggests the end key held the line while it was already cut
  off: during layout the scroll range can end above the caret's real line, and the scroll that
  reveals it stops short. The key now holds the nearest offset that shows the line whole
  (`latexBoundaryCaretTop`, unit tested), and the anchor scrolls there once layout extends the
  range. The browser case pressed the key at a moment it did not control, sometimes after layout
  had settled. It now holds the math font so no page is laid out before the key, ends the scroll
  range halfway down the last line, checks the line was cut off when the key anchored it, and
  failed with the fix reverted. A failure now names the side, the scroll and the held line.
  About 200 instrumented hosted runs (CPU throttling, delayed math rendering, busy workers,
  held fonts) did not reproduce the original overshoot.
- Test › `LatexVisualEditor.formatCaret.browser.test.tsx` › text typed right after a paragraph prefix stays in the block it made.
  One Undo left part of `New ` in four runs. Web 10 kept `Ne` after a heading in
  [the queue](https://github.com/ScientFactory/scient-desktop/actions/runs/50313754955/job/155199891059) (1).
  Web 5 kept `N` after a bullet in [a PR](https://github.com/ScientFactory/scient-desktop/actions/runs/50318391575/job/155215875708) (2)
  and `New` after a quote in [another PR](https://github.com/ScientFactory/scient-desktop/actions/runs/50321474501/job/155228201870) (3).
  Web 7 kept `Ne` after a numbered list in [a PR](https://github.com/ScientFactory/scient-desktop/actions/runs/50360047786/job/155360152967) (4).
  [Web 5](https://github.com/ScientFactory/scient-desktop/actions/runs/50321474501/job/155279290647) and [Web 7](https://github.com/ScientFactory/scient-desktop/actions/runs/50360047786/job/155371832211) passed on rerun.
  Setting the gap between two typing transactions to 501 ms reproduced all four results.
  At 500 ms each Undo removed the whole word. CI logged total typing time only.
  On December 19 it kept `Ne` after a heading in [queue Web 7](https://github.com/ScientFactory/scient-desktop/actions/runs/50479828053/job/155759434087) (5)
  and `N` in a bullet in [PR Web 2](https://github.com/ScientFactory/scient-desktop/actions/runs/50486191303/job/155778714348) (6).
  Two more pre-fix cases on December 19 bring the total to eight. A bullet kept `Ne` in
  [PR Web 7](https://github.com/ScientFactory/scient-desktop/actions/runs/50447698944/job/155658543930)
  (7, [rerun passed](https://github.com/ScientFactory/scient-desktop/actions/runs/50447698944/job/155661215221)).
  A quote kept `N` in [cancelled PR Web 2](https://github.com/ScientFactory/scient-desktop/actions/runs/50499175808/job/155818667429) (8).
  The cause is inferred, with strong support: the 501 ms reproduction gives the same results, and
  queue Web 7 spent 2920 ms on 7 keys, though CI logged no per-transaction times. Undo history
  starts a new step after a 500 ms pause. The test now types through `typeQuickly`,
  which gives every transaction of the burst the first key's time, so Undo steps follow only
  the editor's own history boundaries and the two distinct Undo assertions stay.
- Test › `LatexVisualEditor.experience.browser.test.tsx` › an apostrophe typed in a paragraph or list item.
  Undo left `don't` in a list in [Web 6](https://github.com/ScientFactory/scient-desktop/actions/runs/50287260063/job/155109346086) (1)
  and `do` in a paragraph in [Web 10](https://github.com/ScientFactory/scient-desktop/actions/runs/50322616373/job/155235896253) (2)
  and [Web 7](https://github.com/ScientFactory/scient-desktop/actions/runs/50354294329/job/155345150299) (3).
  All three PR runs were later cancelled. A 501 ms transaction gap reproduced both results.
  Both cases passed with 10 ms gaps. The cause is inferred from that reproduction, as for
  `formatCaret` above. The test now types `don't ` through `typeQuickly` and keeps both Undo
  assertions.
- Test › `mathEquationNumbers.browser.test.ts` › moves a long row's number under it only where the next row leaves room.
  Three attribute writes appeared in the idle window on December 18 in
  [cancelled PR Web 2](https://github.com/ScientFactory/scient-desktop/actions/runs/50282589559/job/155093256066) (1),
  [PR Web 2](https://github.com/ScientFactory/scient-desktop/actions/runs/50283855731/job/155097482452) (2, [passed on rerun](https://github.com/ScientFactory/scient-desktop/actions/runs/50283855731/job/155115016311)),
  [queue Web 6](https://github.com/ScientFactory/scient-desktop/actions/runs/50307972312/job/155179342028) (3),
  [cancelled PR Web 6](https://github.com/ScientFactory/scient-desktop/actions/runs/50313803711/job/155199719492) (4),
  [PR Web 12](https://github.com/ScientFactory/scient-desktop/actions/runs/50323293798/job/155236564320) (5) and
  [PR Web 12](https://github.com/ScientFactory/scient-desktop/actions/runs/50333141472/job/155274948656) (6).
  Sampling immediately after initial placement reproduced all three writes. Bottom padding
  changes the block's height and the resize pass adjusts the three row positions.
  The test now checks the final geometry after that pass, then watches six full idle frames.
  The hosted failures did not log which attributes changed.

### December 18, 2026

- Test Web 9 › Test › `latexUnreadCaret.browser.test.ts` › keeps a caret a key moved just after the editor gained focus.
  With inline redraw, the selection listener never saw the move in [one PR run](https://github.com/ScientFactory/scient-desktop/actions/runs/50219053921/job/154882186324).
  [The rerun](https://github.com/ScientFactory/scient-desktop/actions/runs/50219053921/job/154889382614) passed.
  Forcing the focus callback between Arrow Left and the editor reading the move produced
  `abcdZ` instead of `abcZd`. Native navigation now ends the pending focus repair.
  Editors owns the regression test. The hosted run did not trace the callback order.

### December 17, 2026

- Test Server 7 › Test › `TranscriptionJobs.test.ts` › creates a new correction revision and preserves the completed parent.
  One [PR run](https://github.com/ScientFactory/scient-desktop/actions/runs/50035107676/job/154242783149) reported `busy`.
  [The rerun](https://github.com/ScientFactory/scient-desktop/actions/runs/50035107676/job/154250969055) passed.
  #1474 waits for the service to finish the job before review.
- Test Web 12 › Test › `LatexVisualEditor.activation.browser.test.tsx` › object tools.
  The figure and table buttons could not be pressed. #1477 prevents a stale draft notice from displacing them.
  6 CI runs on December 17 with these failed jobs.
  [PR 50055037237](https://github.com/ScientFactory/scient-desktop/actions/runs/50055037237/job/154311571286),
  [PR 50058567182](https://github.com/ScientFactory/scient-desktop/actions/runs/50058567182/job/154323281932),
  [PR 50085779901](https://github.com/ScientFactory/scient-desktop/actions/runs/50085779901/job/154418687677),
  [queue 50092793649](https://github.com/ScientFactory/scient-desktop/actions/runs/50092793649/job/154444707492),
  [queue 50097273981](https://github.com/ScientFactory/scient-desktop/actions/runs/50097273981/job/154459718976),
  [PR 50097928043](https://github.com/ScientFactory/scient-desktop/actions/runs/50097928043/job/154462061845).
- Test Web 12 › Test › `LatexVisualEditor.pagedGlue.browser.test.tsx` › reveals blocks at their reserved size.
  No pass followed growth. #1479 follows late size reports.
  2 CI runs on December 17 with these failed jobs.
  [main 50100984937](https://github.com/ScientFactory/scient-desktop/actions/runs/50100984937/job/154472688710),
  [queue 50104060845](https://github.com/ScientFactory/scient-desktop/actions/runs/50104060845/job/154483388868).
- Test Web 7 and 10 › Test › `latexReadingAnchor.browser.test.tsx` › stays still while its page’s glue above it changes.
  Paragraph 22 moved over 0.51 px. #1482 waits for drawn formulas.
  13 CI runs on December 17 with these failed jobs.
  [PR 50086836901](https://github.com/ScientFactory/scient-desktop/actions/runs/50086836901/job/154422463302),
  [PR 50096381067](https://github.com/ScientFactory/scient-desktop/actions/runs/50096381067/job/154456457274),
  [PR 50097928043](https://github.com/ScientFactory/scient-desktop/actions/runs/50097928043/job/154462061436),
  [queue 50100789226](https://github.com/ScientFactory/scient-desktop/actions/runs/50100789226/job/154472006878),
  [main 50107490636](https://github.com/ScientFactory/scient-desktop/actions/runs/50107490636/job/154495672820),
  [PR 50109008797](https://github.com/ScientFactory/scient-desktop/actions/runs/50109008797/job/154500984575),
  [PR 50116086212](https://github.com/ScientFactory/scient-desktop/actions/runs/50116086212/job/154525974419),
  [PR 50117397754](https://github.com/ScientFactory/scient-desktop/actions/runs/50117397754/job/154530352547),
  [PR 50122116371](https://github.com/ScientFactory/scient-desktop/actions/runs/50122116371/job/154547375085),
  [PR 50122116371 attempt 2](https://github.com/ScientFactory/scient-desktop/actions/runs/50122116371/job/154560935974),
  [PR 50122649911](https://github.com/ScientFactory/scient-desktop/actions/runs/50122649911/job/154549107373),
  [PR 50125733168](https://github.com/ScientFactory/scient-desktop/actions/runs/50125733168/job/154559942886),
  [PR 50129783610](https://github.com/ScientFactory/scient-desktop/actions/runs/50129783610/job/154574262362),
  [PR 50135840550](https://github.com/ScientFactory/scient-desktop/actions/runs/50135840550/job/154595490593).
- Test Web 12 › Test › `LatexVisualEditor.activation.browser.test.tsx` › Insert › Document blocks › Table of contents.
  The text lacked `qMi𝛼d`. #1480 keeps the selection across redraws.
  1 CI run on December 17 with these failed jobs.
  [PR 50085779901 attempt 2](https://github.com/ScientFactory/scient-desktop/actions/runs/50085779901/job/154432214720).

### December 16, 2026

- Test Server 6 › Test › `ServerBrowserPage.test.ts` › stops typing when clearing the target or typing a character moves focus.
  The rejection had the expected tag but missed `1 of 5`. Four PR runs, three on December 15
  ([49528834707](https://github.com/ScientFactory/scient-desktop/actions/runs/49528834707/job/152487738686),
  [49629414156](https://github.com/ScientFactory/scient-desktop/actions/runs/49629414156/job/152846606615),
  [49667648957](https://github.com/ScientFactory/scient-desktop/actions/runs/49667648957/job/152983113353))
  and [49747795828](https://github.com/ScientFactory/scient-desktop/actions/runs/49747795828/job/153251737209) on December 16. The first two passed on rerun.
  #1437 checks what reached both fields and allows for keys sent before blur was reported.
- Test Web 5 › Test › `fileOverwriteRecovery.scient.browser.test.tsx`. After restart the text was
  `base mine` instead of `base mine more`. With the file still missing, five PR runs wrote the shorter text to disk.
  Three on December 15 ([49616174084](https://github.com/ScientFactory/scient-desktop/actions/runs/49616174084/job/152798773405),
  [49656953236](https://github.com/ScientFactory/scient-desktop/actions/runs/49656953236/job/152945040891),
  [49669628074](https://github.com/ScientFactory/scient-desktop/actions/runs/49669628074/job/152990391107))
  and two on December 16 ([49751492283](https://github.com/ScientFactory/scient-desktop/actions/runs/49751492283/job/153271758184),
  [49834754184](https://github.com/ScientFactory/scient-desktop/actions/runs/49834754184/job/153570956975)).
  The first and third December 15 runs passed on rerun.
  With the file back, two PR runs failed in the editor, [49653220178](https://github.com/ScientFactory/scient-desktop/actions/runs/49653220178/job/152931663285) on December 15
  and [49834754184](https://github.com/ScientFactory/scient-desktop/actions/runs/49834754184/job/153552203330) on December 16 (also [attempt two](https://github.com/ScientFactory/scient-desktop/actions/runs/49834754184/job/153564354244)).
  The pending discard case received `outside more` instead of `base mine more` on December 16
  in two PR runs, [49751492283](https://github.com/ScientFactory/scient-desktop/actions/runs/49751492283/job/153263890582) (also [attempt three](https://github.com/ScientFactory/scient-desktop/actions/runs/49751492283/job/153275672293))
  and [49834754184](https://github.com/ScientFactory/scient-desktop/actions/runs/49834754184/job/153576046052), and one [queue run](https://github.com/ScientFactory/scient-desktop/actions/runs/49851190446/job/153611028484).
  #1458 waits for the saved draft before restart and the missing-file state before restoring the disk.
- Test Web 12 › Test › `FilePreviewPanel.browser.test.tsx` › rendered Markdown keyboard scrolling ›
  pages with Space and Shift+Space instead of typing into the composer. On December 16,
  `scrollTop` ended between 1 and 20 instead of zero in 11 runs.
  Seven PR runs ([49755078062](https://github.com/ScientFactory/scient-desktop/actions/runs/49755078062/job/153276007929),
  [49759524471](https://github.com/ScientFactory/scient-desktop/actions/runs/49759524471/job/153290847595),
  [49800684235](https://github.com/ScientFactory/scient-desktop/actions/runs/49800684235/job/153431893339),
  [49803544968](https://github.com/ScientFactory/scient-desktop/actions/runs/49803544968/job/153441978717),
  [49807615046](https://github.com/ScientFactory/scient-desktop/actions/runs/49807615046/job/153456110194),
  [49824481896](https://github.com/ScientFactory/scient-desktop/actions/runs/49824481896/job/153517412914),
  [49913781082](https://github.com/ScientFactory/scient-desktop/actions/runs/49913781082/job/153834090903)),
  two queue runs ([49762906480](https://github.com/ScientFactory/scient-desktop/actions/runs/49762906480/job/153302483866),
  [49914003869](https://github.com/ScientFactory/scient-desktop/actions/runs/49914003869/job/153835122603)),
  one [main push](https://github.com/ScientFactory/scient-desktop/actions/runs/49854328553/job/153622330833) and one [scheduled run](https://github.com/ScientFactory/scient-desktop/actions/runs/49810960894/job/153467975128).
  Saving a 20 px offset for the preceding PageDown fixture reproduced the failure on the
  second queue commit. Space moved from 20 to 540 and Shift+Space returned to 20.
  #1463 gives the Space test its own path and checks both positions. Files owns this check.

On 2026-12-15, `fileOverwriteRecovery.scient.browser.test.tsx` in the Test step
found the disk still `null` after clicking Recreate file. The coordinator now offers
recreation after it finishes recording the missing file. Six runs across two cases.

- Trigger A, the file stays gone (line 715). Three Test Web 5 PR runs,
  [49615211516](https://github.com/ScientFactory/scient-desktop/actions/runs/49615211516/job/152795895974),
  [49618102564](https://github.com/ScientFactory/scient-desktop/actions/runs/49618102564/job/152806269885),
  [49635354857](https://github.com/ScientFactory/scient-desktop/actions/runs/49635354857/job/152867599463).
- When the file is gone, then the file is deleted (line 818). Four runs,
  [Web 10 PR](https://github.com/ScientFactory/scient-desktop/actions/runs/49602309565/job/152748901039),
  [Web 5 PR with both failures](https://github.com/ScientFactory/scient-desktop/actions/runs/49615211516/job/152795895974),
  [Web 5 PR](https://github.com/ScientFactory/scient-desktop/actions/runs/49656740370/job/152944730696)
  and [Web 5 schedule](https://github.com/ScientFactory/scient-desktop/actions/runs/49659700084/job/152954794563).

On 2026-12-14, two Library route tests in `LibrarySourcesRoutes.test.ts` exceeded the
status poll's deadline in Test Server 8. They now await the real file operations.

- The restore still reported `preparing` instead of `ready` in [a PR on 12-13](https://github.com/ScientFactory/scient-desktop/actions/runs/49125256414/job/151115583726)
  (Server 3) and [a PR on 12-14](https://github.com/ScientFactory/scient-desktop/actions/runs/49393640328/job/152024421499)
  (Server 8, second attempt passed). Two runs.
- [The join in the queue](https://github.com/ScientFactory/scient-desktop/actions/runs/49396393184/job/152034379682)
  reported `The join is running.` and cleanup hit `ENOTEMPTY`. One run.

### Server setup on December 14, 2026

[#1394](https://github.com/ScientFactory/scient-desktop/pull/1394) replaced the old FFmpeg 6.0.1 download.
[#1400](https://github.com/ScientFactory/scient-desktop/pull/1400) keys its replacement by both
checksums. Keep both verifications. A [successful sibling](https://github.com/ScientFactory/scient-desktop/actions/runs/49309503127/job/151723529914)
verified the old archive. The other runners below failed before tests. These setup failures
cannot be quarantined. Server CI owns any recurrence.

Test Server shard numbers link to each failed job at `Install ffmpeg`. There were
36 checksum mismatches and three connection timeouts in 13 runs, including a second
failure of Server 1 on the same PR run. [The first affected job passed on its second attempt](https://github.com/ScientFactory/scient-desktop/actions/runs/49304972277/job/151719075308).

| Run               | Checksum mismatch                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | curl 28                                                                                                                                                                                         | Jobs |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---: |
| PR 49304972277    | [1](https://github.com/ScientFactory/scient-desktop/actions/runs/49304972277/job/151707245263)                                                                                                                                                                                                                                                                                                                                                                                                  | —                                                                                                                                                                                               |    1 |
| Queue 49307105508 | [1](https://github.com/ScientFactory/scient-desktop/actions/runs/49307105508/job/151714864209), [9](https://github.com/ScientFactory/scient-desktop/actions/runs/49307105508/job/151714864312)                                                                                                                                                                                                                                                                                                  | —                                                                                                                                                                                               |    2 |
| Queue 49309503127 | [5](https://github.com/ScientFactory/scient-desktop/actions/runs/49309503127/job/151723529915), [6](https://github.com/ScientFactory/scient-desktop/actions/runs/49309503127/job/151723529770)                                                                                                                                                                                                                                                                                                  | [7](https://github.com/ScientFactory/scient-desktop/actions/runs/49309503127/job/151723530056)                                                                                                  |    3 |
| PR 49312508441    | [1](https://github.com/ScientFactory/scient-desktop/actions/runs/49312508441/job/151733772542), [8](https://github.com/ScientFactory/scient-desktop/actions/runs/49312508441/job/151733772682), [1 (attempt 2)](https://github.com/ScientFactory/scient-desktop/actions/runs/49312508441/job/151748218803)                                                                                                                                                                                      | —                                                                                                                                                                                               |    3 |
| PR 49313473138    | [5](https://github.com/ScientFactory/scient-desktop/actions/runs/49313473138/job/151737249326), [6](https://github.com/ScientFactory/scient-desktop/actions/runs/49313473138/job/151737249712), [10](https://github.com/ScientFactory/scient-desktop/actions/runs/49313473138/job/151737249380)                                                                                                                                                                                                 | —                                                                                                                                                                                               |    3 |
| PR 49316884726    | [2](https://github.com/ScientFactory/scient-desktop/actions/runs/49316884726/job/151750112893), [3](https://github.com/ScientFactory/scient-desktop/actions/runs/49316884726/job/151750112792)                                                                                                                                                                                                                                                                                                  | —                                                                                                                                                                                               |    2 |
| PR 49318354094    | [1](https://github.com/ScientFactory/scient-desktop/actions/runs/49318354094/job/151755384985), [6](https://github.com/ScientFactory/scient-desktop/actions/runs/49318354094/job/151755385205), [7](https://github.com/ScientFactory/scient-desktop/actions/runs/49318354094/job/151755384982), [9](https://github.com/ScientFactory/scient-desktop/actions/runs/49318354094/job/151755384955), [11](https://github.com/ScientFactory/scient-desktop/actions/runs/49318354094/job/151755385162) | —                                                                                                                                                                                               |    5 |
| Queue 49321519138 | [8](https://github.com/ScientFactory/scient-desktop/actions/runs/49321519138/job/151766738465)                                                                                                                                                                                                                                                                                                                                                                                                  | —                                                                                                                                                                                               |    1 |
| Queue 49321521833 | [1](https://github.com/ScientFactory/scient-desktop/actions/runs/49321521833/job/151767107553), [4](https://github.com/ScientFactory/scient-desktop/actions/runs/49321521833/job/151767107561), [8](https://github.com/ScientFactory/scient-desktop/actions/runs/49321521833/job/151767107547), [9](https://github.com/ScientFactory/scient-desktop/actions/runs/49321521833/job/151767107543), [11](https://github.com/ScientFactory/scient-desktop/actions/runs/49321521833/job/151767107531) | —                                                                                                                                                                                               |    5 |
| Queue 49324547556 | [4](https://github.com/ScientFactory/scient-desktop/actions/runs/49324547556/job/151777122680), [6](https://github.com/ScientFactory/scient-desktop/actions/runs/49324547556/job/151777122738), [11](https://github.com/ScientFactory/scient-desktop/actions/runs/49324547556/job/151777122840)                                                                                                                                                                                                 | —                                                                                                                                                                                               |    3 |
| Queue 49326012213 | [1](https://github.com/ScientFactory/scient-desktop/actions/runs/49326012213/job/151782473840), [2](https://github.com/ScientFactory/scient-desktop/actions/runs/49326012213/job/151782473408), [6](https://github.com/ScientFactory/scient-desktop/actions/runs/49326012213/job/151782473497)                                                                                                                                                                                                  | [3](https://github.com/ScientFactory/scient-desktop/actions/runs/49326012213/job/151782473867), [10](https://github.com/ScientFactory/scient-desktop/actions/runs/49326012213/job/151782473513) |    5 |
| Queue 49326377542 | [1](https://github.com/ScientFactory/scient-desktop/actions/runs/49326377542/job/151783796861), [6](https://github.com/ScientFactory/scient-desktop/actions/runs/49326377542/job/151783796887), [7](https://github.com/ScientFactory/scient-desktop/actions/runs/49326377542/job/151783796827), [8](https://github.com/ScientFactory/scient-desktop/actions/runs/49326377542/job/151783796918), [9](https://github.com/ScientFactory/scient-desktop/actions/runs/49326377542/job/151783796911)  | —                                                                                                                                                                                               |    5 |
| Main 49329918576  | [4](https://github.com/ScientFactory/scient-desktop/actions/runs/49329918576/job/151796467578)                                                                                                                                                                                                                                                                                                                                                                                                  | —                                                                                                                                                                                               |    1 |

### Earlier fixes

`ProviderRuntimeManager.test.ts` › keeps the server usable and retains intent when initial pruning cannot persist failed once in [Test Server 3 on 2026-12-13](https://github.com/ScientFactory/scient-desktop/actions/runs/49073106280/job/150951080627) with `ENOTEMPTY` removing `provider-runtimes/.background`. [#1366](https://github.com/ScientFactory/scient-desktop/pull/1366) closes the manager's change streams before removing the fixture.

`responseFollow.browser.test.tsx` › yields to the reader scrolling down mid-follow, then carries on from where they stop failed four times with `expected 0 to be greater than 1` at the final scroll range check. [Web 7 on 2026-12-05](https://github.com/ScientFactory/scient-desktop/actions/runs/47478698402/job/145544291431) was followed by [PR Web 10 on 2026-12-12](https://github.com/ScientFactory/scient-desktop/actions/runs/48907922500/job/150415733859), [scheduled Web 10 on 2026-12-12](https://github.com/ScientFactory/scient-desktop/actions/runs/49003115191/job/150724394309) and [PR Web 10 on 2026-12-13](https://github.com/ScientFactory/scient-desktop/actions/runs/49136144972/job/151150371244). The last passed on attempt 2. [#1366](https://github.com/ScientFactory/scient-desktop/pull/1366) waits for the browser to measure the revealed row and gives each answer a fresh identity.

`PullRequestDetailPanel.permissions.browser.test.tsx` › keeps a merge and a review on the head the reader was shown until they load new commits failed once in [Web 11 on 2026-12-13](https://github.com/ScientFactory/scient-desktop/actions/runs/49136144972/job/151150371282). The click on “Confirm merge?” timed out after 27734 ms. Attempt 2 passed. [#1366](https://github.com/ScientFactory/scient-desktop/pull/1366) keeps focus changes between clicks from disarming the confirmation in this test.

`readerScrolling.browser.test.tsx` › leaves a scroll without reader input where it is while a fresh open settles at the end failed twice in Web 9 with `AssertionError: expected "vi.fn()" to not be called with arguments: [ 'geometry:open-settling-scroll' ]`: in main's [scheduled run 45990328321](https://github.com/ScientFactory/scient-desktop/actions/runs/45990328321) on 2026-11-27 and in [PR run 48989012759](https://github.com/ScientFactory/scient-desktop/actions/runs/48989012759/job/150679114909) on 2026-12-12 (a docs-only change; attempt 2 on the same head passed). The fault was in the test. It waited for the browser's native scroll event with `vi.waitFor`, which moves an installed fake clock 50 ms per poll, and the opening reports itself positioned a few fake frames after it reaches the end. When the runner delivered that scroll event late, the opening was positioned before the reader moved. Delivering the event 600 ms late failed the same way locally, 2 of 2. The test now waits for the event without moving the clock: the same delay of 600 ms, 1.5 s and 3 s passed 3 of 3 each. With the restore no longer ended by a scroll without input, it still fails. Three more Web 9 failures on 2026-12-13 had a different signature, `expected 9381 to be +0`, in [PR run 49111310844](https://github.com/ScientFactory/scient-desktop/actions/runs/49111310844/job/151071623293), [PR run 49113121411](https://github.com/ScientFactory/scient-desktop/actions/runs/49113121411/job/151077414154) (job failed before cancellation) and [PR run 49146316181](https://github.com/ScientFactory/scient-desktop/actions/runs/49146316181/job/151182797119) (five total across both signatures). The capture listener released the test before the application recorded the scroll. [#1366](https://github.com/ScientFactory/scient-desktop/pull/1366) waits on the scroll target after the application listener. With fresh thread keys, failures went from 17 of 40 to 0 of 100. Owner: chat timeline.

`readerScrolling.browser.test.tsx` › lets a wheel over a covered opening take over where the reader is timed out at 30 s twice on 2026-12-11, both in Web 9: [queue run 48773321276](https://github.com/ScientFactory/scient-desktop/actions/runs/48773321276/job/149943073281), which removed #1125, and [PR run 48803032944](https://github.com/ScientFactory/scient-desktop/actions/runs/48803032944/job/150045999196). Both traces stopped in the `wheel` step on `.scient-reading-ui > div > div:nth-child(3)`, the opening cover. The fault was in the test. Vitest advances an installed fake clock by 50 ms every 50 ms while a browser action waits for its target, and the cover's fallback removes it 1 s into the opening, so a wheel that took more than 1 s on the runner waited for an element that was gone. A 1.5 s delay before the provider's wheel failed with the CI signature 3 of 3 times. The test now wheels through a `wheelOver` browser command, which does not move the fake clock, and passed 3 of 3 with the same delay and 2 of 2 with 3 s at `SCIENT_TEST_CPU_THROTTLE=6`. With the cover's wheel forwarding removed it still fails. Owner: chat timeline.

`RightPanelTabs.browser.test.tsx` › slides a passed tab right by the width of a dragged selection failed in [Web 10 on 2026-12-12](https://github.com/ScientFactory/scient-desktop/actions/runs/48915011330/job/150440034744). Playwright scrolled to “Linked items” during the drag, then reported `Element is outside of the viewport`. The three tabs needed 254 px and the strip had 117 px. A 350 ms delay between scrolling and measuring the target reproduced the failure. The sorting fixture now gives all three tabs room and restores the viewport afterward. The same delay passed with CPU throttled 6×. Reversing the sort direction or dropping the gap still failed the distance checks. Owner: web panels.

`ScientSourcesPanel.browser.test.tsx` › saves My note across a deferred metadata revision (left editor: false) was fixed on 2026-12-09. It failed once that day, in Web 6 of [PR run 48288850953](https://github.com/ScientFactory/scient-desktop/actions/runs/48288850953/job/148250883787) (#1302, a server-only change), with `AssertionError: expected "vi.fn()" to be called 2 times, but got 3 times`. The fault was in the test. My note autosaves 600 ms after the last edit, and the test typed its second edit key by key: on the runner the seven keys of ", again" took 1.66 s, so a pause between two keys saved a half-typed note before the blur saved the whole one. A 700 ms pause in the middle of that typing failed the same way locally. Each edit is now entered as one input (`userEvent.fill`); with a 700 ms pause before each blur it passed 3 of 3 runs. Owner: Sources.

`OmpNativeRetirement.integration.test.ts` › C388 two public Stops share held shutdown, refuse old-target restart, then allow fresh continuation was fixed on 2026-12-08. It failed twice on 12-07 with `PlatformError: NotFound: FileSystem.stat` on the session's `scient-extension-*.bootstrap.json`: Test Server 12 of [queue run 47800408901](https://github.com/ScientFactory/scient-desktop/actions/runs/47800408901/job/146565028356), which removed #1260, and of [PR run 47913073528](https://github.com/ScientFactory/scient-desktop/actions/runs/47913073528/job/146955719965). The fault was in the test harness. Its evidence snapshot listed the session folder, then read each file, and the session deletes the bootstrap once OMP has read it. A file gone between the listing and the read now shows as removed in the evidence. Creating a bootstrap file before the listing and deleting it right after failed C388 with the CI error before the change, and C388 and C389 passed after it. Owner: OMP orchestration.

CheckpointRollbackService.taskFolder › restores a task folder storage cleanup removed before rewinding it was closed on 2026-12-07. T3 #45217 (f61b975feb6) stopped rollback racing the recreated checkout's index refresh, the lock this row recorded. It reached main on 11-29, after every listed occurrence. No scheduled or queue run failed this way since, and 35 parallel local runs passed. The case stays as upstream has it. Owner: checkpoints.

Two more rows closed on 2026-12-07 in the T3-file purge. serverSettings › follows a settings link that is repointed to another directory was deleted, as T3 deleted it. storageCleanup › keeps another repository's worktree found at a task checkout's path moved down a level: `apps/server/src/scient/storage/GuardedWorktreeRemoval.test.ts` tests `removeGuardedCheckout` with real Git, refusing another repository's worktree and removing a registered one.

Five rows closed on 2026-12-07 in the test purge (#1251). Overleaf macOS › refuses Mac OS Extended now uses the fake volume lookup, so it no longer calls `diskutil`, which stalled with SIGPIPE; the real disk image stays. AuthoringKeybindingsSettings no longer asserts that the restore card has gone, which failed during its closing animation; the restored defaults are still checked. Both SourceDetails cases check the last save and its revision or session, so an extra autosave of a half-typed edit no longer fails them. BrowserHistoryDialog › stays cleared when a page load still on its way answers was deleted; "clears everything only after asking" covers the clear. scient-analytics: the outbox ordering case was deleted, the runtime privacy case allows 20 s for the worker to start (the 3.5 s flush limit gave `expected +0 to be 1`), and the workerRuntime backlog case drains 150 events instead of 400.

caret and range in `\(\mathbf{h}_{i}=z\)` failed twice on 11-27, both in Web 8: PR runs
[46021740683](https://github.com/ScientFactory/scient-desktop/actions/runs/46021740683/job/140582943343)
and [46080646580](https://github.com/ScientFactory/scient-desktop/actions/runs/46080646580/job/140778647456),
with `AssertionError: expected false to be true` when the clicked math field did not take focus
within the poll. The cause was not established. The test was deleted on 2026-12-06, and its row
removed. Owner: LaTeX editor.

`threadRequests.test.ts` › splits a megabyte of approval text the same way as a short one timed out at
5 s ten times from 11-27 to 11-29, all in Test 3. The last two were both attempts of PR run
[46245571651](https://github.com/ScientFactory/scient-desktop/actions/runs/46245571651)
([first](https://github.com/ScientFactory/scient-desktop/actions/runs/46245571651/job/141291888381),
[second](https://github.com/ScientFactory/scient-desktop/actions/runs/46245571651/job/141297253576)).
They took 6.2 s and 7.8 s, against 2.6 s in a passing run. Both reported only the time limit,
with no failed assertion. The test makes eight passes over 1 MiB of text under the package's default limit,
so a busy runner can exceed it. The code is not the cause: timed on their own on a Mac, the eight
passes took about 0.5 s in total, and from 256 KiB to 1 MiB each pass's time grew roughly in line
with the text. Each pass is
now its own test case with the same text and assertions, so the 5 s limit covers one pass, not all
eight. With the limit set to 200 ms on a Mac, the single test failed the same way before the
change, and all eight cases passed after it.
Owner: threads.

`ProviderInstanceRegistry.test.ts` › multi-instance codex slice (runs Codex and Claude readiness
probes from configured tilde paths; keeps usage and uncapped efforts when the CLI rejects
get_settings) failed three times on 11-26, all in Server 7: queue runs 45886236750, 45889072563
and 45894130385, which took #1144 out once and #1145 out twice. The fault was in the test's
layers. Codex and Claude start a real `npm view` latest-version lookup with its npm cache under
the test's server base directory. `ProviderLatestVersions` runs that lookup in its own layer scope,
and the test built that layer before `ServerConfig`, so `ServerConfig` removed the base directory
while npm was still writing to it. `ProviderLatestVersions` is now built after `ServerConfig`, so
its lookups are stopped first. With a stand-in `npm` that writes to its cache for 15 s, 6 to 8 of
the file's 36 tests failed this way in each of three runs before the change, and none in two runs
after.

`Extensions.browser.test.tsx` › Detail pages › reaches the agents card and the limited agent's
reason with Tab and Enter failed twice on 11-25, both in Web 12: PR runs 45598823053 and
45673791119. In both the Agents card was open and its OpenCode tile mounted, but focus was still
on the "Works with" button. The fault was in the test. After Enter, Base UI moves focus into the
card on the next animation frame, and the test read focus right after Enter returned. It now
waits for focus to reach the OpenCode tile and for its reason to open. Holding that frame until
Enter returned reproduced the CI failure 5 of 5 times; the new waits passed 5 of 5 under the same
hold and 40 of 40 without it. The test was deleted on 2026-12-06.

`latexSplitTemplates.browser.test.tsx` › template 28 (and once 26-table): native word selection
updates Source without jumping, then survives pane handoff failed four times on 11-25, all in Web 2: PR runs
45598823053 and 45644482305, queue run 45659224374, and
[main](https://github.com/ScientFactory/scient-desktop/actions/runs/45607051335). Each had an empty
native selection (`expected '' to be 'Early'`; the table case expected `ראשונה`). The fault was in the test. It double-clicked
under fake timers, and since vite-plus 1.8.0 (Vitest 5.1.1, #42489) Vitest advances a fake clock
by 50 ms every 50 ms while a browser action is pending. ProseMirror's 20 ms focus callback could
then restore its old caret before Chromium delivered the double-click's `selectionchange`.
Forcing that tick reproduced it in both the main and the table editor. The gesture now runs on
the browser's own clock. At `SCIENT_TEST_CPU_THROTTLE=6` the word-selection cases lost the selection in 1 of 63
runs before (the CI signature) and in none of 99 after. Separately, one of those 99 hit the
30 s test limit while the machine was busy; round timings varied both ways, so they show no
clear slowdown. The Source handoff now starts from a caret, set without moving focus or scrolling,
so only the double-click in Source can select the word there. The test was deleted on 2026-12-06.

The Windows voice qualification (Windows packaging › Installer and native runtime ›
Transcribe with the installed voice runtime) timed out eight times from 2026-11-09 to 11-19
with `Offline voice transcription timed out.`. The app ran whisper.cpp with four threads, one
per CPU of the 4-CPU runner, and ggml's workers spin-wait for one another. On CI's Windows
machines (2026-11-20, 1,346 transcriptions of the qualification clip) it took about 0.9 s with
nothing else running, 15 s on average and up to 58 s beside two busy programs, and never
finished beside four, at normal or lowered priority. Two threads took 1.4 s and 4.4 s. The
app now uses half the CPUs, at most four, and kills a helper that is still running 5 s after
a timeout stops it, and quitting waits for that. The row was removed on 2026-11-20.

The Intel Julia interrupt (compute_native › Real R and Julia › macos-15-intel ›
`KernelLanguages.live.test.ts` › runs Julia through IJulia …) hung until its 20-minute timeout
once, in queue run
[43764940964](https://github.com/ScientFactory/scient-desktop/actions/runs/43764940964). The
likely cause, not proven: the test signalled as soon as the run was accepted, and IJulia reports
itself busy before it runs the cell, so the interrupt could arrive before Julia ran the loop. The
Julia run now prints a marker that the test waits for before interrupting. The test also
requires the run to end, cancelled, within 30 s of the interrupt, so a lost interrupt fails in
seconds and names the interrupt's answer. The row was removed on 2026-11-20.

The Google sign-in smoke (Test 3, formerly Test 6 › Explain Google's sign-in refusal in Electron's browser)
failed three times on 2026-11-15 and 11-16 with `restartUrl: null`: queue runs
[43723636804](https://github.com/ScientFactory/scient-desktop/actions/runs/43723636804) and
[43732176668](https://github.com/ScientFactory/scient-desktop/actions/runs/43732176668), PR run
[43783146888](https://github.com/ScientFactory/scient-desktop/actions/runs/43783146888). All three
ran before #954. The smoke's `load()` accepted the previous page's finish, so the next load
started before the site's page committed and the tab had no site to restart. #954 waits for the
requested page itself to commit. No failure since; the row was removed on 2026-11-20.

`tunnel.test.ts` › SSH launch during desktop update › waits for a boot service between two
servers (archive: true) failed six times from 2026-11-18 to 11-19 with `launcher failed: Error:
spawnSync /bin/sh ETIMEDOUT`: scheduled main run
[44288104242](https://github.com/ScientFactory/scient-desktop/actions/runs/44288104242), queue run
[44261127219](https://github.com/ScientFactory/scient-desktop/actions/runs/44261127219) and PR runs 44258177112, 44273669908,
44359842716 and 44446249810. The archive launcher starts the real SSH helper on every
one-second poll, and each start loads about 640 modules, most of them `@t3tools/contracts`
(246 files in Scient, 111 in T3). The test's five-second wait meant seven starts, which took
18–22 s of the harness's 30 s `spawnSync` on passing CI runs. Ten copies at once on macOS
efficiency cores (`taskpolicy -c background`) failed 10/10 the CI way; the archive case now
waits one poll (three starts) and passes 10/10 in 18–19 s under that load. The host-Node case,
whose polls are cheap, still waits across five. Owner: Remote environments.

`imageNodeView.browser.test.ts` › Markdown image NodeView › keeps the old image while
replacement uploads and follows movement before completing failed on 11-18 (PR run
44284760346, Web 9) with `complete is not a function`: the upload never started. The test
clicked the real file input; headless Chromium dismissed the native chooser with a `cancel`
event, which cleared the pending replacement before the test's `change`. The test now stubs
the input's click. At `SCIENT_TEST_CPU_THROTTLE=6` the case alone failed 4/4 before and passes
4/4 after.

`ClaudeAdapter.test.ts` › ends a subagent's SendMessage with its result when the CLI exits
while the resume waits failed twice on 11-17 with `Claude captured Stop close remains
unresolved.` (row `claude-captured-stop-close`). The fault was in the test. Exit cleanup
holds the next start until it has read subagent transcripts from disk, and the test waited a
fixed 2,000 scheduler turns for that real I/O. It now waits for the first query's worker,
which ends only after that cleanup, before it starts the next turn. With 300 ms added to
that cleanup, the old wait fails with the CI signature and the new one passes.

Windows packaging's "Installed desktop must survive the smoke interval and drain on
shutdown" failed from 2026-11-09 to 11-11. The fault was in the check, not the
app. A helper the backend started (Azure CLI's Python, from source control
discovery) inherited the app's output pipes and could hold them past the 8 s drain
after a forced stop. The smoke now captures output to files and requires the
app's own processes to end. It also checks a normal quit.

Claude process cleanup's "stops the CLI's detached descendants when the server
goes away" failed in
[queue run 43942817923](https://github.com/ScientFactory/scient-desktop/actions/runs/43942817923/job/133565081200)
on 2026-11-16 with `the CLI stopped too: expected true to be false`. The adapter
and test were unchanged from the green PR head. The test awaited the
descendant's exit, then assumed the CLI had already exited too, but those
process exits have no ordering guarantee. The correction awaits both within the
existing 5 s budget, without changing runtime cleanup. Owner: orchestration
lifecycle.

Sources list's "keeps the project backend in the shared scroll area with every row
mounted" timed out at 30 s three times from 2026-11-17 to 11-18 (queue run
[43985084936](https://github.com/ScientFactory/scient-desktop/actions/runs/43985084936)
and PR runs
[44202093141](https://github.com/ScientFactory/scient-desktop/actions/runs/44202093141)
and [44229531297](https://github.com/ScientFactory/scient-desktop/actions/runs/44229531297)).
It mounted 3,000 eager rows, because the project backend does not virtualize,
and took 16 s of its 30 s budget on a passing Web shard. Under
`SCIENT_TEST_CPU_THROTTLE=12` it timed out the same way; at 6× it took 17 s, the
CI time. A few hundred rows already prove that every row is mounted, since the
virtualized Library mounts fewer than 60, so the test now uses 300 and takes 3.8 s
at 12×. Owner: Sources.
