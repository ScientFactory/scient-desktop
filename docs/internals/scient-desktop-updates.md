# Scient Desktop updater and restart architecture

This document is the internal architecture owner for Scient Desktop's
end-to-end updater, cross-process launch coordination, early reversible
background preparation, startup/shutdown fast paths, and background-inactivity
automatic installation.

> **Qualification & rollout status:** All 7 workstreams are implemented and
> covered by unit/integration tests, NSIS `makensis` compilation checks, Rust
> launcher tests, and macOS Swift helper builds. Signed native end-to-end
> qualification runs on real Apple Silicon, Intel Mac, and Windows 10/11
> hardware have **not** yet been completed on this revision; therefore,
> 2-hour background-inactivity quiet auto-installs default **OFF** (`0%`) on
> every platform until signed native qualification proves each platform.

## Overview of the seven subsystems

1. **Sidebar ready card & foreground-return tracking (Workstream A)**
   - `apps/desktop/src/scient/automaticUpdates/activityTracker.ts` tracks
     app-level foreground/background state across all `BrowserWindow` instances
     (starting in background until a visible, non-minimized window is focused,
     watching `minimize`/`hide`/`closed` and macOS `did-resign-active`/
     `did-become-active`) plus `powerMonitor` `suspend`/`lock-screen`/`resume`/
     `unlock-screen`. On foreground return it broadcasts `{ awayMs, returnedAt }`
     over `desktop:update-foreground-return`, and maintains continuous
     background inactivity duration plus a monotonic `activityGeneration`
     counter.
   - `apps/desktop/src/updates/DesktopUpdates.ts` persists a 24-hour dismissal
     record (`desktop-update-card-dismiss.json`) atomically across windows and
     restarts and decorates `DesktopUpdateState` with `readySince`,
     `readyCardDismissedUntil`, and `preparedForRestart` (idempotent updates
     that never broadcast when unchanged).
   - `apps/web/src/scient/desktopUpdate/SidebarUpdateReadyCard.tsx` and
     `updateReadyCard.logic.ts` reveal an inline sidebar card (`A new version
     of Scient is ready`, `Restart to update`, `Release notes`, 24h dismiss)
     only on foreground return after >=1h away or next return after >=24h ready,
     never interrupting active agents, Compute, or focused editors. If a
     qualifying foreground return is momentarily blocked by composer focus or
     finishing work, the card remembers the return and re-evaluates on blur
     (`focusout`) and once local work clears.

2. **Cross-process installation & launch coordination (Workstream B)**
   - `apps/desktop/src/scient/updateCoordination/session.ts` manages a
     lock-serialized atomic lease file (`<baseDir>/runtime/desktop-update-session.json`)
     tracking stage progression (`saving`, `preparing`, `stopping`, `installing`,
     `launching`, `starting-backend`, `restoring-workspace`, `usable`, `failed`),
     owner/helper/target PIDs, `reopenAfterInstall`, `explicitReopenRequested`,
     `visibleProgress`, `preserveQuietRelaunch`, `quietWindowMode`,
     `progressUpdatedAt` (distinct from user click `updatedAt` so repeated
     clicks never extend dead-installer grace), sleep TTL extensions, and
     deduplicated `pendingActivations` (Dock/Taskbar activates, `.scic` files,
     and `scient://` URLs).
   - `apps/desktop/src/scient/updateCoordination/DesktopUpdateCoordinator.ts`
     and `updateProgress.html` show an independent frameless progress window
     immediately on explicit restarts (confirming `ready-to-show`/`show` before
     recording `clickToAckMs`), then hand off to detached native progress
     helpers (`scient-update-helper apply|progress` on macOS,
     `scient-win-launcher.exe --scient-activate-update|--scient-show-progress`
     copied to `%TEMP%` on Windows fallback) so visible progress and recovery
     actions survive old-app exit through OS installers and relaunch.
   - Pre-ready lock guard (`DesktopClerk.ts`): if the old version is launched
     while an update is actively installing, it atomically records argv/open
     activations (`explicitReopenRequested: true`, `visibleProgress: true`),
     ensures detached native progress is visible, and exits immediately
     **before** acquiring Electron's single-instance lock (never deadlocking
     target launch or holding Windows file locks).
   - Queued activations are atomically consumed once by the updated version on
     adoption, replayed after postponement, cancellation or failure, and routed through the
     real handlers (`.scic` -> `enqueueOpenedConversationFile`, deep links ->
     `webLinks.receive`).
   - Completion (`completeWorkspaceUsable`) is strictly gated by matching
     adopted target attempt and genuine readiness (or backend readiness for
     windowless quiet relaunches in `DesktopWindow.ts`), running once-only and
     never clearing an active outgoing install or in-flight stage.
     An empty workspace can be ready without project controls or a composer.
     Interaction checks still count for performance qualification. If readiness
     never arrives, progress closes after two minutes without confirming health
     or pruning backups. The new app handles further opens directly.
   - Squirrel and NSIS own the relaunch when requested at handoff. If the user
     reopens after a quit-only handoff, the progress helper waits for the old
     process to exit and the target version to appear, then claims one launch.
     Its PID does not extend the grace period for a stalled installer.

