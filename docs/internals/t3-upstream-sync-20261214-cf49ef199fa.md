# T3 alignment through cf49ef199fa on 2026-12-14

## Boundary

- Owned base: `668798a3d7b4694bf68ee11b4f524da3a348611f`.
- Previous official boundary: `226bcfcacca7668105054ccbc19e3124372cb097`.
- Frozen official target: `cf49ef199fad16c35ae0d4db3b05311ba616f1fe`, no tag at the target (nearest reachable: `mobile-ios-build/testflight/3.0.0/5fb6c16bb0a6f46ffc5e0e797fc7d6a928e9c10a`).
- Range: 163 official commits, 626 incoming paths, 294 same-path overlaps with Scient, 102 initially unmerged paths.
- Literal integration merge: `a3a25677d7e43e23f072deff87b4ce03cd0e6757`, tree `535ce261fb7f823a0488f24605ac0d1491fd5ed5`; parents are the owned base and the frozen official target.
- Owned-main catch-up: merge `69e3c3640bbc632adb3e7f24824cca7af301b5e5` of owned main `e7890d79101d14605bb7bf35cf5b6de55635217f`.
- Second catch-up: merge `8b28981fa399689b61afd20dbd965469c61974f8` of owned main `0eadad12108421205f1117613bfa746ea899f7e6`.
- The third catch-up merged owned main `3717cc905d0e7efcd9998e49465f20d155978c0a` in `8131744628190f0a88f7e46a53c35dfbecc8f604`.
- The fourth catch-up merged owned main `72b7bb5e88c0d041a3d3888e793ff26b5209f761` in `73ea0f5f62ddefe7272ede94cc39ca65cf8b177f`.
- The fifth catch-up merged owned main `1f868e00a905ccce3f9f1ac1c8c2e0ecd845b2dc` in `e5bae24d05e96b44c4f19289b7e320ed1b948636`.

