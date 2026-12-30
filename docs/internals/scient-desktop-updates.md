# Scient Desktop updater and restart architecture

This document is the internal architecture owner for Scient Desktop's
end-to-end updater, cross-process launch coordination, early reversible
background preparation, startup/shutdown fast paths, and background-inactivity
automatic installation.

## Overview of the seven subsystems

1. **Sidebar ready card & foreground-return tracking (Workstream A)**
   - `apps/desktop/src/scient/automaticUpdates/activityTracker.ts` tracks
     app-level foreground/background state across all `BrowserWindow` instances
     plus `powerMonitor` `suspend`/`lock-screen`/`resume`/`unlock-screen`.
     On foreground return it broadcasts `{ awayMs, returnedAt }` over
     `desktop:update-foreground-return`, and maintains continuous background
     inactivity duration plus a monotonic `activityGeneration` counter.
   - `apps/desktop/src/updates/DesktopUpdates.ts` persists a 24-hour dismissal
     record (`desktop-update-card-dismiss.json`) atomically across windows and
     restarts and decorates `DesktopUpdateState` with `readySince`,
     `readyCardDismissedUntil`, and `preparedForRestart`.
   - `apps/web/src/scient/desktopUpdate/SidebarUpdateReadyCard.tsx` and
     `updateReadyCard.logic.ts` reveal an inline sidebar card (`A new version
     of Scient is ready`, `Restart to update`, `Release notes`, 24h dismiss)
     only on foreground return after >=1h away or next return after >=24h ready,
     never interrupting active agents, Compute, or focused editors. It mounts
     below the Update pill when the icon rail is enabled (`Sidebar.tsx`) and
     above the footer row when disabled (`SidebarChrome.tsx`).

2. **Cross-process installation & launch coordination (Workstream B)**
   - `apps/desktop/src/scient/updateCoordination/session.ts` manages an atomic
     lease file (`<baseDir>/runtime/desktop-update-session.json`) tracking stage
     progression (`saving`, `preparing`, `stopping`, `installing`, `launching`,
     `starting-backend`, `restoring-workspace`, `usable`, `failed`), owner/helper/
     target PIDs, `reopenAfterInstall`, `visibleProgress`,
     `preserveQuietRelaunch`, `quietWindowMode`, sleep TTL extensions, and
     deduplicated `pendingActivations` (Dock/Taskbar activates, `.scic` files,
     and `scient://` URLs).
   - `apps/desktop/src/scient/updateCoordination/DesktopUpdateCoordinator.ts`
     and `updateProgress.html` provide an independent frameless progress window
     created immediately (<100ms) on explicit restarts, synced across processes,
     and closed on `reportReady` (`restartReadiness.ts`).
   - Early startup (`DesktopApp.ts`), macOS Dock activation (`DesktopLifecycle.ts`),
     and `open-url`/`open-file`/`second-instance` (`DesktopClerk.ts`) consult the
     coordinator so repeated clicks or launches never open the old workspace,
     never duplicate launches, and flip silent Quit installs to show progress
     and reopen once if the user explicitly reopens Scient mid-install.

3. **macOS early reversible staging & atomic swap (Workstream C)**
   - `native/mac-update-helper/main.swift` (staged for `arm64`/`x64`/`universal`
     via `scripts/stage-mac-update-helper.ts` and signed/verified in
     `scripts/sign-macos.ts`) provides three subcommands:
     - `verify`: native Apple `Security.framework`
       `SecStaticCodeCheckValidityWithErrors` strict+deep+nested verification
       with bundle ID, version, and Team ID checks.
     - `stage`: background-priority (`PRIO_DARWIN_BG` + `IOPOL_THROTTLE`)
       unpack via `ditto` + native verification into an isolated reversible
       staging directory.
     - `apply`: detached post-consent helper displaying native AppKit progress
       (when `visibleProgress` is true), waiting on the old process via
       `kqueue` `EVFILT_PROC`/`NOTE_EXIT`, re-verifying the staged bundle,
       performing an atomic APFS `rename()` swap with backup & rollback on
       failure, and relaunching quietly or visibly per session state.
   - `apps/desktop/src/electron/MacUpdatePreparation.ts` cleanly separates
     reversible staging (`recordStaged`/`clearStaged`) from consented
     authorization (`prepare`), supports `clearFastAuthorization()` when an
     automatic install aborts before commitment, and falls back seamlessly to
     Squirrel if fast activation is unavailable.

