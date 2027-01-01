# T3 alignment through ff787d1fedb, 2027-01-02

[Scient PR #1805](https://github.com/ScientFactory/scient-desktop/pull/1805)
brings in T3's changes to provider sessions, project delegation, file handling,
mobile startup and desktop updates.

## Boundary

- Owned base: `4a2b6af92bfa5583c3ad98a073e1247325496591`.
- Previous official boundary: `9ed15ebc47d9f639541004bb7aa436b7636d6439`.
- Frozen official target: `ff787d1fedbdee3a9a6ffdf13bff893941e2c8b0`, no tag at the target (nearest reachable: `v0.1.18-nightly.20261224.6746`).
- Range: 200 official commits, 683 incoming paths, 293 same-path overlaps with Scient, 71 initially unmerged paths.
- Literal integration merge: `02cb9dc8068851e8617a797fbfe3680b415feb23`, tree `d2e6cf34ce18504a2785c98699ce62a8d4c6f919`; parents are the owned base and the frozen official target.

Branch `codex/align-ff787d1fedb` preserves both parents. The official remote's push URL
is `DISABLED`. No owned-main catch-up was needed at integration.

## Integration

- Desktop adopts atomic Linux URL registration, WebContentsView handling, Wayland
  capture and T3's update checks. Keep Scient's desktop IDs, local install path,
  application startup polling and loading-service backoff. Remote updates check
  freshness before installation and retain the download acceptance result.
- The mobile picker shares one offered set with its cache. It keeps the selected
  unavailable choice visible. Startup defers the work T3 moved past first paint
  while retaining the Scient text renderer and build-specific observation import.
  Nitro stays a separate target. No mobile distribution changed.
- Git and checkpoints use T3's repository detection and unreadable-file handling
  with Scient's missing-executable result. Keep the project copy of an ignored
  file when incoming commits would replace it. Browser setup still names the
  server's state directory. No account identifiers enter client authorization URLs.
- MCP keeps progress heartbeats and Scient discovery together. Project delegation
  follows the target project, while caller-owned recursive Stop keeps its server
  context. A parent can stop and archive while the child keeps a held message.
  A child with live native work still waits for it. Provider suggestions follow
  the destination project. If it has no checkout source or layout command,
  a worktree request fails before creating a child. Shared tasks still work.
- The outbox lets Stop and question answers overtake steering. Missing delivery
  confirmation produces T3's notice. An explicit refusal leaves a message the
  user can send or resume. Worktree setup blocks dependent work. A provider error
  by itself does not freeze Scient's queue. A live PR watch keeps the thread open.
- Projection reads use T3's parallel queries, including inherited messages and
  the inherited conversation check. Retain framed handoffs, frozen history,
  rollback ownership and attachment references from other forks. The first
  tool or plan flushes text without rewinding a captured snapshot. Another run's
  call cannot release that text.
- Provider shutdown drains subscribers alongside physical close. A shared runtime
  can confirm interruption after leaving the registry without joining its own
  retirement. Recovery uses cancellation IDs. The Antigravity worker installs
  cleanup before it becomes interruptible, including immediate vendor fallback
  cancellation. Pi inventory retention and clearing options now belong to T3.
- Grok Build takes T3's approval, question, goal, fork, skill and SDK changes.
  The host supplies Scient tool names, capability-aware instructions, managed
  accounts and the command catalog. OpenCode accounts for each shared MCP target
  through reconnect and release. Claude's active query options receive the
  pre-tool hook. ACP retains compaction counts and Antigravity handles EOF.
- Web keeps draft ownership across windows, visible composer snapshot targeting,
  sidebar favorites, the speech retry pill and the existing updater cards.
  The file shelf resolves literal host paths and keeps revision-checked saves.
  T3 owns the overlapping macro-enabled presentation extensions and streaming
  thread lookup. Logical padding keeps issue and PR controls usable in RTL.
- Regenerated the lockfile with both projects' dependency patches, including
  Cursor SDK, Effect platform, diffs and the Nitro renderer. No incoming changes
  were classified as replaced areas or release workflows. There is no new
  compatibility gate, publication, telemetry opt-in, hosted service activation,
  migration rewrite or change to the Scient identity and profile roots.

## Help and translations

- `45bd5b459f2` describes Grok Build connection reuse in the provider guide.
- `7af51ccf426` covers instance and repository variables in source control.
- `9fbca8421b7` explains restricted-mode approvals in permissions and Grok Build.
- `628b3b6b6f6` covers disabled Grok Build skills in Tools.
- `e03a219cc19` adds Grok Build goals to the composer guide.
- `32634c67eb5` covers review guides in source control and text generation.
- `2ea4a99ff17` adds files and images when steering in the Grok Build guide.
- `f43e8aa5c9b` explains cross-project delegation in the thread sidebar guide.
  The retired subagents page stays retired.
- `16857e17e06` explains preservation of ignored files when pulling in project settings.

The catalog merge reported no disputed keys or terminology warnings. Each of
the eleven web catalogs retained one key removed upstream until regeneration.
Regenerated web, mobile and desktop catalogs and checked Hebrew.

## Verification and limits

The literal merge passed upstream provenance. The frozen install, full typecheck,
brand check, translation check and initial nine seam checks passed. The first
hosted run exposed queue, session, provider, projection, story and UI fixture
differences. The PR records qualification of the corrected head, independent
review and visual evidence. See `scripts/scient-alignment-decisions.json` for the
retention decisions by exact difference.

Local testing uses macOS and synthetic state. Windows and Linux native behavior,
mobile delivery, live provider accounts and release signing remain outside that
local evidence. The owner accepts documented agent visual review for this alignment.
Merging is separate from publishing a release.
