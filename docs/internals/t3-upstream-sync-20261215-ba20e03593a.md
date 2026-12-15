# T3 alignment through ba20e03593a on 2026-12-15

## Boundary

- Owned base: `445ff18532c9b291f7b17f7f878a96978e192fba`.
- Previous official boundary: `ebd704cacd718e79e4d211eab29fa52c63daa8ce`.
- Frozen official target: `ba20e03593aacdeedf79df00619551dfe682c8bf`, no tag at the target (nearest reachable: `android-beta-863`).
- Range: 111 official commits, 400 incoming paths, 242 same-path overlaps with Scient, 81 initially unmerged paths.
- Literal integration merge: `fd39fc29d826a8c3eac9ecea11b7e5867e8fd017`, tree `4fb36eabde79d8d36f3a544a92012fb529545ee8`; parents are the owned base and the frozen official target.

[Scient PR #1422](https://github.com/ScientFactory/scient-desktop/pull/1422) uses
`codex/t3-sync-ba20e03593a-20261215`. No owned-main catch-up was needed at qualification.
Only `origin` receives pushes. The official `pingdotgg/t3code` push URL is `DISABLED`.

## What users get

- Each environment can opt into automatic provider CLI updates. A release must stay
  latest for a day after discovery. Work and approvals defer installation. A failed
  installation gets one retry a day later. Servers sharing a CLI coordinate maintenance.
- Codex can remember a tool decision across threads in a project. Manage saved
  decisions under Providers → Scient tools. Claude exposes background compaction.
- Desktop and managed service updates can download before a restart. A busy
  machine can postpone the restart without losing the chosen version.
- A keyboard shortcut can toggle a thread's read state. Drafts survive attachment
  upload, linked threads stream text changes, and earlier turns tolerate slow links.
- Holding the camera shutter records video with sound on mobile. Recording
  failures and interrupted typing in the browser preview get clearer feedback.

## How the changes fit Scient

- **Desktop and services.** Keep one automatic download loop with per-version backoff.
  Reuse the downloaded installer, reserve the chosen version during Update all and
  refresh when the remote cache trails the fleet. Keep Scient's mirror, Beta track,
  startup recovery, failed-handoff guard, all-window save and idle/quit checks.
  Manual Restart goes straight to handoff. Clear stale errors while retaining the
  preparing state through backend shutdown. No second countdown or track switcher.
  Service staging and locking use Scient's preflight, versioned Node entry and pruning.
  The published server remains the Scient package. No T3 binary archive is required.
- **Providers and access.** T3's provider-work query is separate from Scient's
  keep-awake policy. Waiting or queued work counts for maintenance, an open PR
  alone does not. Retain the managed runtime's idle hold alongside cross-server
  coordination. Pair Claude's compaction and unavailable-server handling with
  Scient's session ownership changes. Keep Antigravity version checks, profile
  configuration and skill sync. Codex grants bind the actual project, instance,
  server and tool, including injected Scient and Scient Direct sessions.
  Unverified projects cannot acquire permanent decisions. Human decisions on
  requests and links still apply. The generic Tools panel can be hidden, so
  revocation also works from Providers with the gateway off. A browser test
  resets one project and retains the other project's grant. No new restriction
  on agent access under principle 9.
- **History and orchestration.** Skip a workspace scan during checkpointing while
  retaining execution-thread and provider-initiated paths, including Droid.
  Preserve scheduled answer context limits, project storage and deduplication.
  Use reference-backed history from #1415. The transfer test reopens immutable
  history and checks the question and answer in addition to provider delivery.
  Preserve citation expansion during attachment preparation and interruption,
  awareness acknowledgements and stale-event handling. Usage cleanup removes
  abandoned write directories without dropping older owned caches. Keep a
  single workflow failure page. CLI fixed-choice answers resolve by option name.
- **Clients and files.** Keep queued edits separate from the live draft during
  upload. Preserve autosave across stale reads and renames. Use the completion
  timestamp for unread state. Keep full thread access for import, cloud and
  badges while upstream selectors narrow other subscriptions. The retired tree
  reconciler has no remaining caller. Compose workspace and Windows paths with
  Markdown link handling, RTL and PAX archive previews, nullable project links
  and forced colors. The scanner test canonicalizes only the temporary parent
  on macOS so the two whitespace-distinct child names are still tested.
- **Directory reads.** The packaging graph now imports the shared directory-entry
  helper. Changes to it trigger the full Windows installer checks. The real ASAR
  fixture supplies typed children from the packed header and the Linux browser
  fixture supplies platform and version directories. All three failures from
  the first CI run reproduced before these changes and passed afterward.
- **Codex fixtures.** Providing test settings to the entire harness enabled
  unsolicited prompt sampling. Two synthetic peers treated `thread/sample`
  as an error, terminating the session and invalidating the original grant.
  Both tests passed on the owned base. Scope the new settings dependency to
  adapter construction. Keep the exact protocol, credential continuity,
  refused delivery and replacement-of-authority assertions.
- **Mobile, tooling and copy.** Keep Scient's permission copy, Nitro shelf and
  Expo modules patch alongside the new expo-camera patch. Carry recording and
  approval contracts, Sources evaluation coverage and translations across the
  catalogs. Keep staged artifact directories, literal Git paths and Scient's
  Node detection in the changed-file runner. No change to existing migrations,
  account ownership, analytics consent, hosted activation or publication gates.
  No new temporary gate or upstream deprecation override.

## Final review

The independent review of `18d733213b5` found no blocker. One reporting issue
reproduced after Claude fell back to the built-in server on a registration timeout.
The adapter offered to turn off a Scient connector and a plugin as if Claude
owned them. It now reports only the user's configured servers in that session.
The retry sequence, tool access and credential ownership are unchanged. The
regression test failed before the fix and passed afterward. All 356 tests in
seven Claude suites passed on recheck with synthetic providers.

## Qualification

- Checked the two-parent merge with `pnpm upstream:provenance:check` against
  `445ff18532c` and `ba20e03593a`. Ran `pnpm alignment:seams:check` on the same
  range, including test placement, plus `git diff --check`.
- Local gates include `pnpm typecheck` (65 tasks), `vp fmt --check`, changed-file
  lint (warnings remain), `pnpm knip:check`, `pnpm brand:check` and `pnpm i18n:check`.
- Before final review, isolated Vitest runs passed 3,299 tests in 144 files with seven skips across
  five disjoint selections. They cover the provider and server suites, native
  Codex fixtures, scheduled provider switch, history, browser, desktop, mobile,
  shared modules and packaging regressions. All 11 Node tests for the Windows
  packaging gate passed separately. Hosted CI supplies the broader platform checks.
- The extra, unrestricted `pnpm knip` scan exited nonzero on both the candidate
  and an archive of the owned base. The lists of findings matched after removing
  line and column positions. The configured `pnpm knip:check` gate passed.
- In an isolated macOS desktop profile, compare Providers in both themes against
  the owned base. Confirm automatic updates start off, switch them on and off,
  and find the unassigned read/unread command. The PR carries captures and a clip.
- `pnpm lint:mobile` ran Kotlin checks. SwiftLint was unavailable. No connected
  mobile device was available for camera, audio or native UI testing. No live
  provider credentials, actual CLI upgrade, signed installation, native Windows
  or Linux handoff, or production service restart was exercised locally.

This alignment authorizes no release, deployment, channel switch or mobile publication.
