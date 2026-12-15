# T3 alignment through 226bcfcacca on 2026-12-14

## Boundary

- Owned base: `61f80428bee79185da9365d20a94948f9f5f1579`.
- Previous official boundary: `807bfad2907755452ed62589abd4fc84b98593b0`.
- Frozen official target: `226bcfcacca7668105054ccbc19e3124372cb097`, no tag at the target (nearest reachable: `mobile-ios-build/testflight/3.0.0/5fb6c16bb0a6f46ffc5e0e797fc7d6a928e9c10a`).
- Range: 199 official commits, 555 incoming paths, 277 same-path overlaps with Scient, 111 initially unmerged paths.
- Literal integration merge: `1c85c642c6c86e396f27580899217aeeee4c0d87`, tree `f75f7c2b32f16409699d96703e7a4311a7f553b5`; parents are the owned base and the frozen official target.
- Owned-main catch-up: merge `f51e185b164bba17b74f932da219d041ef20dcd4` of owned main `2349cd74fb375bd1704568ec8184490729466bf9`.

Branch `codex/t3-sync-226bcfcacca-20261214` in ScientFactory/scient-desktop, Scient PR #1384.
The catch-up takes main's apt source fix and CI notes. The fetch-only upstream has push URL
`DISABLED`. The first [hosted provenance check](https://github.com/ScientFactory/scient-desktop/actions/runs/49242125494/job/151490939698)
passed on the catch-up before the cursor advanced. Qualification and publication are separate.
This alignment authorizes no release, signing, deployment, telemetry change or upstream push.

## What changed

- Search archived threads in Settings. Thread details separate the machine and workspace,
  group usage by provider and keep pull request information compact. Questions show their
  topic or provider, number the choices and retain empty answers. Copy link moves to the
  top level. Scient keeps Copy conversation as Markdown under the other copy actions.
- Mobile gains swipe preferences and changes to archive search and dictation. The mobile
  sources and translations follow T3. Shipping the mobile apps remains a separate decision.
- MCP clients can renew eligible sign-ins before expiry. Claude can take steering instructions
  during commands. Antigravity preserves question labels and context. Live command output
  refreshes pinned session activity. GitLab retains issue state across pages.
- T3 batches progress writes and projection work and reuses compiled thread search queries.
  Extracted AppImages can show manual download instructions. Keyboard handling preserves
  AltGr text and avoids collisions with macOS system shortcuts.

## Composition and review

- **Database and orchestration.** Keep Scient's immutable migration ledger. T3 migration 137
  becomes 143, the effect claim index, after Scient's scheduled-task origin. Use T3's
  batched inserts and projection reads with Scient's binding normalization, fork ranges,
  shared snapshots, captured running turns, guest state and attributed background tasks.
  Flush prior writes before reading the rows used to build the next projection. Keep one
  publication order, ownership checks for late events and repairs, task-folder rewinds
  and checkpoint capture. The test harness supplies thread viewers and command output.
  The rollback test fails the new batch after projecting its prefix.
- **Concurrent forks.** Independent review found a window between checking references and
  committing a progress rewrite. The regression inserted a reference during preparation
  and got no frozen row. The progress batch now freezes the old content immediately before
  the write in the same SQLite transaction. The regression now gets the original version.
  The full path uses the same freeze statement.
- **Concurrent handoffs.** A second review found that command and dynamic-tool updates
  still froze direct handoffs during preparation. With a capture immediately after
  preparation, the receiving agent saw replacement output. Freeze direct handoffs after
  fork copies in the same transaction, before the event insert whose row ID the projection
  reads. Inherited ranges use the frozen fork copy. Replay still expands ranges where no
  such copy exists. The regression now resolves both handoffs to the original command
  output and checks that the live item changed.
- **Provider lifecycle.** Carry forward Scient's committed answers, Stop ownership, plan
  consumption and provider-specific cancellation. When a stream ends without a terminal
  event, Scient already finalizes an abandoned committed root turn as failed. The two new
  upstream stories therefore assert a finished failed turn here, including the retained
  usage where applicable. Execution still fails in both products. Scient's existing awake
  policy counts owned background commands and subagents and excludes monitor-only waits.
  Handoff keeps the latest file change. No new agent access restriction was introduced.
- **Adapter coverage.** Port Scient cases to T3's new harness and fakes for ACP,
  Antigravity, Claude, Codex, Cursor, Muse, both OpenCode paths and Pi. Retain provider
  model resolution, process teardown, preview capability, tool and elicitation behavior.
  Keep Scient's Antigravity usage reader and labels. Usage scan cache v19 still leaves
  older caches alone and rejects a future schema. Keep the explicit version fixture
  so the next schema bump prompts a compatibility check.
- **Web.** T3's side-chat preview sync runs alongside Scient's figure follower. Keep
  environment-scoped image refresh when retaining displayed assets, the preview player,
  office file surfaces, logical direction and live trace indicators. Adopt T3's timeline,
  compact pressure warning and status layout. Remove the slow-request toast, observer and
  obsolete mocks. Carry Scient labels and Hebrew through the catalog merges.
- **Drafts.** Compose T3's image retention with Scient's per-window storage baseline.
  A remote removal or same-ID replacement used to restore stale bytes during a local
  prompt edit. Both regression cases failed before the fix. Keep the local draft separate
  from its persisted image snapshot and preserve the rule for queued-only drafts.
- **Desktop updates.** Retain Scient's download destination, channel selection, restart
  flow and background checks. Manual installs have no automatic install action. Independent
  review found the icon rail hid the footer while its header returned early. The manual
  notice now opens below the header or above the footer. The symbol leaves room for the
  offer, and dismissing restores the name. Header coverage failed before the fix. Both
  placements now check dismissal and a new version. No updater was run against a release.
- **Build and distribution.** Keep Scient's desktop packaging and separate web boot job.
  The retired CLI archive stays deleted. Check the local virtual store in desktop staging.
  Adopt T3's startup limit unchanged. The first web build loaded 65 chunks (10,459,990
  bytes) against a limit of 24. The standalone EPUB entry reached chat through the notebook
  renderer. Load the renderer in the app's attachment preview and pass it to the office
  surface there. The final build loads 22 chunks (10,417,972 bytes in the static graph).
  Only two chunks remain before the ceiling. Recheck the graph when adding eager imports.

