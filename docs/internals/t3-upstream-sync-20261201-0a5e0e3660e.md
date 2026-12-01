# T3 alignment through 0a5e0e3660e

Scient PR #1214 integrates 253 official commits after `0f7ae4e8aea`.

## Git boundary

- Owned base: `0aa188fdf0dde6061452e0ac07ae278f338fd8af`.
- Previous official boundary: `0f7ae4e8aea9be49497376b6b3494519b5eb8b74`.
- Frozen official target: `0a5e0e3660e383a9bf224d935d32c082a6ebd03b`. No tag points to it; the
  nearest reachable is `v0.1.14-nightly.20261130.5492`.
- Range: 774 incoming paths, 354 same-path overlaps with Scient, 122 initially unmerged paths.
- Literal merge: `2a17c830647327e1327192306e51012a270472da`, tree
  `10b11c92969eb1427fe82754b3eb0e47143ccb01`. Its parents are the owned base and the frozen
  target, in that order.
- Branch `codex/t3-sync-0a5e0e3660e-20261201`. The upstream push URL is `DISABLED`.

T3 commits after the frozen target belong to the next alignment.

## Owner decisions

- **Grok.** T3 #46363 retires the Grok CLI/ACP path for the bundled Cursor SDK. The commit is in
  ancestry. The merge result keeps Scient's managed and system/custom Grok CLI paths, because
  removing a supported provider path is a separate product change. The SDK migration is its own
  follow-up. T3's other changes to the same files are kept, including Cursor SDK 1.5.3.
- **Account-deletion email.** T3 #43858 and #46428 are included with sending off unless a
  deployment sets `SCIENT_ACCOUNT_DELETION_EMAIL`. While it is off, the relay provisions no
  sending domain and stores no address. T3's notice and retry rules are unchanged. The email uses
  Scient's name and reply address and leaves out T3's 30-day promise about logs and backups.
  The worker reads the setting when a deploy is planned and when it starts. Planning passes a
  value given to the deploy command on to the worker. `deploy-relay.yml` does not pass it yet.
  Before turning it on, add it there and confirm the sender, reply address and wording.

Merging deploys the relay and applies `20261130210101_account_deletion_notice`, which adds two
nullable columns and changes no existing data.

## Composition

- T3's migration 122 is 127, after Scient's immutable ledger.
- Direct jumps in history use T3's bounded read over Scient's timeline reader, which shows the
  kept version of each item. Scient decodes each row in its own step, so a batch stops at 128 rows.
- Queued messages use T3's provider-off check. Scient still holds no queue on a provider failure.
- A workflow stop follows restarted turns. Workflow calls use Scient's tool names.
- Task-folder cleanup accepts any branch, as T3 does. Scient still isolates each checkout, checks
  local changes and the commit again, and then removes it.
- T3 #46695 opens files on drives whose native realpath fails. Scient's check around each read
  stopped those reads, so plain reads now use T3's fallback there too. Saves, file history and
  recovery keep the native lookup.
- Private pull request images need T3's source-control drivers. Documents, exports and Library
  previews issue URLs through the same function without them, so the service is optional there.
  The server's WebSocket handlers typecheck with it required.
- The side panel takes T3's tab strip and workflow-run tabs and keeps Scient's new-tab button, tab
  list, hover cards and drag-out windows. Saved captures attach through Scient's staged intake,
  which now also reports how many attachments were added.
- Scient's web fork dialog proposes a numbered title with nothing to translate, such as
  `Notizen (2)`. T3's web string for a fork title (#46840) is unused, so it and T3's scenario for
  it are removed. Mobile keeps T3's change.
- T3 #46363 also changed when **Edit from here** deletes files it set aside. Scient now keeps them
  until the provider session opens and puts them back if anything fails first. This does not
  depend on the Grok change. A new test failed on the old order: after a failed open,
  `unsaved.txt` was gone. Scient's main had the same fault.
- T3 #46363 also refuses to open a saved session when its instance ID now has another driver. Turn
  start and rewinds name the saved driver, and a rewind asks before it changes files. This is
  included too. T3's message that the Grok CLI integration was retired is not. Scient Agent and
  Oh My Pi save the same driver they run.
- When a Claude workspace probe fails, the machine's slash commands stay (#46795).
- Scient's tests render chat Markdown to static markup, so T3's syntax-theme hook gets a server
  snapshot.
- The desktop preview manager needs its `node:fs/promises` import again to read saved captures.
  Scient had removed the import, and Git kept the removal without a conflict.
- The Cursor SDK patch is now `1.5.3`, and the extension seam manifest names it.

## Review of the merge

The merge was compared with Git's automatic result. Outside the Grok change, the conflict
resolutions in code were read against it, with Scient's and T3's versions where they differed.
A line audit listed every T3-added line missing from the result. It left out translations, the
lockfile, migrations and the Grok change's own lines. The remaining differences were traced to a
decision above, except for the ACP test agent's `_t3/empty` choice, which was restored.

`d8f3c9c078a` holds the first repairs. It also returned two unneeded changes to T3's behavior: the
one-day limit on deletion emails, and the path lookup for saves.

Codex reviewed `def178569bb` independently, from source. Of its five findings:

