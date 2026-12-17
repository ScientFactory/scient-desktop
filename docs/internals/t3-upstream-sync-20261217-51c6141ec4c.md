# T3 alignment through 51c6141ec4c on 2026-12-17

## Boundary

- Owned base: `d4d6708e321f1ca8d2b71b0ac6dc4797218414e5`.
- Previous official boundary: `e783df705d01577366c19e6bb2743c1386b07261`.
- Frozen official target: `51c6141ec4cea07d399ae36befd7e3f4fb0b8e1d`, no tag at the target (nearest reachable: `v0.1.17-nightly.20261217.6347`).
- Range: 419 official commits, 1084 incoming paths, 557 same-path overlaps with Scient, 190 initially unmerged paths.
- Literal integration merge: `5bba8b21cad590cb58f9b39d7f6cf8f693f6f692`, tree `fddf1805236c73baffe283affde54ae01b70377f`; parents are the owned base and the frozen official target.
- Owned-main catch-up: merge `d84edbe1b90e3e0edaf8f865785c24ecd5cbca76` of owned main `b785b5b136013c7187cc283c6fd2084e05558be6`.

[Scient PR #1467](https://github.com/ScientFactory/scient-desktop/pull/1467) uses
`codex/t3-sync-51c6141ec4c-20261217`. Only origin receives pushes. The official
upstream push URL is `DISABLED`. The catch-up includes the notebook output change
from #1466, whose expected-failure terminal test now passes with T3's
insert-character replay.

## What users get

- Faster startup: provider adapters, their SDKs, database migrations and parts
  of the command-line tool load on first use.
- Fewer re-renders while a reply streams and while typing, across chat,
  sidebar, panels and the command palette.
- The terminal drawer has a Hide Terminal action (⌘J) that keeps the session.
  New bindable shortcuts move to the previous or next turn.
- File activity separates creating a file from editing it. A project's own MCP
  servers appear in Settings, with sign-in.
- Deleting a thread stops its running turn. Rewinding before a `/clear` keeps
  the earlier context hidden. Codex starts background compaction at 85% of the
  context window and shows monthly credit caps separately.
- More scientific file types preview as text (Fortran 95/03/08, D, Pascal,
  Ada, COBOL). Notebook equations come through as text. Word, PowerPoint, RTF,
  EPUB and ODT keep fractions, tables and blank lines.

## Composition

- **Removed upstream.** T3 removed the minimap that reacted to system audio.
  Scient had it off; it goes with the alignment (owner's decision). The minimap
  itself, its hover preview and click-to-jump stay.
- **Lazy provider drivers.** Scient's driver compositions import from the new
  `server/driver` entry points. T3's lazy wrappers report only the capabilities
  they are told about, so Scient states its own: Claude, Codex and Antigravity
  ACP accept the host MCP session; Antigravity ACP, Cursor, Pi and ACP Registry
  write podcast scripts; Codex runs each native thread in its own workspace
  inside a pooled process.
- **Same fix, T3's version.** Checkpoint rollback clears the refs of every
  discarded checkpoint that is not missing (T3 #57404) instead of Scient's
  ready-only filter. Linked pull request threads are counted once by T3's code
  (#57529), so the `linked-thread dedup` seam and its test are gone; the test
  passed against T3's code first. T3's Space paging fix is in its attachment
  preview and Scient's (#1439) is in Scient's own reader, so both stay.
- **Scient behaviour kept.** Older usage cache files stay for older Scient
  builds (cache version now 21). Port discovery still lists only declared URLs,
  including for listeners started by an agent's MCP server; T3's pinning fix
  applies unchanged. Usage access stays on unless turned off. The terminal hint
  API keeps Scient's `resolveHostCliHint` beside T3's `resolveHostCliCommand`.
  Scient keeps the Grok driver T3 retired, so T3's new test for a live legacy
  Grok expects a signed-out or unavailable Grok to follow its settings.
- **Other carried behaviour.** Moved default shortcuts keep their new keys when
  T3 writes raw keybinding entries back. Legacy queue cutover keeps T3's
  versioned extracted-text sidecars. The new-thread model fallback re-evaluates
  when a usage reading goes stale, not only when an exhausted window resets.
  Scratch folders still refuse to sit inside an enclosing Git repository; T3
  instead stops its own Git from looking past the data folder, which would not
  stop an agent's Git.
- **Storage.** T3 migration 150 is 159 here; its body matches upstream.
- **Tests.** Scient test layers gained pass-through `DelegateLaunches`, a
  `CheckpointStore` and the new service methods T3 requires. A body-aware sweep
  of every test in main that the merge removed found none Scient had changed
  that T3's version does not cover.
- **Text.** New T3 strings say Scient. Hebrew has 24 new translations.

## Verification

The first hosted run failed 40 tests across server, client and web; each
reproduced locally and is fixed above (none was a flake). An independent
GPT-6.3 Astra review found the Antigravity MCP, podcast and stale-quota
regressions and the client-runtime test failures; all are fixed. Its re-check
found the new-thread quota clock skipping Scient Agent instances searched behind
an ineligible fallback, and Muse's package driver not offering podcast text;
both are fixed with tests that fail without them.
Typecheck (server, web, desktop, mobile, packages), lint, format, Knip, branding,
translations, seam checks and upstream provenance passed locally on Node
26.14.0. Focused server runs covered migrations, CLI, usage cache, checkpoint
rollback, outbox lanes, MCP sign-in, port discovery, turn start and run
execution, the runtime layer's pull request watches, provider lifecycle and the
compute toolkit: all pass. Full suites ran on hosted CI. The isolated macOS dev
app at the merged head opened a synthetic project, ran a terminal through hide
and reopen, switched to Hebrew right to left, and showed Settings, Extensions
and the right panel in light and dark. No live provider calls, production
data, native mobile or Windows interaction were used locally.