## Evidence and limits

- [First hosted run](https://github.com/ScientFactory/scient-desktop/actions/runs/49242125836)
  exposed eight failing test jobs. Updated the packaging, retained-image, connection,
  layout, shortcut, provider-option, cache, lifecycle and rollback fixtures. The initial
  local pass also used an older Node without the required SQLite API. Use Node 26.14.0.
- Focused runs passed for 180 orchestration tests, 95 ACP and Antigravity tests, 52 draft
  tests, 27 fork and related tests, four update browser cases and 97 tests covering
  session release, execution stories, migrations, awake policy and usage. These runs overlap.
  Desktop build passed all six tasks and the startup check. The full changed-file run
  passed its non-test steps but Vite reloaded browser tests during dependency optimization.
  Rerunning all 126 selected web and browser files with the cache warm passed 1,359 tests.
  See the PR for final CI.
- [Live desktop comparison and recording](https://github.com/ScientFactory/scient-desktop/blob/9a3650e4201887bb32760bcd370ba81d2ab003f2/README.md).
  The owner accepts the documented agent review for routine alignments. Compared isolated
  macOS Electron apps with synthetic threads. Checked archive search, empty state, clearing,
  usage disclosure, drawing on a draft image and removal across reloads. Tested the manual
  offer with synthetic renderer state in light and dark themes. No native Linux or Windows
  install, mobile device, live provider session or external sign-in was exercised locally.