4. **Windows versioned layout & fast pointer activation (Workstream D)**
   - `native/windows-launcher/` (Rust) implements the stable top-level
     `$INSTDIR\Scient.exe` launcher, atomic `current.json` release pointer
     pointing to `$INSTDIR\releases\app-<version>\`, fast
     `--scient-activate-update` activation with Uninstall `DisplayVersion`
     sync, safe rollback on repeated early launch crashes, and strict refusal to
     roll back across incompatible database migrations (`exit code 76` or
     `database-migration-version.json`).
   - `apps/desktop/src/scient/updatePreparation/WindowsUpdateStaging.ts` unpacks
     and Authenticode-verifies downloaded installers in the background, confirms
     release health on `reportReady`, and prunes obsolete releases while keeping
     running + previous.
   - `scripts/scient/windowsVersionedLayout.ts` and
     `apps/desktop/resources/installer.nsh` migrate legacy flat NSIS installs
     while preserving shortcuts, pins, file/URL associations, protected ACLs,
     uninstall cleanup, and standard NSIS fallback.
   - `apps/desktop/src/scient/updatePreparation/throttle.ts` and
     `BackgroundUpdatePreparation.ts` cooperatively throttle background staging
     on both macOS and Windows under low disk, active Compute, battery, thermal
     pressure, CPU saturation, or low memory, and defer startup work until
     warmup settles.

5. **Startup & shutdown latency optimizations (Workstream E)**
   - `apps/server/src/orchestration-v2/scient-fork/scientMigrationManifest.ts`
     and `scientMigrationFastCheck.ts` eliminate redundant `runScientMigrations`
     calls across `Sqlite.ts`, `AnalysisRunIndex.ts`, and
     `WorkspaceBindingStore.ts` via per-`SqlClient` memoization and exact
     zero-import ledger validation, falling back to full `scientMigrator.ts` on
     any pending, legacy, or invalid ledger. `Sqlite.ts` also writes
     `database-migration-version.json` whenever migrations execute.
   - `apps/desktop/src/backend/DesktopHomeOwner.ts` uses adaptive fast lock
     polling (`20ms -> 75ms -> 250ms`) so rapid restarts detect old-backend exit
     within <=20ms.
   - `apps/desktop/src/backend/DesktopBackendManager.ts` lowers HTTP readiness
     polling from 100ms to 35ms.
   - `apps/desktop/src/app/DesktopRestartTiming.ts` records `preparedForRestart`
     and `clickToAckMs` on restart receipts.

6. **Background-inactivity quiet auto-install & progressive rollout (Workstream F)**
   - `apps/desktop/src/scient/automaticUpdates/controller.ts` preserves Quit,
     `installAtLaunch`, and 30-minute computer idle paths while adding a 2-hour
     continuous Scient background-inactivity worker serialized via a shared
     admission mutex.
   - Server (`apps/server/src/scient/keepAwake/http.ts` & `restart.ts`) and
     desktop (`DesktopSshPasswordPrompts.hasPendingPrompt`, `ScientActivityTracker`)
     vetoes fail closed on active/queued work, Compute, terminals, remote/WhatsApp
     sessions, pending prompts, policy blocks, or unknown state. Commit-time
     rechecks abort cleanly if `activityGeneration` advances before handoff.
   - `apps/desktop/src/scient/automaticUpdates/rollout.ts` enforces deterministic
     per-install bucketing, per-platform enablement (Linux gated off until quiet
     fast activation is proven), `preparedForRestart` gating, and environment
     percentage / kill-switch overrides.

7. **Qualification harness & SLA verification (Workstream G)**
   - `scripts/qualify-desktop-update.mjs`,
     `scripts/qualify-desktop-update.test.mjs`, and
     `.github/workflows/desktop-update-qualification.yml` qualify prepared,
     large-profile, repeated-launch, stale-session, quit, recovery, and
     checksum scenarios against `QUALIFICATION_SLA_TARGETS`.
