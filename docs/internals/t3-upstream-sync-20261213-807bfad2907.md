# T3 alignment through 807bfad2907 on December 13, 2026

Scient PR #1360 uses `codex/t3-sync-807bfad2907-20261213`. The official remote
is fetch-only with push URL `DISABLED`.

## Boundary

- Owned base: `6bb3c0d2abf7567d0f23cca4d1fdc94ed28a88b0`.
- Previous official boundary: `335a33ed7086f15259c96f9160feefe06ae2af14`.
- Frozen official target: `807bfad2907755452ed62589abd4fc84b98593b0`, no tag at the target (nearest reachable: `mobile-ios-build/testflight/3.0.0/5fb6c16bb0a6f46ffc5e0e797fc7d6a928e9c10a`).
- Range: 98 official commits, 280 incoming paths, 161 same-path overlaps with Scient, 61 initially unmerged paths.
- Literal integration merge: `21c52f8804ffc807dc4e58ce6ceb0df735c8ea2e`, tree `bb2041a5ee7914e505dfd20a55af9fa397465b04`; parents are the owned base and the frozen official target.

## What changed in Scient

- **Stop and steering.** T3 unblocks messages after a failed or force-stopped
  run, clears pending approvals when Stop ends a provider turn and keeps a late
  steer failure from restarting a stopped thread. Every late steer follow-up
  now names its source run. Scient keeps its Stop rule: a steer sent before
  Stop, declined or arriving after the turn ended, waits held in its place
  ahead of later queued messages. A declined steer after Stop was dropped on
  Scient main and is now held too. Nothing starts a run on a stopped thread.
- **Database repair.** T3's repair runs only on the restart that accepted it,
  checks the file identity, rechecks free space under the lock and replaces the
  request file. Scient's restart flag, request file and "did not finish"
  failure are retired with it. Scient keeps its maintenance lock, so a server
  started during a repair waits instead of failing. It also keeps the durable
  search-rebuild marker for a kill after VACUUM and the protected original
  database.
- **Delegation and tools.** T3 removes the refusal of worktree isolation on a
  linked machine (principle 9: Scient follows). `scient_thread_launch` adopts
  T3's workspace strategy with an optional base branch and tracked folders.
  `orchestrator_capabilities` gains `refresh`. The GitLab issue summaries RPC
  joins Scient's repository group.
- **Threads and history.** Long threads skip old tool output when opening.
  Forks page their own history without reading parents; Scient forks keep their
  frozen history check. A released session's threads are swept once. Queued
  follow-ups keep their order. Worktree setup starts without waiting for Git
  status, including Scient's restructured send.
- **Worktree paths.** T3 trims worktree and checkout paths in several codecs.
  Scient keeps the literal path, edge whitespace included, in worktree cleanup,
  task folders, checkpoints, terminals, the launch, create, metadata and
  pull-request commands, `scient_thread_launch` and its tracked folders,
  `scient_worktree_status`, the handoff result and the task-folder lookup. A shared containment check keeps a trimmed sibling
  from matching, so cleanup never removes a folder nested in another worktree.
  Answered questions stay committed when a provider later cancels the request.
- **Clients.** About 25 right-to-left fixes set text direction on names and
  tooltips; Scient's own start/end layout stays. Scient's bidi module adopts
  T3's rule that inline math does not decide a block's direction. Scient's
  answer follow had T3's panel-resize bug and now treats scroll movement just
  after a viewport resize as layout, not the reader. T3's two end-pinning
  fixes target Legend's pinning, which Scient does not use; one T3 test is
  rewritten in a marked region to test Scient's follow. Picked folders whose
  names end in whitespace are rejected. The startup draft includes local
  projects.
- **Labs.** T3's first-visit warning stays in the code but does not show in
  Scient, by the owner's decision of 2026-12-13 (`UPSTREAM.md`, "Labs without
  T3's warning").
- **Agent copy.** T3 reworded the visual-preview instruction. Scient's copy rule
  now matches the new sentence, so agents keep the chart-block guidance. The
  Scient context budget moves by T3's own one-byte cut and twelve bytes of tool
  schema.
- **Translations.** Catalogs merged key by key from the three sides with no key
  conflict. The eight new Hebrew strings are translated.

## Boundaries and checks

No new tool or agent restriction was introduced; the range loosens one, the
remote worktree refusal, and Scient loosens it too. The MCP tool facts snapshot
is unchanged. No relay, hosted deployment, release workflow, consent, signing
or publication setting changed. This PR does not deploy a service or publish a
build.

Both merge parents, upstream provenance, the nine seam checks, branding, the
catalog check and the root typecheck passed locally on the merge. Focused runs
passed for every conflicted area: database maintenance and storage, steering
and Stop, the three rewritten orchestration suites, delegation, Git status,
tool facts, the context budget and the timeline browser suites. A body-aware
sweep found Scient changes in eleven T3-deleted tests. Four carried Scient
behaviour and were ported onto T3's new harness; the rest changed only setup
or a settings flag.

GPT-6.3 Astra reviewed the merge at high effort over six rounds, each fixed in
its own commit. Round one found three trimmed-path bugs from T3 and two coverage
gaps; round two a nested worktree force-delete and a trimmed existing-worktree
launch; rounds three to five the same trim in `scient_thread_launch`, its
tracked folders, worktree status and the task-folder lookup. Round six was
clear. Older trims of the same kind that predate this merge (import and
scheduled checkout paths, workspace moves, checkpoint repository identity,
provider cwd, projection comparison keys, display labels) are follow-ups. Hosted CI's first run
found a lint rule, a question-recovery regression, a React Compiler coverage
entry, a worktree send expectation and an inline-math case; all are fixed.
