# T3 alignment through cdaa4e3e17b on 2026-12-22

## Boundary

- Owned base: `11c8c32dc650804bfe94b2f8e72f5ea3b0158953`.
- Previous official boundary: `e5bd73d9ffe68ee834280090a7934c1bffb92609`.
- Frozen official target: `cdaa4e3e17b140302b4ce2b8220ddcecb27c945e`, no tag at the target (nearest reachable: `v0.1.18-nightly.20261221.6574`).
- Range: 154 official commits, 626 incoming paths, 340 same-path overlaps with Scient, 69 initially unmerged paths.
- Literal integration merge: `c4054d5e8bd78394c90df31a24dcc5cefa562c91`, tree `01d3e7ad728fb4b43d9c073120240cb8127b2332`; parents are the owned base and the frozen official target.

The Scient pull request uses `codex/t3-sync-cdaa4e3e17b-20261222`. Only origin receives pushes.
The upstream push URL is `DISABLED`. Owned main did not move during integration. 22 translation
catalogs merged key by key with no key changed on both sides.

## What changed

- Claude Opus 5.6 and Sonnet 5.6 join the model list, and Opus 5.6 becomes the default Claude
  model (#62362). Installed apps read this list from main.
- Claude can start a thread's command MCP servers on first use (#59040). Repeat waits drop from
  30 to 5 seconds (#62514), and server edits reach open gateway threads (#62509). A new Claude
  waits for the old one of its conversation to exit (#62600).
- Saves carry the text they were made from: typing in an open file no longer overwrites an
  agent's change (#62524).
- Cut-off text runs in the direction of its first letter, and code-like spans are set left to
  right (#62568, #48223).
- Many attachment-text fixes (RTF, ODT, Word, XLSX, PowerPoint), pull-request and diff speed-ups,
  sidebar and Read Aloud speed-ups, Linux low-power detection for host telemetry, and Windows
  window restore on its previous display.
- No server migration arrived in this range.

## Composition and fork footprint

- **Claude adapter.** T3's gateway process roots, retire step, stalled-server sweep, background
  retry and `refreshGatewayTools` are taken. Scient keeps its pid-reuse check, the connector
  withholding that yields to the user's own servers, receipts, and thread MCP status. The
  startup check uses T3's condition as written; Scient's skip for injected servers runs after
  T3's stall tracking, so T3's retry covers every configured command. A connector that may
  yield to a native server of the same name never goes into T3's background retry, which
  delivers at initialization, before the native servers are read. Scient's alias
  `claudeManagedSettingsFiles` was removed: T3 now exports `claudeManagedSettingsPaths`.
  Scient's own "refresh records nothing after exit" rule was dropped: T3's
  `record(rows, !exited)` with the pid-reuse check does the same. The idle-replace wait for an
  old CLI's exit was removed in favour of T3's #62600.
- **MCP gateway.** Decision A holds: the gateway stays forced off and T3's new Labs switch,
  mobile sections and "start with every Claude session" switch stay hidden, so #59040's lazy
  start does not apply in Scient. Scient's MCP server and connectors are HTTP and unaffected.
- **Queue hold.** T3's #62249 applies: a question-card answer no longer inherits a queue hold.
  Scient keeps its rule that direct sends do not release held queues.
- **File saves.** Scient's revision-checked saves (atomic write, version history, recovery) stay.
  T3's `ifRevisions` check is honoured on top, under T3's per-file lock, before Scient's write,
  and refuses with `changed_on_disk`. Scient's editors keep `expectedRevision`; no Scient client
  sends `ifRevisions`. For a T3-protocol client the check-to-write window is wider than T3's: the
  write can wait for the workspace's publication order after the check. Carrying the checked
  revision into publication is a follow-up. T3's detached save is taken, so a client that
  leaves does not wait for a disk that hangs.
  `setProjectFileQueryData` takes T3's `shown` fifth and Scient's revision sixth, so T3's tests
  run as written; Scient's callers moved. T3's `fileSaveSessions` is not used by Scient's file
  preview.
- **Right-to-left.** T3's `truncate` rule and `dir` attributes replace Scient's `arrowSequence`
  and `ownDirectionProps` in DiffPanel, ThreadDetailsPrRow, TimelineMinimap and the slash-menu
  description. Scient's interface stylesheet keeps cut-off text and `text-start` lined up with a
  right-to-left interface, and keeps T3's `dir="auto"` shared fields right-aligned there.
  Interface-side margins on elements with their own `dir` use `[:root[dir=rtl]_&]` variants.
  T3's input paddings, which moved to physical sides once inputs set `dir="auto"`, are kept as
  `ltr:`/`rtl:` pairs, so they stay on the icon's side in a right-to-left interface.
- **Browser preview.** T3's Linux painting stop and single action deadline are taken. Scient's
  ownership checks, downloads, pixel clicks, wheel scroll, clipboard press (now passed a
  deadline) and evaluate margin stay.
- **Service.** T3's launchd hand-off for install and restart is taken with Scient's service
  names; the hand-off runs Scient's `.mjs` entry through Node, as the systemd path already does.
- **Copy.** T3's attachment-limit message names Scient Connect, with all locales carried over.
  Nine new Hebrew strings were translated.
- **Tests.** T3's "lets a client leave while the disk hangs" is quarantined under #1576: it stubs
  `fs.promises.writeFile`, which Scient's saves never call, and expects another file's save to
  pass a hung one, which Scient's workspace publication order does not allow. T3's new Claude runner test lists
  Scient's session capabilities and connectors. T3's new tests that meet Scient's rules were
  adapted, each marked: branch names under `scient/`, a `status` read before checkpoint `add`,
  a declared URL for the Linux process-table scan (its server ends each probe connection), a revision on mocked reads, a read-only
  provider snapshot in the sign-in test, and `pagePainting` in the browser-context mock. No
  Scient-edited test was dropped by the merge.

## Verification

- macOS arm64, Node 26.14.0, pnpm 12.26.0: frozen install, catalog generation, `i18n:check`,
  formatting, lint of every touched file, `brand:check` and `alignment:seams:check` passed.
  Web and server `effect-tsgo tsrs`, knip and the touched test files passed locally; full
  suites run on hosted CI.
- The first CI run found merge gaps git resolved silently: a lost `configuredHostedAppUrl`
  import, two doubled `dir="ltr"` attributes and the knip alias. They are fixed above.
- Independent review and re-review: GPT-6.3 Astra (high). Its findings were fixed, except the
  `ifRevisions` publication window above, which has no Scient caller, and a connector receipt
  gap after repeated registration timeouts that predates this merge and is fixed separately.
- Live check on a fresh dev app: Claude's model list leads with Opus and Sonnet 5.6, Labs
  shows no MCP gateway switch, Settings and the Files panel read correctly in Hebrew, and an
  edit, an outside change and a racing save behave as before. After the padding fix, search
  fields with an icon in Hebrew keep the text clear of the icon (evidence in PR #1577).