[Scient PR #1385](https://github.com/ScientFactory/scient-desktop/pull/1385) uses
`codex/t3-sync-cf49ef199fa-20261214`. Only `origin` receives pushes. The official
`pingdotgg/t3code` upstream push URL is `DISABLED`. The
[first hosted provenance check](https://github.com/ScientFactory/scient-desktop/actions/runs/49276854789/job/151609139995)
passed before the recorded boundary advanced. The main catch-up adds the nine files of
Scient's WhatsApp analytics change without a shared path. The second adds #1387's workflow
API alias and editor support. At that point the alignment diff matched the reviewed diff
byte for byte. The third brings in #1369 and #1346. All 12 web catalogs retain the
alignment translations and the 18 Chrome sharing entries from main. Settings search
includes both Raw audio and Chrome tabs sharing. The fourth brings in #1219. Provider
snapshots advertise checkout inspection and podcast writing independently. All 11 mobile
catalogs keep both new podcast entries alongside the alignment changes. The fifth
brings in #1388, #1389, #1390 and #1392. Antigravity keeps the shared rules directory,
isolated home directories for tests and T3's CLI usage detection. Commit `4378286`
restores main's order for existing web catalog keys. The official boundary stays the same.

## What users get

- Check usage and reset times by account. Scient keeps Spend beside Limits. macOS memory
  warnings can explain the share used by local agents and their tools.
- Attach a recording to a model that accepts audio. The choice starts off and stays on the
  device. Change reasoning effort with Control+Shift+comma or period, including on Mac.
- Successful scheduled checks with no answer settle quietly. A real reply or a request for
  attention still shows up. Viewed Codex threads stay warm through short pauses.
- Pi and ACP can suggest the next prompt. Secret cards can accept optional fields.
  PR watches discard obsolete check results after a push.
- Mobile adds snooze and settle controls in the title and a light welcome screen.
  The experimental Nitro client also gains collapsible groups.

## Composition and review

- **Storage and startup.** T3 migrations 138–143 follow Scient's existing 143 as 144–149.
  Keep the ledger and compatibility fixtures in sync. In 144 retain the section expression
  from 102 alongside T3's delegation fields. An EXPLAIN assertion failed before the correction
  and passed afterward. The remaining indexes cover turn items, recovery wakes, pending
  handoffs, worktrees and issues. Keep projectless threads, Scient's startup and welcome
  routing, provider selection and the disabled-provider fallback.
- **Runs and checkpoints.** Keep T3's subscription lifetime and idle retry policy together
  with Scient's pre-acceptance Stop, archive locks and runtime identity. A local app context
  read can hang. Stop must cancel that read, release browser focus and avoid a native offer.
  A watcher error now fails the attempt through the existing terminal path. A committed Stop
  lets retained work finish reporting before the subscription closes. Keep project-aware
  checkpoint refs, rollback and attachment handling alongside T3's rewind and cache changes.
  Git retains the checkout barrier, with T3's lighter automatic pulls and real Git test layers.
- **Provider and tool behavior.** Keep T3's shared Pi and ACP suggestions and audio support.
  Claude workflow stops remain scoped to the activation. Its watchdog keeps both the system
  PATH and Scient's descendant handling. Antigravity recognizes the unified sign-in marker
  and keeps Scient's existing usage probe and post-read account checks. Preserve configured
  and managed instances and the user's grant choices. The measured MCP list grows 98 bytes
  to 164,880 from 164,782 on main after #1219, matching T3's optional secret field.
  Neither system prompt grows relative to that base.
- **Agent access, principle 9.** Review found no new reduction in access. The existing
  multi-repository PR lookup asks for the URL when an omitted target is ambiguous. T3 picks
  the last PR. Explicit URLs still work. Keep that difference visible for the owner and
  leave it unchanged here. The review-guide checkout filter is upstream behavior.
- **Web and desktop.** Keep sidebar sections, project controls, drafts, worktree actions,
  attachment and document viewers, direction handling, selection tools and the minimap.
  Use T3's block offsets in place of the duplicate read-aloud helper. Quiet run state travels
  through the projection and client without hiding prior unread replies. Restore project
  import cancellation and memoized shortcut rows. Resume reaches each app window without
  revealing it. Preserve Scient's frame policy and updater.
- **Voice and mobile.** Keep Scient dictation and consent. Editors without setup cannot
  infer a destination from the main machine. Put Raw audio in the shared Input section so
  the active transcription page exposes it once. A recording is saved as a file. It skips
  cleanup, shows Saving and offers no transcription retry. A post to people does not opt
  into model recording. Use the shared WAV encoder. Keep Scient's connection registry and
  sign-in flow. Both mobile welcome implementations use Scient's symbol. The iOS launch
  artwork uses the same first frame. Carry over T3's translated memory and settings messages.
- **Dependencies and boundaries.** Regenerate the lock from upstream with Scient's
  workspace packages, keep build approvals and the Scient contributor list, and verify
  frozen installation. The 22 transitive versions absent from both parents are listed below.
  No new temporary feature gate. Keep the startup graph within 24 chunks on future updates.
  The upstream mock lint allowlist has no effect while Scient's rule is off. Revisit it
  if the rule is enabled. No change to release, signing, cloud deployment or analytics
  consent from the alignment. Publication is separate.

`@codemirror/lang-java@6.0.3`, `@codemirror/view@6.44.3`, `@lezer/go@1.0.3`, `@lezer/html@1.3.14`, `@lezer/java@1.2.4`, `@lezer/javascript@1.5.8`, `@lezer/python@1.1.22`, `@lezer/xml@1.0.7`, `@preact/signals-core@1.15.0`, `fast-json-patch@3.1.3`, `lib0@0.2.121`, `react-error-boundary@6.1.7`, `vega-crossfilter@5.1.4`, `vega-dataflow@6.1.4`, `vega-functions@6.2.2`, `vega-label@2.1.4`, `vega-regression@2.1.4`, `vega-scenegraph@5.3.1`, `vega-statistics@2.0.1`, `vega-time@3.3.1`, `vega-transforms@5.2.3`, `vega-util@2.1.4`.

## Verification

- The first hosted run exposed eight failing jobs. Reproductions covered the Stop race,
  quota ordering, the native task owner and turn item, completed check reads, same-thread
  PR dispatch ordering, default Codex home, Antigravity profile configuration, context
  budget, quiet thread lookup and settled sidebar rows. The corrected 15-suite run passed
  478 tests. The 63 projection tests and 10 migration checks passed separately.
- Earlier focused runs passed 536 tests with one skip across 19 suites and 29 additional
  integration checks. The first changed-file pass caught lint, catalog and test failures.
  Standalone lint, all 65 typecheck tasks, catalog validation, branding and seam checks
  passed after correction. The desktop build passed six tasks with 22 startup chunks.
  After the catch-up, 55 WhatsApp and analytics checks passed. A Vite dependency reload
  interrupted browser imports. The unchanged rerun passed 68 checks across ten suites,
  including voice, onboarding, shortcuts, CodeMirror and Vega. After the second catch-up,
  all 95 checks across eight workflow suites passed, including the editor, runtime and store.
  After the third catch-up, 71 tests passed in 13 suites covering the browser relay, Chrome
  profiles, preview tools, settings search, provider guidance and the measured context budget.
  After the fourth, 302 of 303 focused tests passed. On macOS the podcast bulk selection
  test timed out at the Trash button on both unchanged main and the merge. In a temporary
  test copy, changing only Control to ControlOrMeta passed all 11 collection tests. The
  alignment leaves the original test intact. See the PR for final CI.
- After the fifth merge, 289 tests passed and two skipped across 18 suites covering
  Antigravity, Droid, terminal handling, desktop updates and settings. Reordering the
  12 web catalogs preserved all 20,214 keys and values per locale. Catalog validation
  passed for web, mobile and desktop.
- Independent high-effort Opus reviews covered both sides of the merge and the initial
  corrections. The workspace owner accepts documented agent visual review for routine
  alignment changes. [Screenshots and recordings](https://github.com/ScientFactory/scient-desktop/blob/eeb9dbb34b9e6b06f83d3f8c19cc89fdc7d9f53d/README.md)
  compare isolated macOS Electron builds at `668798a3d7b` and `69e3c3640bb`. Checked the
  opt-in across navigation, shortcut search, Limits and the persisted Spend period.
  At `73ea0f5f62d`, rechecked the composer and Voice & Transcription in light and dark.
  Raw audio appeared once alongside the new narration and recording settings, persisted
  after leaving the page, and switched off again. Stopped the isolated app.
- The mobile preview uses the actual artwork and timing code. No device was available to
  test the native handoff. No native Windows or Linux launch, SwiftLint, live provider
  turn, microphone transmission, reset redemption or signed installer test was performed
  locally.