3. **macOS early reversible staging & atomic swap (Workstream C)**
   - `native/mac-update-helper/main.swift` (staged for `arm64`/`x64`/`universal`
     via `scripts/stage-mac-update-helper.ts` and signed/verified in
     `scripts/sign-macos.ts`) provides four subcommands:
     - `verify`: native Apple `Security.framework`
       `SecStaticCodeCheckValidityWithErrors` strict+deep+nested verification
       with bundle ID, version, and Team ID checks.
     - `stage`: background-priority (`PRIO_DARWIN_BG` + `IOPOL_THROTTLE`)
       unpack via `ditto` + native verification into an isolated reversible
       staging directory.
     - `apply`: detached post-consent helper displaying native AppKit progress
       and recovery actions, waiting on `oldPid` via `kqueue` while polling for
       mid-install reopen clicks, preflighting permissions/symlinks/sticky-bit
       ownership, staging onto the target volume and re-verifying BEFORE
       touching `targetApp`, writing the rollback intent record BEFORE swapping,
       performing single-syscall atomic exchange `renamex_np(RENAME_SWAP)` (with
       safe fallback on non-APFS volumes), relaunching quietly or visibly per
       session state, never reverting underneath a slow or running target, and
       automatically relaunching the intact old app on post-exit failure when
       reopen was requested.
     - `progress`: durable AppKit progress & recovery window across Squirrel
       fallback and post-exit reopens.
   - `apps/desktop/src/electron/MacUpdatePreparation.ts` cleanly separates
     reversible staging (`recordStaged`/`clearStaged`) from consented
     authorization (`prepare`), supports `clearFastAuthorization()` on abort,
     emits `before-quit-for-update` + releases the single-instance lock before
     quitting on fast activation, and falls back seamlessly to Squirrel if fast
     activation cannot run.

