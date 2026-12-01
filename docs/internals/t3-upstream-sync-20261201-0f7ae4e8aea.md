# T3 alignment through 0f7ae4e8aea

Scient PR #1206 integrates 50 official commits after `e18269f9377`.

## Git boundary

- Owned base `143994cc7068fd86ef0206f256829b6371d87d00`.
- Previous official boundary `e18269f9377a07437fe77a95676a6ac6c437eae2`.
- Frozen target `0f7ae4e8aea9be49497376b6b3494519b5eb8b74`.
  No tag points to the target. The nearest is `v0.1.14-nightly.20261130.5492`.
- The range spans 175 incoming paths and 88 overlaps. Git stopped on 26 paths, including
  11 web translation catalogs.
- Literal merge `1ad755dd903f9ccccb43318764f202544c85106a`, tree
  `1aa89e7ce93df75c8f6e39e32ab6bb958b2bd47d`. Its parents are the owned base and frozen
  official target, in that order.
- Branch `codex/t3-sync-0f7ae4e8aea-20261201`. The upstream push URL is `DISABLED`.

The official tip observed at the start was `f03e5116b2da8cbbeb4d47a19eeca549b28e0d65`.
The first commit after the frozen target provisions Cloudflare Email Sending for account-deletion
notices. That service and its sender and privacy wording need an owner decision. The later Grok
Build SDK transition also needs a decision because it retires Scient's managed and system/custom
Grok CLI paths. The 45 remaining commits stay together in subsequent official history.

The owned-main catch-up `4cee452c912ef7518105ec77e783ed7b7d8f06e7` added
`d051f468f70d7ac71a22e884e8dea5812004bb00` as its second parent after Scient PR #1207
merged. It preserves the original literal upstream merge.

## Behavior and composition

- Desktop reconnects pipeline thread-list sync. The server still projects providers for the
  current session. The additional direct-bearer helper preserves Scient's prohibition on sending
  analytics owner and device identifiers. The existing server-management RPC group owns config
  reads, and mobile may opt out of keybinding data.
- Prompt stash focus, command-palette corners and shortcut hints follow T3. The macOS pointer
  dispatch keeps Scient's explicit alternate intent and uses the same modifier as the keyboard.
  Prompt links use T3's sanitization and Scient's hosted origin.
- File reads and writes accept up to 4,096 characters with Scient's whitespace-preserving path
  type and edit-revision fields. Mobile queued edits retain only the attachments represented in
  the composer, and the room-post switch retains its existing send boundary. Literal file
  mentions preserve POSIX whitespace and numeric suffixes.
- Antigravity's prompt-steer recovery carries T3's original-turn baseline alongside Scient's
  delivered connector names. The latter still distinguish user tool servers from Scient
  connectors in errors.
- Thread handoff consumes the bounded live event stream, and delegated result acceptance reads
  the durable wake, owning run and unsettled tasks. Scient's existing write guard remains.
- Connect reachability skips unavailable or redundant Tailscale and edge probes. The range
  changes the local server and makes no relay or workflow change.
- The CLI's pinned Node/package invocation already uses shell quoting. The incoming test now
  exercises a path with spaces without giving up the profile-specific restart assertion.
- Scient's Android monochrome mark is inside the adaptive safe zone. The T3 generator gains
  its matching export while the Scient binary keeps its branding. Web catalogs merge key by
  key. The ICU patch hash was regenerated from the previous lockfile with pinned pnpm.
- No desktop, mobile or relay release workflow, migration ledger or storage root changes in this
  batch. Release and new service activation remain owner decisions.
- The catch-up keeps URL-based PR reads and checkout-aware head refresh for the checkout's
  own repositories. External URLs receive a strict forge read. The 4,096-character read,
  write, rename and guarded delete paths use the same bound. Project transfer preflight
  still agrees with older destination servers. Library backup and addition report a late
  refusal without re-announcing the completed operation.
- The composed metadata path sends literal names as the user wrote them, including Windows
  case and POSIX colon suffixes. Terminal link references still interpret line positions.

## Verification

The initial composition at `3ac2e54c976c3d30222082b7111ff218fe26b4b6` passed all three
hosted gates. [Initial hosted CI](https://github.com/ScientFactory/scient-desktop/actions/runs/46561256432)

On macOS arm64 with Node 26.13.1 and pnpm 12.14.0, the initial local run passed format,
lint, Knip, typecheck, build, desktop smoke, branding and diff checks. Server passed 21,749
tests. One browser test recorded the wrong chat scroll offset in the combined run. The
same commit passed the focused 29-test rerun and the full web rerun with 19,877 passes
and eight expected failures. Desktop and mobile completed with 2,147 and 4,027 passes.

[Native macOS review assets](https://github.com/ScientFactory/scient-desktop/tree/67249d9d94d11790a42b28ccff0f94e5e0c23ef9)
show the command palette and deep-path editor before and after the merge in light and
dark themes. The candidate used the keyboard to navigate the palette, opened the literal
`report:42` file, and saved at a 538-character relative path. I checked the resulting bytes
in the synthetic project. This pass used isolated state and no linked provider accounts.

On the catch-up tree, 317 focused server, 87 focused web and 32 focused contract tests
passed. Both review regressions were reproduced before the subsequent repair. The repair
passed 137 focused server tests and 23 focused web tests. Its Windows check verifies the
RPC path's letter case. Native Windows filesystem behavior was outside the macOS pass.

The [combined macOS review](https://github.com/ScientFactory/scient-desktop/tree/95b0dc11c8219b30c8c8c761a1e67d9d9b25a4c0)
verified moving and saving an open file at 547 characters, opening literal `report:42`, and
changing a new LaTeX document to the thesis template. The app removed the original
519-character file and rendered the new document. I verified the child files on disk.

On the qualified code head `7587269fa0b089f50c90b7306224ff69f79e5530`, [hosted CI](https://github.com/ScientFactory/scient-desktop/actions/runs/46575117498)
passed all three required checks and produced its qualification receipt. The
[thread-transfer report](https://github.com/ScientFactory/scient-desktop/pull/1206#issuecomment-7298566263)
reported all 74 measurements within their ceilings on that head. Provenance and all nine
seam checks passed against owned main `d051f468f70` and frozen upstream `0f7ae4e8aea`.
Desktop, mobile and web translation catalogs match their source.

On the same code head, the local aggregate passed format, lint, Knip, typecheck, build,
desktop smoke, branding and diff checks. The test gate recorded four failures. The first
web lane passed 19,880 tests and failed the LaTeX layout assertion. A full web rerun passed
19,878 and failed that same assertion, the command-palette focus case and the PDF form-copy
case. Each run had eight expected failures. All 39 tests in these three files passed in
focused reruns. An earlier Scient checkout recorded the same LaTeX displacement.
The server lane passed 21,747 tests and failed three WSL fixture cases. The gate reran
their file alone and all 67 executed tests passed, with one host-specific test skipped.
The logs show the unmapped drive paths. They leave the reason for the mapping fallback
open. Desktop and mobile passed 2,147 and 4,027 tests.

The Files tree's 512-character directory-listing limit was also reproduced on the owned
base. Scient PR #1208 carries that separately reviewed fix, with native macOS proof.
