# T3 alignment through 7f400a70bd2 on December 12, 2026

Scient PR #1339 uses `codex/t3-sync-7f400a70bd2-20261212`. The official remote is fetch-only.
Its push URL is `DISABLED`.

## Boundary

- Owned base: `2c08a3d83e96987fd69d288a2b94f789b6befff9`.
- Previous official boundary: `90e275a07a0a19b55e5340ef1e17333d08b59e3e`.
- Frozen official target: `7f400a70bd29b430b6170047a4bbbb67192d9293`, no tag at the target (nearest reachable: `mobile-ios-build/testflight/3.0.0/5fb6c16bb0a6f46ffc5e0e797fc7d6a928e9c10a`).
- Range: 139 official commits, 617 incoming paths, 304 same-path overlaps with Scient, 123 initially unmerged paths.
- Literal integration merge: `a0cdbaa776323d3c731b85e68590e14c4db793cf`, tree `7644c711f49bdfd82d4ba081045bc88ba803142b`; parents are the owned base and the frozen official target.

- Owned catch-up `35ccb77ebe85e328ad6bb6ae1a7d6935513f117f` adds
  `82a48bbdb56ea357b20f266afff19d710cfdbb00` (#1336, project help).
- Owned catch-up `5f1b9de6eb7bb269fa88dfceda34f2e783543b7a` adds
  `833dea7a833f14d8fae285051a6ea9fb6220fba0` (#1338, runtime guidance).
  The second catch-up keeps the updated Codex and Claude instructions, the new
  evaluation cases and the measured 159,458-byte tool list. Both catch-ups
  retain the literal merge and its official second parent.

## Integration decisions

- Desktop thread windows gain their own panels, terminal, paste target, fullscreen
  notifications and keybinding. Scient retains its native window ownership checks,
  isolated dev launcher and embedded browser ownership. Window operations use
  the requesting web contents. The main window still hosts browser tabs.
- File, PDF, Office and Compute quotes use the source thread's window when open.
  Repeated clicks have distinct activation keys. Other links keep their normal
  routes. The editable source bar combines citation actions with Quote and Comment.
  T3 line actions remain available when a selection cannot form a citation. Quoting
  clears both the editor selection and the line toolbar's saved selection.
- T3 timeline disclosure also reaches grouped Scient subagents. The Subagents
  panel retains totals and script details. The composer applies the current text
  direction when creating and restoring draft history. File refresh dismisses
  outdated controls. Image resizing follows the new device setting on attachment
  staging, including the Scient composer path.
- T3 provides audio capability metadata, Codex WAV input, Pi tool handling,
  managed update advisories and provider recovery. Scient retains captured
  inputs, native credential handling, its own runtime instructions and update
  controls. The managed Codex test exercises the provider directly. It does
  not enable subscription sharing.
- Failed runs now receive checkpoints without changing their failed status.
  Tests distinguish the terminal transition from the later checkpoint receipt.
  The handoff fixture still covers historical runs without a checkpoint.
  Native Stop tests drain checkpoint work before restoring an orphan. The
  incoming queue, late usage, usage-limit recovery and sidebar query changes
  coexist with Scient's delegation, question and thread ownership rules.
- The speech stream accepts PCM16 and retains float32 defaults. With filler
  removal enabled, eligible English results use the installed Hex tagger or
  fall back to word filtering. Scient retains correction cues, language and
  engine choices, provider consent and its Voice & Transcription page. The
  ONNX runtime, notices, packaging inputs and Windows packaging gate move
  together. Windows launcher tests assert Scient's Node-backed command.
- Mobile settings, thread presentation, provider sign-in copy, localization
  and attachment previews retain Scient branding and the Hebrew catalog.
  The editor patch and generated annotation styles track the incoming editor.
  No new database migration or workflow permission change is in this range.

## Qualification and limits

The initial hosted run exposed fixture, tooling and editor failures. Focused
reproductions included forced RTL, stale selection controls and overlapping
source menus. The first broad rerun passed all ten changed-file checks
including tests across 352 files. Later changes were verified separately.
The seven focused browser suites passed 45 tests after adding the toolbar
dismissal assertions. The second catch-up passed 74 provider and runtime
tests plus 60 evaluation tests. PR #1339 records final checks and reviews.

The typecheck run before the guidance catch-up reported 2,478 TS377141,
28 TS377184 and seven TS377218 suggestions, counting repeated diagnostics
across projects. Revisit those locations if the toolchain promotes them
to errors. No rule was relaxed for this alignment.

[Desktop evidence](https://github.com/ScientFactory/scient-desktop/blob/48d3dfb9bea0446eaeea8e6dea1baeb9ca1f3e74/RECORD.md)
covers synthetic macOS drafts, attachment sizing, source selections and RTL
restoration. The owner accepted this visual review for #1339. The window
routing checks use browser fixtures. Native Windows, Linux, iOS and Android
behavior, live providers, audio capture and signed installers remain unverified
by this local run.

The beta was built separately from the owned base. This alignment does not
publish a release, promote a beta, deploy a service or modify Stable.
