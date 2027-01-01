# T3 alignment through e5bd73d9ffe on 2026-12-21

## Boundary

- Owned base: `37e752ead3c052a985578e543abac3a207566376`.
- Previous official boundary: `aa893fc2cc3603255e26c1dc2948b5fcc978c47b`.
- Frozen official target: `e5bd73d9ffe68ee834280090a7934c1bffb92609`, no tag at the target (nearest reachable: `v0.1.18-nightly.20261221.6574`).
- Range: 284 official commits, 750 incoming paths, 296 same-path overlaps with Scient, 84 initially unmerged paths.
- Literal integration merge: `49b2607522329782ac47907b620f6fde0a49686e`, tree `7391e12755d9e3a8c508ce32d0cd897cda167045`; parents are the owned base and the frozen official target.

[Scient PR #1574](https://github.com/ScientFactory/scient-desktop/pull/1574) uses
`codex/t3-sync-e5bd73d9ffe-20261221`. Only origin receives pushes. The upstream push URL is
`DISABLED`. Owned main did not move during integration. Four replaced PDF viewer files stayed
deleted automatically, leaving 80 paths for manual resolution.

## What changed

- Remote dictation and voice messages accept original M4A recordings. An environment that
  decodes them locally needs FFmpeg; cloud engines receive M4A directly.
- Desktop shows Scient Connect join requests from a machine added with
  `scient connect --for`. The relay limits repeat requests per address.
- Both mobile apps gain T3's Settings → Tools screens for MCP servers and their sign-ins.
- T3 moved embedded HTML, CSS and JavaScript into separate source files (#61881) and made the Pi
  MCP extension a typed source embedded in the server bundle (#61862).
- Most of the range is performance work across server, web, shared Markdown, mobile and
  terminal rendering, plus 236 fixes.

## Composition and fork footprint

- **Extracted sources.** Scient branding moved into T3's new files: the image decoder,
  frontend-unavailable and startup pages, cloud CLI and Codex authentication pages, the device
  launcher, the dictation worker, speech sign-in, and the diff, font preview and file tree
  stylesheets. The macOS permission helper stays Scient's page; T3's extracted copy is recorded
  in `scripts/scient-replaced-upstream-paths.json` as `mac-permission-helper-page`.
- **Pi extension.** Scient's settings-server helpers, conversation meter and connector tools are
  composed into T3's typed `mcpExtension.ts`. `makePiMcpExtensionSource` substitutes the
  Scient pieces into the delivered source. The meter call casts Pi's full API to the two
  events it uses. New seam anchors cover this file and both mobile settings searches.
- **Server and runtime.** T3's hosted-origin rule for MCP thread links (#62000) keeps Scient's
  hosted origin. Checkpoint diff recovery (#61705) re-verifies the recovered ref. File rewinds
  (#61828) use T3's narrower query with Scient's retiring-session retention. Session locking
  (#61602), queued-edit intake (#61678) and Antigravity's resumable download compose with
  Scient's lock, receipt replay and pinned release. Clearing a removed custom model also clears
  the recording correction model that named it.
- **Speech.** Cloud speech keeps Scient's vocabulary and keys beside T3's M4A upload. M4A
  decoding runs inside Scient's held transcription queue. T3's custom-word module is replaced by
  Scient's dictation spelling, with T3's cases added to its tests.
- **Clients.** "T3 Connect" copy became "Scient Connect", and the mobile Tools screens say
  Scient. The Files panel keeps Scient's directory loading; T3's three tests moved onto its
  harness. Revealing a drawer terminal from a status indicator now waits for a pending file
  save, as other panel switches do, and a failed save keeps the editor open.
- **Access.** Principle 9 applied; no agent capability was removed. Decision A holds: the MCP
  gateway stays forced off, and the Tools row, command palette entry and search stay hidden on
  web and both mobile apps. The Tools pages still open directly and supported servers keep
  working. T3's delegated-task notices now lead with the title and the id's last four
  characters (#39034); Scient's delivery tests follow that wording.
- **Relay.** Migration `20261221035746_host_request_limits` adds a table and a nullable column;
  no new environment variables. Account deletion now removes the new per-user address digests.
- **Catalogs.** No disputed keys or terminology warnings. Regenerated web, mobile and desktop
  catalogs. New keys follow T3's translations with Scient names; 20 new Hebrew web strings were
  translated. The French join-request description now names Scient Connect.

### Replaced PDF viewer

- `23835b7b6b9` (#61963), Turkish dotted I highlights: not applicable. Scient's reader uses
  PDF.js find through `ScientPdfFindController`, which removes the combining dot from both the
  text and the query and maps matches back.
- `337ffc02b92` (#62150), inlined data-URL assets: not applicable. Scient's reader loads cmaps,
  fonts and wasm from the served `pdfjs-assets/` directory, not inlined data URLs.

### Help pages

- `9655c02e2f2`: updated `docs/user/composer.md` for 2 GiB attachments over a local network or Tailscale.
- `8295a8a2392`: added "Add a machine without signing in on it" to `docs/user/remote-access.md`.
- `0678aa58d3b`: updated `docs/user/tools.md` for mobile Settings → Tools.
- `e4bdb320350`: updated `docs/user/voice-input.md` for M4A and FFmpeg.
- `db6180544eb`: updated `docs/user/source-control.md` for private GitLab merge request images.
- `bea931f0653`: updated `docs/user/project-settings.md` for **Delete now** under Maintenance.
- T3's FAQ page is not part of Scient Help and stays deleted.

## Verification

- macOS arm64, Node 26.14.0 and pnpm 12.26.0. Frozen install, catalog generation for all three
  apps, `i18n:check` and `i18n:untranslated` (zero untranslated) passed.
- Formatting, lint, branding, `alignment:seams:check` and upstream provenance passed locally.
  Typecheck and the full suites ran on hosted CI, following the owner's rule to keep heavy
  work off the Mac.
- The [first hosted run](https://github.com/ScientFactory/scient-desktop/actions/runs/50861914144)
  found:
  - the seam check reading the old boundary until the cursor advanced;
  - a lockfile not in pnpm's own layout, which failed Release Smoke's staging check;
  - the Pi meter type;
  - Overleaf crash tests whose bundled child lacked the new raw assets;
  - relay account deletion missing the new table;
  - Scient test fixtures written for T3's previous queries, mocks and notice text.

  Each was fixed. The relay, Overleaf crash, delegated delivery, MCP authentication, outside
  Library, Pi bridge, browser, rollback and enrollment test files passed locally after the fixes.

- The rest of that run found more Scient expectations that T3 changed on purpose. T3 now
  starts Claude's capabilities probe alongside `claude --version`, and uses a recorded
  workspace baseline once its ref exists. It drops a removed provider instance's model order,
  makes LAN attachments direct up to 2 GiB and keeps a pull request's ended watch after the
  link is removed. The tests now expect each of these.
- Two compositions were fixed in shared code. Scient's relative-path check in inline code
  accepts letters and accents in any script, as T3 now does. Scient's stricter address-bar
  domain check ends the host at a backslash, opens `.localhost` names and opens any dotted host
  after credentials. A single word followed by a backslash path is still searched, as
  `intranet/report.pdf` already was.
- On macOS, the provider-switch case `prior-images-reasoning-change-replacement-small-native`
  fails locally but passed on hosted Linux at the merge commit and at `0b62faf0448`. Backing out this branch's shared
  edits did not change the local result.

- Known gaps: native Windows and Linux, mobile devices, real provider calls, live Scient
  Connect enrollment and installed upgrades were not exercised locally.

## Independent review

GPT-6.3 Astra at high effort reviewed the merge read-only. It found no new agent restriction
and confirmed asset packaging, the extracted sources, speech dependencies and the recording
correction cleanup. Its six test-fixture findings, the mobile Tools exposure, the terminal
save guard and the French string were fixed as listed above.

## Live review

On macOS, the isolated Electron app at `2e5c5586590` showed the Scient Connect join request
switch with Scient wording, kept its value across reopening Settings and was restored. Settings
navigation and search offer no Tools page. Checked light, dark, Hebrew and 400 px layouts, and
the ported microphone refresh. The screenshots and limits are in the ScientFactory workspace
under `reviews/t3-sync-e5bd73d9ffe-20261221/`. The owner accepts this agent review for the
alignment.

## Follow-ups

- Managed policy does not yet clear `recordingCorrectionModelSelection` with the provider it
  names (`apps/server/src/policy/managedProviders.ts`). This predates the range.
- `TimelineWorkGroupRows.tsx` has one unmatched `SCIENT-FORK:END`, which predates the range.
