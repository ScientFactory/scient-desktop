# T3 alignment through 0a5e0e3660e

This alignment integrates 253 official commits after `0f7ae4e8aea`.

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
  Before turning it on, confirm the sender, reply address and wording, and that the deployed
  worker itself receives the setting.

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
- Scient's server names web forks, so T3's web string for a fork title (#46840) is unused and
  removed. Mobile keeps it.
- The desktop preview manager needs its `node:fs/promises` import again to read saved captures.
  Scient had removed the import, and Git kept the removal without a conflict.
- The Cursor SDK patch is now `1.5.3`, and the extension seam manifest names it.

## Review of the merge

The merge was compared with Git's automatic result. Outside the Grok change, the conflict
resolutions in code were read against it, with Scient's and T3's versions where they differed.
A line audit listed every T3-added line missing from the result. It left out translations, the
lockfile, migrations and the Grok change's own lines. The remaining differences were traced to a
decision above, except for the ACP test agent's `_t3/empty` choice, which was restored.

`d8f3c9c078a` holds the repairs. It also returned two unneeded changes to T3's behavior: the
one-day limit on deletion emails, and the path lookup for saves.

## Verification so far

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

Not yet done: hosted qualification, independent review and the live app check. Native Windows,
Linux and mobile were not run locally. No real rclone drive was used; the test makes the native
lookup fail.