- The rewind fault is fixed as described above.
- The fork title explanation and scenario, and the missing workflow setting, are corrected above.
- Task-folder cleanup is kept as T3 ships it (#46527). If a branch is renamed and cleanup removes
  its checkout, a resumed thread can recreate the old branch name from the default base. The
  commits stay on the renamed branch. A proper fix records each repository's own branch; this is
  a candidate to report to T3.
- Cancelling a linked workflow can still miss an agent that restarted. Scient's main and T3 both
  do this, so it is another candidate to report and is not part of this alignment.

A second Codex source review covered the rewind fix at `63cf3806219` and the rest of #46363. It
found the missing driver check, which is now included. It also found two ways a rewind can still
lose files, which need their own change:

- The set-aside files are deleted once the session opens, before the provider rewind, file restore
  and event commit finish. T3 does the same, and Scient's main deletes them earlier. By then the
  provider's conversation may already be rewound, so putting the folder back is not enough.
- Putting the folder back first deletes whatever is at that path, including files written there
  since. If the move back then fails, the originals stay set aside but the newer files are gone.
  Scient's main and T3 can also do this. Here, as in T3, it can happen until the session opens, not
  only while the checkout is recreated.

## First hosted run

Ten test jobs failed on `def178569bb`. Besides the Markdown hook above, the causes were in tests:

- Two T3 layout cases that Scient had moved to its own file came back in the merge.
- T3's bounded history tests looked for T3's query. They now read Scient's query and keep the same
  limits, and they pass.
- The SSH disconnect test wrote its record under `~/.t3`. It now uses `~/.scient-next` and passes.
- The multi-repository test lacked Scient's captured policy. The capture test's preview mock did
  not accept a missing thread, although the app's hook does.
- Two tests expected Scient's earlier behavior or T3's wording: Claude commands after a failed
  probe, and the title for a file with no preview.
- The recorded agent text sizes change by T3's own amounts: +496 bytes for MCP tools and -3 for
  Codex context. Scient added no text.

## Local verification

On macOS arm64 with Node 26.13.1 and no live-profile variables:

- All 63 package typechecks pass. The combined run passed 60 and found the missing desktop import.
  It stopped the server and mobile checks (exit 137), so those two and desktop were run separately.
- The relay typecheck passes again after its repair. The catalog, brand and all nine seam checks
  pass, as do format, lint and Knip.
- All 113 desktop preview manager tests pass.
- 1,283 focused server tests pass across workspace files, Overleaf, workflow links and the
  migration ledger. The first focused run had four failures. Three were expectations in tests
  for Scient's tool names and migration 127. The fourth was the realpath gap above. All pass now.
- The four ACP tests selected by "empty" pass, including the restored choice, and so do the
  relay's five account tests.
- Hosted CI is the full test gate for this alignment.

- After the first hosted run, the affected test files were run whole. The server, web and capture
  files pass. In the SSH file, the disconnect test passes, but two others hit their five-second
  limit on this Mac. Both passed on the hosted runner.

- With the driver check, 1,437 tests pass in 80 server files. They cover rewinds, sessions, turn
  start, restarts, forks, Oh My Pi and Scient Agent. The server typecheck passes. The new rewind
  test also checks the restored file's contents.
- On `63cf3806219`, before the driver check, 57 hosted checks had passed and none had failed when
  last read. Linux packaging was still running, and `Check` had not reported.

## Live check

The managed macOS dev app ran `27609faedc7` with fresh state for this worktree, a made-up Git
project and shared identity off. It detected this Mac's Codex login, so no message was sent.

- A browser capture was saved and attached to the chat draft, through the repaired import.
- The side panel kept Scient's New tab page and tools, and files opened in their own tabs. An AIFF
  file showed the advice to save it, with no player.
- 41 Settings and Workflows routes opened with no error page and no visible "T3" text. No page or
  console errors were recorded while the check scripts were connected.
- The debugging tool drew the live browser page too large. Measurements inside the page (539 px
  wide, the same as its frame) and the app's own 1078 × 1792 capture show that it fits.

Agent turns, live rewinds, search results in long threads, workflow runs, multi-repository
worktrees, remote machines, SSH and deletion emails were not tested live.

## Windows packaging

On `27609faedc7`, every other check that ran passed, except the two summary checks that depend on
Windows packaging. Windows packaging failed twice, on different machines, in the packaged Overleaf
check: `Native parent binding refused (win32:536870918)`. That is `0x20000006`, the helper's "not
NTFS" result. The install, upgrade and packaged terminal checks before it passed, and the backend
did not crash.

GitHub is moving the runners' `D:` drive, where CI keeps `TEMP`, from NTFS to ReFS
([notice](https://github.com/actions/runner-images/issues/15315)). Scient PR #1215, which has none
of this alignment, failed the same way. A rerun of `63cf3806219` without a fix passed, which
settles nothing during a gradual rollout. Scient PR #1216 moved only that check's folder to the
user's own temporary folder. It is on main as `5080379b2b6`, and its Windows job passed. The logs
do not name any machine's file system. The NTFS requirement is unchanged.

Main's only change since the owned base is that fix, and it combines cleanly with this branch.
Hosted CI tests the branch combined with main, and so does the merge queue, so no owned-main
catch-up was made.

## Thread transfer

The report for `27609faedc7` is within every ceiling. Its "long turn finished, work page" row
falls from 150 rows to 75 because T3's integration test now passes `workMode`. Before that, the
test measured an ordinary older page. The line that gives work pages the 75-row policy is the same
in T3 and on main, before and after this range. No history is lost, and it is not a real saving.

## Limits

Hosted CI on the final head is the remaining gate. Native Windows, Linux and mobile were not run
locally. No real rclone drive was used; the test makes the native
lookup fail.
