# T3 alignment through f887baaea9d on 2026-12-19

## Boundary

- Owned base: `54e6ed7f43212693189c6808289c0f0df2725ba4`.
- Previous official boundary: `379b2c99e457084c4ebec8c16f6019bd4f523009`.
- Frozen official target: `f887baaea9d1d1b05dafc788e8058f692e05e3b6`, no tag at the target (nearest reachable: `v0.1.17-nightly.20261218.6418`).
- Range: 339 official commits, 952 incoming paths, 446 same-path overlaps with Scient, 137 initially unmerged paths.
- Literal integration merge: `b461a8ad3836dcc8ed2ab095243dcc90d1124811`, tree `b6f02ac1e8fee78c67c54516b7ccefcf66e4cf55`; parents are the owned base and the frozen official target.
- Owned-main catch-up: merge `46b1bafda1e6c190b7bb3355e247f4a8be23e58c` of owned main `a99832eba75f22003c61bee0c3aab06be0d92d04` (#1536, tests and the CI flakes page only).

[Scient PR #1541](https://github.com/ScientFactory/scient-desktop/pull/1541) uses
`codex/t3-sync-f887baaea9d-20261219`. Only origin receives pushes. The official
upstream push URL is `DISABLED`.

## What users get

- `/fork` continues the conversation in a new thread from the last finished reply, as one
  command: T3's slash-command handling now opens Scient's fork card. `/fork-worktree` stays.
- The sidebar filters projects and threads by machine. A new setting shares one right-panel width
  across threads. Long error toasts expand. Broadcast mode (Labs) hides detected emails, IP
  addresses and API keys while you share your screen.
- GitHub accounts can be chosen per repository owner and per repository; agents get the chosen
  login's token. Bitbucket checks show pipeline logs and can be re-run. PR watches poll running
  checks on hosts without live updates.
- An unsaved edit to a queued message survives a reload. Home and End work in the composer while
  editing. Cite opens under the cursor; copied tables keep footnotes, links and raised numbers.
- Office, ODF, EPUB and RTF attachments keep equations, charges, scripts and checkboxes; more text
  types preview. Many terminal-link, screen-reader and non-Latin keyboard fixes.
- Desktop: quitting works with a Browser page focused, Google sign-in in Browser tabs gets past the
  email step, Windows updates no longer fail with a process left running, macOS updates stop
  re-downloading Office fonts. Voice: Cohere local dictation models and no distortion at 24 and
  44.1 kHz.
- No project threads can move to another machine with their folder. Search finds two-character
  Chinese, Japanese and Korean words. Large database upgrades are faster on macOS and Linux.

## Composition

- **Same fix, T3's version.**
  - `/fork`: Scient's own `/fork` menu item, send branch and `isStandaloneForkSlashCommand` are
    gone; T3's `isForkComposerCommand` and `onForkLatest` drive it, opening Scient's fork card.
  - Cite placement: Scient's `releaseX` is replaced by T3's release point and `clickedAt`.
  - ACP sign-in methods: Scient's duplicate `authMethodId` resolution gives way to T3's
    `configuredAuthMethodId`.
  - Antigravity rule-file links use T3's logic; Scient's own "remove any dangling rule link" is
    dropped.
  - Theme contrast: `readableThemeColorOn` takes T3's `minContrast` form (same result at 4.5).
  - `threadOpens.ts` comes back as T3 ships it, since `appThreadOpens` already existed.
- **T3 fixes ported onto Scient code.** The prompt-envelope stripping for echoed ACP prompts
  (#58505, #59740) also recognizes Scient's `scient_*` wrappers and product name. Cloud speech gives
  a slot rejected by a provider to the next saved word (#59396) in Scient's Words pipeline. The
  provider runtime policy carries T3's workspace variables (`GH_TOKEN` for the chosen login) on
  the adapter schema only; Scient's persisted runtime policy contract does not hold them.
  `TaskFolders` passes T3's `checkUnused` guard into Scient's removal lease. Scient's web package
  keeps `culori`, `jsonc-parser` and two Tiptap extensions that T3 dropped when it moved its own
  uses into packages.
- **Held behind a gate, decisions pending.**
  - T3's WSL-only CLI command (#59009) installs a command named `t3` that follows T3's home and
    runtime link, which Scient's WSL runtime cache shares. `DesktopCliCommand.ts` keeps the route
    off; two T3 tests are quarantined against
    [#1540](https://github.com/ScientFactory/scient-desktop/issues/1540).
  - T3's two-tries-per-version update limit (#59130) is recorded but not enforced, because Scient's
    background download loop would spin on a decline. Two T3 tests are quarantined against
    [#1539](https://github.com/ScientFactory/scient-desktop/issues/1539).
- **Scient behaviour kept.** `/fork` stays available while the agent works (T3 hides it), because
  forking a running turn is a Scient feature. Scient's Antigravity usage reader (no `agy usage`),
  dangling-link cleanup and the managed 1.4.5 harness's skill links stay. Ctrl+Tab stays on
  right-panel tabs; T3's migration still moves a saved Ctrl+Tab recent-thread rule to sidebar order.
  Scient's update list keeps updates that are running or need more than one click
  (`collectProviderUpdateCandidates`). Scient's composer direction extension, clipboard
  extensions and theme overrides moved to Scient-owned modules beside T3's new package homes.
- **Storage.** T3 migrations 162–164 are 172–174 here, bodies unchanged; 173 is a long migration.
- **Tests.** T3 tests that assert T3 copy or defaults Scient changes carry marked edits: binary
  preview reasons, the guest page's "Scient" author, the Ctrl+Tab rows, the `scient.cmd`
  launcher, the No project handoff config. The Antigravity log-file expectation for profiles
  without MCP servers follows T3 (#59682 always writes the log). A body-aware sweep of tests in
  main missing after the merge found only `isStandaloneForkSlashCommand`, retitled to T3's helper.
- **Text and Help.** New T3 strings say Scient; Hebrew has 50 new translations, and the two WSL
  strings reuse T3's translations with Scient's names. The agent context grew by T3's own text:
  477 bytes of delegate-review guidance and 194 bytes of thread-tool descriptions.

### Help pages

- `aafbbc2b53d` (#56335) `composer.md`: updated (`/fork` and `/fork-worktree`).
- `47dde5f9a20` (#59009) `install.md`: not applicable, the WSL-only command is held (#1540).
- `14ff392f7f6` (#59119) `keybindings.md`: not applicable, Ctrl+Tab stays on right-panel tabs.
- `1213b520a05` (#57518) `outside-agents.md`: updated (finding a launch by `clientRequestId`).
- `e0730f305d2` (#59012) `remote-access.md`: updated (No project threads move with their folder).
- `2e2e6d2f1e5` (#58527), `ebb97af1530` (#59386), `41b0bcbbe1f` (#21583) `source-control.md`:
  updated (pipeline scopes, running-check polling, accounts per owner and repository).
- `d81faae746a` (#59791) and `dd835902957` (#59831) `telemetry.md`: not applicable, added then
  reverted in range.
- `07d7df3806d` (#59472), `16397d2fb2a` (#25069) `thread-sidebar.md`: updated (review threads
  settle on merge; machine filter).

## Verification

VERIFICATION

## Fork footprint

FOOTPRINT
