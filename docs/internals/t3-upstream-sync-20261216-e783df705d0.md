# T3 alignment through e783df705d0 on 2026-12-16

## Boundary

- Owned base: `b5a1a65a8736ff04cce1bf258bf6643d58445166`.
- Previous official boundary: `ba20e03593aacdeedf79df00619551dfe682c8bf`.
- Frozen official target: `e783df705d01577366c19e6bb2743c1386b07261`, no tag at the target (nearest reachable: `android-beta-863`).
- Range: 293 official commits, 49354 incoming paths, 410 same-path overlaps with Scient, 164 initially unmerged paths.
- Literal integration merge: `eadfb3f3016564e82c63e18e0bf650bb50112775`, tree `358ec23a6fe9fed3cb3f404b15826ca621ff5929`; parents are the owned base and the frozen official target.
- Owned-main catch-up: merge `f4f4161534938f7e96a1bd886e4b240dbe0db5fb` of owned main `a1ce82242a397d44c1b760ea7a9139b41f22f06c`.

[Scient PR #1437](https://github.com/ScientFactory/scient-desktop/pull/1437) uses
`codex/t3-sync-e783df705d0-20261216`. Only origin receives pushes. The official
upstream push URL is `DISABLED`. The catch-up includes the file recovery change
from #1438. Most incoming paths belong to read-only reference snapshots.

## What users get

- Side chats keep their parent context when switching providers or becoming a
  separate conversation. A clear command still cuts off earlier context.
- Drafts and preferences saved in another window survive a failed storage read.
  Escape dismisses Find or an open menu before it cancels dictation. A failed
  attachment prevents automatic submission of the transcript.
- PDF Fit survives pinching farther beyond the manual zoom limits. Rendered
  Markdown previews support Space paging and full-document copy. Terminal
  links handle more diagnostics and text previews recognize more file types.
- Agents can merge linked PR stacks in one operation. Pages opened from a
  terminal can appear in the thread browser. Recurring tasks keep their cadence.
- Offline database maintenance uses bulk pruning. Scient keeps the events it
  needs to reconcile imported messages and reclaim deleted forks safely.

## Composition

- **Storage.** T3 migrations 148 and 149 become 157 and 158 after Scient's packed
  history migrations. Both bodies match upstream byte for byte. The offline
  delete now shares the online import retention predicate. Exclusive compaction
  checks the same live fork and saved handoff owners before deleting the fork's
  frozen rows, history, spans and inherited activity. Online cleanup retains
  its per-batch ownership checks.
- **History.** T3's run ancestry and Scient's reference-backed fork history meet
  at the original fork cut. Preserve hidden parent context on ordinary and
  queued handoffs, promotion and native clone fallback. Respect resets and feed
  runless import messages to the bounded digest once. The upstream provider
  switch story stays unchanged.
- **Windows and voice.** Only the storage snapshot actually read during hydration
  can identify dropped drafts. Retry pending preference writes and keep remote
  changes separate from local edits. Chat owns Escape priority. Standalone
  citation recording keeps its own Escape handling. Check the originating
  draft's attachment cancellation generation again before sending.
- **Files and tests.** Keep the Scient document reader and apply T3's pinch
  direction check there. Test the upstream rendered viewer on a project MDX
  file with the citation callback present. Guest upload tests use the shared
  extracted-text path. Keep server test projects disjoint when composing the
  new test runner configuration. The main-branch reader and upload issues are
  tracked separately in [#1439](https://github.com/ScientFactory/scient-desktop/pull/1439).
- **Product boundaries.** T3 owns the subagent delegation reset. Scient keeps
  its derived-field resets, provider ownership, consent, installer, client and
  workspace policies. Keep the upstream default-off widget flag. The desktop
  fallback makes no phone release promise. Relay preview jobs remain disabled
  and Nitro publication remains restricted to the upstream repository. No
  new agent-access restriction, deployment, release or mobile activation.

## Verification

The first hosted server failure reproduced on the provider-switch story.
The new offline tests also failed before the retention and purge corrections.
Local checks include 233 history and provider tests, 65 storage and migration
tests, 109 draft and preference tests, 131 voice and attachment tests, four
Escape cases, and 41 PDF and file preview tests. These are focused runs with
synthetic data, providers and recording. The two macOS Find test failures
also reproduce on main and are addressed in #1439. Formatting, lint,
typecheck, configured Knip, branding, translations, seam checks and merge
provenance were checked locally. See the PR for exact-head CI, independent
review and desktop evidence. No live provider calls, physical microphone,
production database, native mobile or Windows interaction was used in these
local checks.
