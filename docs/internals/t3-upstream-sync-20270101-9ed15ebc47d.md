# T3 alignment through 9ed15ebc47d, 2027-01-01

[Scient PR #1786](https://github.com/ScientFactory/scient-desktop/pull/1786) brings
nested conversation moves, linked machine recovery, phone alert preferences and
reading fixes into Scient.

## Boundary

- Owned base: `609079f0947c831049264d4a743d74262627863b`.
- Previous official boundary: `26d5ea2a22f85bd075277026674b160f214838b5`.
- Frozen official target: `9ed15ebc47d9f639541004bb7aa436b7636d6439`, no tag at the target (nearest reachable: `v0.1.18-nightly.20261224.6746`).
- Range: 48 official commits, 183 incoming paths, 128 same-path overlaps with Scient, 19 initially unmerged paths.
- Literal integration merge: `174ec32e24a6cf9659b621b1e83a36bcfa70c035`, tree `9005fe91ba419506bd040c428d2f7d111010ea5c`; parents are the owned base and the frozen official target.
- Owned-main catch-up: merge `2c70e3bb743e3c46fe74a081aadc6ecbebdf4c2f` of owned main `89dfb45a52f488ab2bd8b9544df1c1105ba98c9f`.

## Integration

Scient PR #1786 on `codex/align-9ed15ebc47d` preserves both parents. The official
remote is fetch-only with its push URL set to `DISABLED`. The owned-main
catch-up brought in #1784 for testing both clone flows with its held-Enter guard.

- **Project moves.** T3's ordinary move collects live descendants, checks active work
  and separate worktrees, and takes schedules along. Retain Scient's deletion checks
  under the lock. A Scratch promotion already selects conversations by physical folder,
  including archived ones. Run that move once, with its own recovery, without invoking
  the ordinary descendant cascade a second time. The failure test injects a schedule
  error after a write and checks the restored conversations, schedules and file.
- **Agent tools and relay.** Keep Scient's tool names, notices and link checks. Adopt
  T3's recovery for stale delegation claims, including the linked-only tool and link
  expiry rules. Tell senders when delivery fails and give them Scient's retry commands.
  Report unmeasured pressure as unknown and preserve compatibility on linked calls.
  Carry the phone alert capability and preference through settings, relay and tests,
  alongside existing Scient activity and notification handling.
- **Providers.** Preserve the Claude session through a switch when the projects
  directory is shared. Keep login homes separate and retain the history handoff
  when the projects directories differ. Adopt provider rewind and PATH fixes.
- **Desktop.** Read the Windows registry through the desktop layer. Check the first
  command on PATH for `scient` and keep Scient's launcher ownership and removal
  checks. Recover the activation watcher when its directory changes. Blur a departing
  webview so keyboard input can reach the next tab.
- **Reading and settings.** Pass synchronization state to Scient's conversation
  timeline. An early version hid a short cached conversation while offline. Position
  it immediately, then restore after catch-up only while the reader has not taken
  control. Keep remembered position, the optional last-prompt preference and bounded
  response following. Once visible, a thread stays uncovered during the second
  restore. Chromium caught a brief blank frame here after the offline fix. Keep Scient's sidebar layout and primary-button resize helper,
  including RTL. End theme editor dragging on lost capture. Show the early Labs
  section directly, with background folding off by default.
- **Previews and mobile.** Keep the Mermaid card, exports and recovery while scoping
  Select All to the diagram. Restore Space and Shift+Space on the focusable surface
  so the composer leaves paging to the viewer. Take the spreadsheet keyboard, EPUB, image, HTML Cite
  and panel fixes, Android idle work reduction and iPad question layout.
- **Cloning.** An inherited argument mismatch gave a pasted pull request URL its
  number as the proposed folder and left escape codes in provider repository names.
  Use the normalized URL for a paste and the provider's canonical name for a lookup.
  Both cases failed in Chromium before the fix.
- **Dependencies.** Reconcile the five changed patch hashes and check a frozen install.
  No changes to migration history or CI workflows, no new upstream enforcement debt
  identified and no incoming commits on the replaced-area checklist.

## Help and translations

The four Help conflicts were prepared with Scient's wording, then updated manually.

- `70f5a9f96ff` — [Claude](../user/providers-claude.md) explains shared projects,
  separate sign-ins and the fallback when switching accounts.
- `7f344528b60` — [Remote access](../user/remote-access.md) covers the optional
  wait of up to two minutes for completed turns while using a computer. Approvals,
  questions and failures remain immediate.
- `9b6c2816db9` — [Thread sidebar](../user/thread-sidebar.md) covers moving idle
  conversations together, their schedules and the active-work and worktree limits.
- `6bbdef9362e` — [Prompt links](../user/prompt-links.md) covers signed-in
  self-hosted forges.

Catalog merge recorded zero disputed keys and no terminology warnings. Regenerate
the catalogs to drop obsolete “Hide again” entries and translate the three new Hebrew
strings. The first hosted checks caught stale catalogs, test assumptions about
Claude identity and tool names, a missing window event target in a test and a stale
tool snapshot. Check the linked-only recovery tool's access and presentation before
updating its snapshot.

## Verification and limits

- Frozen install, all 67 typecheck tasks, brand and translation checks, changed-file
  lint and formatting, diff checks and all nine seam checks. The seam checks inspect
  placement and classification. They cannot establish behavior.
- Focused orchestration, relay and delegation suites (340 tests), Scratch failure
  injection, desktop launcher tests, Claude identity, tool access and inventory,
  authorization and EventSink checks. Re-ran the two failing remote delivery cases
  with the Scient tool name in a passing 56-test run.
- Chromium checks included offline reopening, delayed history, reader takeover,
  bounded motion, 106 timeline and reading tests, five clone and diagram tests, keyboard navigation, previews and account watchers. Compared
  Labs in isolated macOS builds in light and dark mode and toggled folding both
  ways. The unlinked profile hid the conditional phone alert control.
- Android lint, Detekt and mobile Nitro tests ran. SwiftLint was unavailable and
  no Swift source changed. No physical device, native Windows launcher, Linux
  desktop, live provider sign-in or end-to-end phone delivery was tested locally.
- The advisory retention report records 18 decisions in
  [the decision file](../../scripts/scient-alignment-decisions.json). No new
  losses or shorter calls were left unclassified and no decisions were open.
  The 63 shared edits still require behavioral judgment. Compare each full scope
  before accepting its ID. The abbreviated sample missed the diagram shortcut and
  an initial assessment misread the two clone branches. Independent review caught both.

Existing account, consent, storage and release boundaries remain. No additional
agent capability limit was introduced. Older peers use the existing capability
checks. This alignment authorizes no deployment, signing, mobile activation or
release.