4. **Windows versioned layout & fast pointer activation (Workstream D)**
   - `native/windows-launcher/` (Rust) implements `$INSTDIR\Scient.exe`:
     - Atomic `current.json` (+ `current.json.bak`) release pointer with
       `uninstallRegistryKey` and `installScope` metadata.
     - Committed release markers (`.scient-activated`) and SemVer recovery so
       power-loss fallback never picks uncommitted staged folders or sorts
       versions lexically (`0.6.10` > `0.6.9`).
     - Fast `--scient-activate-update` activation with early-crash health
       monitoring, Uninstall `DisplayVersion` update (via stored key or
       `InstallLocation` scan), fail-closed rollback guarded by
       `database-migration-version.json` (`incompatibleBelowVersion`), and
       automatic relaunch of the intact previous version on failure when reopen
       was requested.
     - Zero-dependency Win32 native progress and recovery window for both
       `--scient-activate-update` and `--scient-show-progress`.
   - `scripts/stage-windows-update-tools.ts` stages both freshly built
     `scient-win-launcher.exe` and arch-matched, SHA-256-verified, NSIS-capable
     `7z.exe` and `7z.dll` into `resources/windows-launcher/` (signed automatically by
     `scripts/lib/windows-jsign.ts` and enforced by
     `validateWindowsPackagedPayload`).
   - **Installer contract.** Once installed, a complete app must remain
     reachable through the same root executable at every interruption.
     Shell links must survive release cleanup. A silent failure must terminate
     and allow an unattended retry. Keep one payload after cleanup, preserve
     unrelated files and leave profiles outside the transaction.
   - A flat in-place replacement has the fewest pieces, but a failed copy or
     an interrupted uninstall can leave a mixture of releases. Swapping the
     whole install directory takes two renames, leaves a gap and moves
     unrelated files. [VS Code](https://github.com/microsoft/vscode/blob/main/build/win32/code.iss)
     and [Chromium](https://chromium.googlesource.com/chromium/src.git/+/refs/heads/main/chrome/installer/setup/setup_util.cc)
     keep version-specific files behind a stable entry point. Use the
     [Squirrel](https://github.com/Squirrel/Squirrel.Windows/blob/develop/docs/using/update-process.md)
     arrangement with `app-<version>` directly under the launcher.
     [Electron](https://github.com/electron/electron/blob/v44.13.3/shell/browser/notifications/win/windows_toast_activator.cc)
     looks exactly one directory up when rewriting Start Menu links on launch.
     The extra `releases` level in 0.6.46 defeated that lookup.
   - `apps/desktop/resources/scient-install.nsh` unpacks on the destination
     volume and checks 7-Zip's exit code. It promotes a complete, marked
     directory, replaces the launcher and then replaces the pointer. Before
     the first file replacement the old launcher or flat executable still
     works. Afterwards the new launcher can also recover by marker. During a
     same-version repair it recognizes the previous directory under its
     temporary name. Repair old Start Menu, desktop and pinned links before
     retiring their targets. If a shortcut is locked, defer retiring its
     target until the next install. Reopen directly through the launcher.
     On failure the installer marks its matching session failed before a
     requested reopen, so the previous app can recover queued activations.
   - `scripts/qualify-windows-update.mjs` holds the launcher open, checks for
     a bounded failure and a working app, then verifies retry, shortcut
     recovery, the icon and automatic reopening on Windows.
   - Windows downloads the installer but skips background unpacking. Electron
     treats ASARs as directories during both payload verification and cleanup.
     Install and uninstall use a private copy of the native launcher to remove
     0.6.46's leftover extraction trees under `releases/staging`.
     Fast activation remains disabled.
   - `apps/desktop/src/scient/updatePreparation/WindowsUpdateStaging.ts`
     extracts and Authenticode-verifies downloaded installers against the
     pinned publisher CN from `app-update.yml`, checks complete payload and
     `Scient.exe` ProductVersion, and prunes obsolete releases once healthy
     without deleting in-flight stages.
   - `apps/desktop/src/scient/updatePreparation/throttle.ts` and
     `BackgroundUpdatePreparation.ts` cooperatively throttle background staging
     on both macOS and Windows (failing closed on unknown active work and never
     falling through when still throttled after max deferrals). After the
     initial deferrals, the worker checks every ten minutes until the pressure
     clears or the download changes.

5. **Startup & shutdown latency optimizations (Workstream E)**
   - `apps/server/src/orchestration-v2/scient-fork/scientMigrationManifest.ts`
     and `scientMigrationFastCheck.ts` eliminate redundant `runScientMigrations`
     calls via per-`SqlClient` memoization and exact ledger validation.
     `Sqlite.ts` writes `database-migration-version.json` with
     the primary desktop release version and migration head after startup migrations.
     The launcher requires a complete record written by the active release. A missing,
     damaged or outdated record cannot authorize rollback. When the migration head
     changes, the server sets the compatibility floor to at least the current release.
   - `apps/desktop/src/backend/DesktopHomeOwner.ts` uses adaptive fast lock
     polling (`20ms -> 75ms -> 250ms`) and `DesktopBackendManager.ts` uses 35ms
     HTTP readiness polling.
   - `apps/desktop/src/app/DesktopRestartTiming.ts` anchors `confirmedAt` to
     renderer click timestamps stamped in `preload.ts` and records
     `preparedForRestart` and confirmed-visible `clickToAckMs`.

6. **Background-inactivity quiet auto-install & progressive rollout (Workstream F)**
   - `apps/desktop/src/scient/automaticUpdates/controller.ts` preserves Quit,
     `installAtLaunch`, and 30-minute computer idle paths while adding a 2-hour
     continuous Scient background-inactivity worker serialized via a shared
     admission mutex.
   - Server (`apps/server/src/scient/keepAwake/http.ts` & `restart.ts`) and
     desktop (`DesktopSshPasswordPrompts.hasPendingPrompt`, `ScientActivityTracker`)
     vetoes fail closed on active/queued work, Compute, terminals, remote/WhatsApp
     sessions, pending prompts, policy blocks, or unknown state. Commit-time
     rechecks abort cleanly before creating sessions or stopping backends if
     `activityGeneration` advances or new work starts.
   - `apps/desktop/src/scient/automaticUpdates/rollout.ts` defaults **OFF**
     (`enabled: false`, `rolloutPercent: 0`) on all platforms until signed
     native qualification passes per platform, requiring explicit platform
     opt-in (`SCIENT_BACKGROUND_UPDATE_PLATFORMS`) and `preparedForRestart === true`.

7. **Qualification harness & SLA verification (Workstream G)**
   - `scripts/qualify-desktop-update.mjs`,
     `scripts/qualify-desktop-update.test.mjs`, and
     `.github/workflows/desktop-update-qualification.yml` qualify installed
     upgrades (supporting both Windows versioned layout and flat fallback),
     separate prepared vs cold timing summaries, require >=20 samples before
     claiming p95 targets, fail missing `clickToAckMs`, exercise post-exit
     repeated launches/links/files and silent-Quit reopen, and publish the
     summary table in the workflow's `summarize` job.
