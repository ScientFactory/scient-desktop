# T3 alignment through aa893fc2cc3 on 2026-12-21

## Boundary

- Owned base: `3a715ea6809dbafbf5e9a3a3d9aff6df9cb5bd9d`.
- Previous official boundary: `d713ef6f1804eb46abe4249b7992449b4c3bd8a8`.
- Frozen official target: `aa893fc2cc3603255e26c1dc2948b5fcc978c47b`, no tag at the target (nearest reachable: `v0.1.18-nightly.20261219.6478`).
- Range: 473 official commits, 1060 incoming paths, 399 same-path overlaps with Scient, 92 initially unmerged paths.
- Literal integration merge: `49c4791c8e23b165716a2f2eb6b7159140e00c0e`, tree `98b5b8cb68bb9dbe96cc046ad94903e5ce5abab0`; parents are the owned base and the frozen official target.

[Scient PR #1566](https://github.com/ScientFactory/scient-desktop/pull/1566) uses
`codex/t3-sync-aa893fc2cc3-20261221`. Only origin receives pushes. The upstream push URL is
`DISABLED`. No owned-main catch-up was needed at integration. Two viewer files stayed deleted
automatically, leaving 90 paths for manual resolution.

## What changed

- People can attach a secret from the composer, limit desktop notifications to requests for
  attention and find speech models by language. Voice, Read Aloud, right-to-left layouts,
  file search and previews pick up T3's fixes.
- Mobile adds group actions, task examples, next-prompt preferences, links into file diffs and
  speech model unloading. Both mobile clients get the relevant shared contracts.
- Agents can list archived threads on request and rename environments. T3's restart, cancellation,
  checkpoint, pull request watch and remote task fixes reduce lost work and stale follow-ups.
- Service updates check the migration window. Remote cancellations and late download events no
  longer own the next update. Provider changes include per-turn ACP usage and Pi steering.

## Composition and fork footprint

- **Settings and services.** Library key selection uses T3's conditional settings write inside
  its lock. Removed Scient's second settings method. Retained durable secret directory sync
  inside T3's temporary-file cleanup, account-aware link revocation, relay identity and the
  keep-awake policy. The cloud notices and keep-awake choices could move into smaller
  Scient-owned helpers. Use T3's browser frame selection, keeping Scient's clipboard focus and
  cancellation handling. A browser test mock now enumerates frames.
- **History and orchestration.** Use T3's fork resets, predecessor lookup, rollback re-read,
  delivery retry, session suggestion checks and authorized settlement write. Removed duplicate
  resets and wake filtering. Keep Scient's lifecycle lock, path validation, attachment receipts,
  guest state, scheduled-run exception and workspace-specific checkpoints. Revalidate the
  checkout after setup and keep the same attempt when reacquiring leases. Unlike T3 #61384,
  Scient reruns setup when it rebuilds a child repository even if the task folder itself
  survived, whether it is a plain folder or a project worktree. The recreated checkout needs
  its dependencies restored. Steering keeps the active session. A history-free import
  with no linked thread reports `thread_not_found` and can be retried with history. The handoff
  test double now supplies the turn's input intent.
- **Packed history.** Adopt T3 tool and web references in deferred context and native estimates,
  measuring the rendered reference before applying size limits. Keep imported and inherited
  activity as text. Search and projection still join frozen and packed Scient rows. Isolate those
  joins and paging in Scient readers in a follow-up, with snapshot and ordering tests.
- **Storage and updates.** T3 migrations 170–173 follow Scient's published sequence as 180–183
  for task folder base branches and worktree, watch and remote result indexes. The service
  migration cutoff maps from 139 to 145. Keep the Node launcher, unknown-version handling and
  full recovery command. Keep T3's updater serialization and cancellation with Scient's install
  reservation, consent and quit policy. The Linux installation guard precedes a work prompt.
  T3's standalone installers and retired local storage importer stay deleted. The cold-launch
  test checks the actual Scient development bootstrap. Removed the unused alternate launcher.
- **Providers and transport.** Pi forwards steer intent. ACP uses T3 session state, serialized
  dispatch and cancellation while retaining the Droid prompt-written guard. Handoff keeps
  outcomes ahead of references. Cursor and Antigravity keep the applicable shared usage pool.
  Keep T3's wildcard network and IPv6 behavior. SSH uses T3's shared lock and stale-owner
  handling under Scient's directory, replacing Scient's duplicate logic.
- **Clients.** T3 now supplies scratch titles, stash handling, merge-method validation, model
  formatting and sidebar membership. Retain Scient's RTL presentation, math, workspace
  ordering, side-chat labels, pinned controls and speech language aliases. Narrow the sidebar's
  remaining settings subscriptions behind Scient hooks separately. Composed tests exposed
  repeated inline context parsing and different TIFF sample scaling. Fixed both, and gave
  the archive scroll fixture a bounded viewport so it exercises both scroll positions.
- **Access and publication.** Apply principle 9 to T3's agent tools and permissions. Keep the
  owner's [Decision A](../../UPSTREAM.md#connector-system-and-the-mcp-gateway-decision-a)
  from 2026-12-07. Neither mobile app advertises a switch for the disabled second gateway.
  Scient's connectors remain available. No new activation gate. Adopt T3's Nitro navigation
  and renderer patches with their lockfile hashes. Retain Scient's PR template, review rules
  and automation authority. The shared client parity guidance includes Scient's clients.
  This alignment authorizes no release, signing, deployment, identity change or publication.
- **Catalogs.** No disputed keys or terminology warnings. Regenerated web, mobile and desktop
  catalogs against the composed sources and translated the new Hebrew strings.

### Replaced PDF viewer

Both ports are in Scient's reader with highlight assertions in
`apps/web/src/scient/pdf/pdfFindController.browser.test.ts`.

- `ba550fd8056` — port plain and nonbreaking hyphen matching in both search directions.
- `72a576c31d0` — port chained line-end hyphens. Match the joined word and reject the spurious space.

### Help pages

- `690522a72fc` — updated `docs/user/updating.md` for large databases and service update refusal.
- `a8beef1771c` — updated `docs/user/updating.md` to preserve the base directory during recovery.
- `e2325009846` — updated `docs/user/providers-acp.md` for per-turn prompt usage.
- `53c00a40b57` — updated `docs/user/voice-input.md` for unloading a speech model on mobile.
- `704a041d1c2` — updated `docs/user/thread-sidebar.md` for group actions and mobile limits.

## Verification

- macOS arm64, Node 26.14.0 and pnpm 12.26.0. Frozen install, all three catalog generators,
  `i18n:check` and `i18n:untranslated` passed with zero untranslated entries.
- The staged integration tree passed `alignment:seams:check` against both pinned parents,
  formatting, lint, Knip, all 65 repository typecheck tasks, branding and both whitespace
  checks. A standalone compiler invocation reported errors in NotebookStore, WorkflowStore
  and TanStack Source. The repository's configured Effect typechecks passed. The committed
  merge passed upstream provenance, build and isolated desktop smoke.
- Lint still reports 80 missing error causes and four unbounded retry warnings. No new
  enforcement here. Review these before promoting either rule to an error.
- Focused runs included 2,481 web and client tests, 558 mobile and Nitro tests, 1,388 desktop
  and shared tests, 710 adapter tests, 218 preview and browser checks and 36 workflow,
  migration and source control checks. These are overlapping runs. The PDF suite passed all
  52 cases after reproducing the missing matches. Covered queue and steering recovery, setup,
  handoff size limits, import retry, cleanup, CLI and server settings separately.
- The large Git fixture exceeded macOS path limits. Shorter paths and more files preserve
  over 16 MiB per listing. Windows shim tests compare the selected Windows path ignoring case.
  A pre-existing case-distinct Git branch fixture failed on case-insensitive APFS and passed
  with `GIT_DEFAULT_REF_FORMAT=reftable`. Platform skips remain. Local checks exclude the
  full unsharded suite, native Windows, Linux and mobile, real provider calls, live account
  sign-in, installed upgrades and publication.
- A further 168 tests passed for agent tools, access, archived threads, settings and secret
  persistence. The [first hosted provenance check](https://github.com/ScientFactory/scient-desktop/actions/runs/50717215399/job/156501013894)
  passed on the literal merge before advancing the cursor.
- [Test Server 10](https://github.com/ScientFactory/scient-desktop/actions/runs/50717215513/job/156501100666)
  failed on the first hosted run. The advertised tool list was 177,293 bytes locally and on CI,
  13 fewer than the Scient budget, the same decrease as T3's. Updated the separate Scient
  measurement and both agent context tests passed locally. No prompt or tool was removed.
- [Test Server 1](https://github.com/ScientFactory/scient-desktop/actions/runs/50717872123/job/156503299069)
  found three checkpoint fixture failures and a provider switch race. Reproduced all four
  locally. The old workspace fixture now distinguishes absent start and zero refs from a
  stored baseline. The switch test awaits settlement of the rollback command's effects before
  sending the next turn. All 114 tests across both checkpoint suites and the provider switch
  suite passed, with 11 relevant cases also passing three repeated runs. Production behavior
  and the assertions on delivered history are unchanged.

## Independent review

Claude Opus 5.5 at high effort reviewed the merge, then separate reviews checked the budget,
provenance and server test corrections. No blocking regression or new agent limit was found.

- Removed the web language label wrapper. All seven callers now use the shared speech label
  function with an explicit locale. The 41-file web run passed 200 cases and reproduced a
  macOS Control-click timeout in the unchanged podcast bulk selection test. That fixture is
  being handled separately from the alignment.
- Recorded the child-repository setup exception above. The guarded SSH launcher now succeeds
  when an abandoned recovery marker exists. A separate test checks the recovery instructions
  when neither flock nor Perl can guard removal. SSH and workspace checks passed 57 cases,
  with nine platform skips.
- Consider sharing the browser frame lookup with clipboard operations in a follow-up after
  testing shadow roots, selection and cancellation. The separate mobile empty-language case
  concerns a contract-valid model absent from today's catalog.

## Live review

On macOS, the isolated Electron app at `ddb2018fed8` saved and restored the notification
preference across reopening Settings. Both secret entry paths masked a synthetic value and
the draft displayed its name only. Speech search distinguished Tagalog and Filipino and
found Hebrew by its Hebrew name. Checked light, dark, Hebrew and 400 px layouts. The narrow
speech card grid exceeds its margin and is being evaluated separately.

The screenshots, interaction recording and limits are in the ScientFactory workspace under
`reviews/t3-sync-aa893fc2cc3-20261221/`. The owner accepts this agent review for the alignment.
No real secret was sent and no microphone or live provider test was performed.
