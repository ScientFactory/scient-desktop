// SCIENT-OWNED: cross-OS reversible background update preparation controller (macOS & Windows).
// Unpacks, natively verifies, and stages downloaded updates in the background under resource
// throttling (battery, thermal, CPU, memory, active Compute, low disk) WITHOUT arming quit-install,
// overriding automaticUpdates=false, or blocking supersession.
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as Electron from "electron";

import * as HostProcess from "@t3tools/shared/HostProcess";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import { makeComponentLogger } from "../../app/DesktopObservability.ts";
import * as DesktopBackendPool from "../../backend/DesktopBackendPool.ts";
import * as DesktopLocalEnvironmentAuth from "../../backend/DesktopLocalEnvironmentAuth.ts";
import * as ElectronApp from "../../electron/ElectronApp.ts";
import * as ElectronPowerMonitor from "../../electron/ElectronPowerMonitor.ts";
import * as ElectronUpdater from "../../electron/ElectronUpdater.ts";
import * as DesktopUpdates from "../../updates/DesktopUpdates.ts";
import { readRunningWork } from "../quitGuard/quitGuard.ts";
import * as DesktopUpdateCoordinator from "../updateCoordination/DesktopUpdateCoordinator.ts";
import {
  mutateUpdateInstallSessionSync,
  transitionSessionStage,
} from "../updateCoordination/session.ts";
import {
  canFastSwapMacBundle,
  cleanupVerifiedMacBackup,
  clearStagedMacUpdates,
  macRollbackRecordPath,
  resolveMacRunningAppBundle,
  resolveMacUpdateHelperPath,
  spawnMacFastApplyHelper,
  stageMacUpdateReversibly,
  type MacStageReceipt,
} from "./MacUpdateStaging.ts";
import {
  confirmWindowsReleaseHealthAndPrune,
  parsePinnedPublisherNameFromAppUpdateYml,
  resolveWindowsSevenZipPath,
  resolveWindowsVersionedInstallDir,
  spawnWindowsFastActivator,
  stageWindowsUpdateReversibly,
  type WindowsStageReceipt,
} from "./WindowsUpdateStaging.ts";
import { pointShortcutsAtLauncher } from "./windowsShortcuts.ts";
import {
  evaluatePreparationThrottle,
  readFreeDiskBytes,
  sampleHostCpuAndMemory,
  type PreparationThrottleDecision,
  type PreparationThrottleReason,
} from "./throttle.ts";

const ESTIMATED_UNPACKED_BYTES = 750 * 1024 * 1024;
const MAX_THROTTLE_DEFERRALS = 6;
const { logInfo, logWarning } = makeComponentLogger("desktop-update-prep");

const ReadyRecordFileSchema = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.String,
    downloadedFile: Schema.optionalKey(Schema.String),
  }),
);
const decodeReadyRecordFile = Schema.decodeUnknownOption(ReadyRecordFileSchema);

export interface BackgroundPrepMetrics {
  readonly version: string;
  readonly platform: NodeJS.Platform;
  readonly durationMs: number;
  readonly throttledReasons: ReadonlyArray<PreparationThrottleReason>;
  readonly succeeded: boolean;
}

interface ActiveStageState {
  readonly key: string;
  readonly version: string;
  readonly generation: number;
  readonly fiber: Fiber.Fiber<void, never>;
}

export interface BackgroundUpdatePreparationOverrides {
  /** Allows integration tests to run the real controller without packaging. */
  readonly forceEnableInTests?: boolean;
  /** Allows deterministic throttle control in integration tests. */
  readonly readThrottleDecision?: (
    diskTargetPath: string,
  ) => Effect.Effect<PreparationThrottleDecision>;
  /** Allows deterministic staging hooks in integration tests. */
  readonly stageMac?: (input: {
    readonly version: string;
    readonly zipPath: string;
    readonly signal?: AbortSignal;
  }) => Promise<
    | { readonly ok: true; readonly receipt: MacStageReceipt }
    | { readonly ok: false; readonly error: string }
  >;
  readonly stageWindows?: typeof stageWindowsUpdateReversibly;
  /** Override sleep duration in throttle deferral tests. */
  readonly sleep?: (ms: number) => Effect.Effect<void>;
}

export class BackgroundUpdatePreparation extends Context.Service<
  BackgroundUpdatePreparation,
  {
    /** Starts watching downloaded updates and runs throttled reversible background staging. */
    readonly start: Effect.Effect<void, never, Scope.Scope>;
    /** Confirms health of the running release once and prunes verified backups / obsolete releases. */
    readonly confirmRunningVersionHealthy: Effect.Effect<void>;
    /** Last recorded preparation metrics for diagnostics & qualification receipts. */
    readonly lastMetrics: Effect.Effect<BackgroundPrepMetrics | null>;
  }
>()("@t3tools/desktop/scient/updatePreparation/BackgroundUpdatePreparation") {}

// The ordinary quit guard vetoes an active install. Only the updater can authorize
// this exit, after a native helper has accepted the handoff.
export const authorizedUpdaterQuit = (app: ElectronApp.ElectronApp["Service"]) =>
  (app.emitBeforeQuitForUpdate ?? Effect.void).pipe(Effect.andThen(app.quit));

export const makeBackgroundUpdatePreparation = Effect.fn("BackgroundUpdatePreparation.make")(
  function* (overrides?: BackgroundUpdatePreparationOverrides) {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const powerMonitor = yield* ElectronPowerMonitor.ElectronPowerMonitor;
    const updates = yield* DesktopUpdates.DesktopUpdates;
    const electronUpdater = yield* ElectronUpdater.ElectronUpdater;
    const electronApp = yield* ElectronApp.ElectronApp;
    const fileSystem = yield* FileSystem.FileSystem;
    const coordinator = yield* Effect.serviceOption(
      DesktopUpdateCoordinator.DesktopUpdateCoordinator,
    );
    const execPath = yield* HostProcess.ExecutablePath;
    const hostEnv = yield* HostProcess.Environment;
    const runningWorkContext = yield* Effect.context<
      | DesktopBackendPool.DesktopBackendPool
      | DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth
      | HttpClient.HttpClient
    >();
    const runFork = Effect.runForkWith(yield* Effect.context<never>());

    const stagedWindowsRef = yield* Ref.make<WindowsStageReceipt | null>(null);
    let currentStagedWindows: WindowsStageReceipt | null = null;
    const setStagedWindows = (receipt: WindowsStageReceipt | null) =>
      Effect.sync(() => {
        currentStagedWindows = receipt;
      }).pipe(Effect.andThen(Ref.set(stagedWindowsRef, receipt)));

    const activeStageRef = yield* Ref.make<ActiveStageState | null>(null);
    const settledStageKeyRef = yield* Ref.make<string | null>(null);
    const generationRef = yield* Ref.make(0);
    const healthConfirmedRef = yield* Ref.make(false);
    const lastMetricsRef = yield* Ref.make<BackgroundPrepMetrics | null>(null);

    const defaultSessionPath = Option.isSome(coordinator)
      ? coordinator.value.sessionPath
      : environment.path.join(environment.baseDir, "runtime", "desktop-update-session.json");

    const recordHelperPidSync = (helperPid: number, relaunch: boolean) => {
      // oxlint-disable-next-line effecttsgo/global-date -- synchronous pre-exit session handoff
      const nowMs = Date.now();
      mutateUpdateInstallSessionSync(defaultSessionPath, (current) => {
        if (current === null) return null;
        return transitionSessionStage(current, "installing", nowMs, {
          helperPid,
          ...(relaunch ? {} : { reopenAfterInstall: false, visibleProgress: false }),
        });
      });
    };

    if (
      environment.isPackaged &&
      (environment.platform === "win32" || environment.platform === "darwin")
    ) {
      ElectronUpdater.configureFallbackProgressLauncher((version, installerWillRelaunch) => {
        const session = mutateUpdateInstallSessionSync(defaultSessionPath, (current) =>
          current?.targetVersion === version ? { ...current, installerWillRelaunch } : current,
        );
        if (session?.targetVersion === version) {
          // A quit can turn into an explicit reopen even after the installer has been launched.
          DesktopUpdateCoordinator.ensureDetachedNativeProgress({
            platform: environment.platform,
            isPackaged: environment.isPackaged,
            resourcesPath: environment.resourcesPath,
            execPath,
            envInstallDir: hostEnv.SCIENT_INSTALL_DIR,
            logDir: environment.logDir,
            sessionPath: defaultSessionPath,
            session,
            ownerWasShowingProgress: false,
          });
        }
      });
    }

    // Wire macOS & Windows fast activators + fallback native progress cleanly into ElectronUpdater.
    if (environment.platform === "darwin" && environment.isPackaged) {
      const helperPath = resolveMacUpdateHelperPath(environment.resourcesPath);
      const targetAppPath = resolveMacRunningAppBundle(execPath);
      const rollbackPath = macRollbackRecordPath(environment.baseDir);

      ElectronUpdater.configureMacFastActivator({
        canActivate: (staged) =>
          canFastSwapMacBundle({
            helperPath,
            targetAppPath,
            stagedAppPath: staged.stagedAppPath,
          }),
        activate: (staged, relaunch) => {
          if (!targetAppPath) return false;
          const helperPid = spawnMacFastApplyHelper({
            helperPath,
            sessionPath: defaultSessionPath,
            targetAppPath,
            stagedAppPath: staged.stagedAppPath,
            expectedVersion: staged.version,
            oldPid: process.pid,
            rollbackRecordPath: rollbackPath,
            logDir: environment.logDir,
          });
          if (helperPid === undefined) return false;
          recordHelperPidSync(helperPid, relaunch);
          runFork(authorizedUpdaterQuit(electronApp));
          return true;
        },
      });
    } else if (environment.platform === "win32" && environment.isPackaged) {
      const installDir = resolveWindowsVersionedInstallDir({
        execPath,
        envInstallDir: hostEnv.SCIENT_INSTALL_DIR,
      });
      if (installDir !== null) {
        ElectronUpdater.configureWindowsFastActivator({
          canActivate: (version) =>
            currentStagedWindows !== null && currentStagedWindows.version === version,
          activate: (version, isForceRunAfter) => {
            if (currentStagedWindows === null || currentStagedWindows.version !== version) {
              return false;
            }
            const helperPid = spawnWindowsFastActivator({
              installDir,
              sessionPath: defaultSessionPath,
              targetVersion: version,
              oldPid: process.pid,
              stateDir: environment.stateDir,
              logDir: environment.logDir,
            });
            if (helperPid === undefined) return false;
            recordHelperPidSync(helperPid, isForceRunAfter);
            pointShortcutsAtLauncher({
              installDir,
              appDataDirectory: environment.appDataDirectory,
              appName: Electron.app.getName(),
              shell: Electron.shell,
            });
            runFork(authorizedUpdaterQuit(electronApp));
            return true;
          },
        });
      }
    }

    const readThrottleDecision = (diskTargetPath: string) => {
      if (overrides?.readThrottleDecision) {
        return overrides.readThrottleDecision(diskTargetPath);
      }
      return Effect.gen(function* () {
        const onBatteryPower = yield* powerMonitor.isOnBatteryPower.pipe(
          Effect.orElseSucceed(() => false),
        );
        const thermalState = yield* powerMonitor.getCurrentThermalState.pipe(
          Effect.orElseSucceed(() => "unknown" as const),
        );
        const { cpuLoadRatio, freeMemoryBytes, totalMemoryBytes } = sampleHostCpuAndMemory();
        const freeDiskBytes = yield* Effect.promise(() => readFreeDiskBytes(diskTargetPath));
        // Fail closed on unknown active work (`null`) so staging never runs over unreadable state.
        const runningWork = yield* readRunningWork.pipe(
          Effect.provide(runningWorkContext),
          Effect.orElseSucceed(() => null),
        );
        return evaluatePreparationThrottle({
          onBatteryPower,
          thermalState,
          cpuLoadRatio,
          freeMemoryBytes,
          totalMemoryBytes,
          freeDiskBytes,
          estimatedPayloadBytes: ESTIMATED_UNPACKED_BYTES,
          activeComputeCount: runningWork,
        });
      });
    };

    const sleepMs = (ms: number) =>
      overrides?.sleep ? overrides.sleep(ms) : Effect.sleep(Duration.millis(ms));

    const cancelInFlight = Effect.fn("desktop.updatePrep.cancelInFlight")(function* (options?: {
      readonly clearPreparedFlag?: boolean;
    }) {
      const nextGen = yield* Ref.updateAndGet(generationRef, (g) => g + 1);
      yield* Ref.set(settledStageKeyRef, null);
      const active = yield* Ref.getAndSet(activeStageRef, null);
      if (active !== null) {
        yield* Fiber.interrupt(active.fiber).pipe(Effect.ignore);
      }
      const hadStagedMac =
        electronUpdater.stagedMacVersion !== undefined
          ? (yield* electronUpdater.stagedMacVersion) !== null
          : false;
      if (hadStagedMac && electronUpdater.clearStagedMacRelease) {
        yield* electronUpdater.clearStagedMacRelease;
      }
      const hadStagedWindows = (yield* Ref.get(stagedWindowsRef)) !== null;
      if (hadStagedWindows) {
        yield* setStagedWindows(null);
      }
      if (options?.clearPreparedFlag) {
        const current = yield* updates.getState;
        if (current.preparedForRestart === true) {
          yield* updates.setPreparedForRestart(null);
        }
      }
      return nextGen;
    });

    const isCurrentGeneration = (generation: number) =>
      Ref.get(generationRef).pipe(Effect.map((current) => current === generation));

    const resolveDownloadedFile = Effect.fn("desktop.updatePrep.resolveDownloadedFile")(function* (
      version: string,
    ) {
      if (updates.downloadedFileFor) {
        const direct = yield* updates.downloadedFileFor(version);
        if (direct !== null) return direct;
      }
      const readyPath = environment.path.join(
        environment.baseDir,
        "runtime",
        DesktopUpdates.DESKTOP_UPDATE_READY_RECORD_FILE,
      );
      return yield* fileSystem.readFileString(readyPath).pipe(
        Effect.map((raw) => {
          const decoded = decodeReadyRecordFile(raw);
          return Option.isSome(decoded) &&
            decoded.value.version === version &&
            decoded.value.downloadedFile !== undefined
            ? decoded.value.downloadedFile
            : null;
        }),
        Effect.orElseSucceed(() => null),
      );
    });

    const prepareVersion = Effect.fn("desktop.updatePrep.prepareVersion")(function* (
      version: string,
      downloadedFile: string,
      stageKey: string,
      generation: number,
    ) {
      const throttledReasons: PreparationThrottleReason[] = [];
      const startedAt = yield* Clock.currentTimeMillis;

      const targetDiskPath =
        environment.platform === "win32"
          ? (resolveWindowsVersionedInstallDir({
              execPath,
              envInstallDir: hostEnv.SCIENT_INSTALL_DIR,
            }) ?? environment.baseDir)
          : environment.baseDir;

      // Cooperatively defer while host is under pressure; NEVER fall through when still throttled.
      let allowed = false;
      for (let attempt = 0; attempt < MAX_THROTTLE_DEFERRALS; attempt++) {
        if (!(yield* isCurrentGeneration(generation))) return;
        const decision = yield* readThrottleDecision(targetDiskPath);
        if (decision.allowed) {
          allowed = true;
          break;
        }
        throttledReasons.push(decision.reason);
        yield* logInfo("deferring background update preparation due to host resource pressure", {
          version,
          reason: decision.reason,
          retryAfterMs: decision.retryAfterMs,
          attempt: attempt + 1,
        });
        if (decision.reason === "low-disk") {
          break;
        }
        yield* sleepMs(decision.retryAfterMs);
        if (!(yield* isCurrentGeneration(generation))) return;
        const latest = yield* updates.getState;
        if (latest.status !== "downloaded" || latest.downloadedVersion !== version) return;
      }

      if (!allowed && throttledReasons[throttledReasons.length - 1] !== "low-disk") {
        if (!(yield* isCurrentGeneration(generation))) return;
        const finalDecision = yield* readThrottleDecision(targetDiskPath);
        if (finalDecision.allowed) {
          allowed = true;
        } else {
          throttledReasons.push(finalDecision.reason);
        }
      }

      if (!allowed) {
        const now = yield* Clock.currentTimeMillis;
        yield* Ref.set(lastMetricsRef, {
          version,
          platform: environment.platform,
          durationMs: Math.max(0, now - startedAt),
          throttledReasons,
          succeeded: false,
        });
        yield* logInfo("waiting for resources before retrying background update preparation", {
          version,
          throttledReasons,
        });
        // Keep one cancellable worker per download. Recheck at low frequency even if the
        // updater never republishes the same downloaded state (e.g. after plugging in).
        while (!allowed) {
          yield* Effect.sleep("10 minutes");
          if (!(yield* isCurrentGeneration(generation))) return;
          const latest = yield* updates.getState;
          if (
            latest.status !== "downloaded" ||
            latest.downloadedVersion !== version ||
            latest.preparedForRestart
          )
            return;
          allowed = (yield* readThrottleDecision(targetDiskPath)).allowed;
        }
      }

      if (!(yield* isCurrentGeneration(generation))) return;

      if (environment.platform === "darwin") {
        const helperPath = resolveMacUpdateHelperPath(environment.resourcesPath);
        const referenceAppPath = resolveMacRunningAppBundle(execPath);
        const result = yield* Effect.promise((signal) =>
          overrides?.stageMac
            ? overrides.stageMac({ version, zipPath: downloadedFile, signal })
            : stageMacUpdateReversibly({
                helperPath,
                baseDir: environment.baseDir,
                version,
                zipPath: downloadedFile,
                referenceAppPath,
                priority: "background",
                signal,
              }),
        );
        if (!(yield* isCurrentGeneration(generation))) {
          if (result.ok) {
            yield* Effect.promise(() => clearStagedMacUpdates(environment.baseDir)).pipe(
              Effect.ignore,
            );
          }
          return;
        }
        const durationMs = Math.max(0, (yield* Clock.currentTimeMillis) - startedAt);
        yield* Ref.set(lastMetricsRef, {
          version,
          platform: environment.platform,
          durationMs,
          throttledReasons,
          succeeded: result.ok,
        });
        if (!result.ok) {
          yield* logWarning("macOS reversible background staging deferred to consented fallback", {
            version,
            error: result.error,
            durationMs,
          });
          return;
        }
        const latest = yield* updates.getState;
        if (
          !(yield* isCurrentGeneration(generation)) ||
          latest.status !== "downloaded" ||
          latest.downloadedVersion !== version
        ) {
          yield* Effect.promise(() => clearStagedMacUpdates(environment.baseDir)).pipe(
            Effect.ignore,
          );
          return;
        }
        if (electronUpdater.recordStagedMacRelease) {
          const recorded = yield* electronUpdater.recordStagedMacRelease({
            version: result.receipt.version,
            stagedAppPath: result.receipt.stagedAppPath,
            zipPath: result.receipt.zipPath,
            verifiedAtMs: result.receipt.verifiedAtMs,
          });
          if (!recorded) return;
        }
        yield* Ref.set(settledStageKeyRef, stageKey);
        yield* updates.setPreparedForRestart(version);
        yield* logInfo("macOS update reversibly staged and verified for fast activation", {
          version,
          durationMs,
          throttledEvents: throttledReasons.length,
        });
        return;
      }

      if (environment.platform === "win32") {
        const installDir = resolveWindowsVersionedInstallDir({
          execPath,
          envInstallDir: hostEnv.SCIENT_INSTALL_DIR,
        });
        if (installDir === null) {
          // Legacy flat NSIS install: will migrate to versioned layout via standard NSIS installer.
          return;
        }
        const sevenZipPath = resolveWindowsSevenZipPath(environment.resourcesPath);
        const pinnedPublisherName = yield* fileSystem
          .readFileString(environment.appUpdateYmlPath)
          .pipe(
            Effect.map(parsePinnedPublisherNameFromAppUpdateYml),
            Effect.orElseSucceed(() => null),
          );
        const requireServerAsar = yield* fileSystem
          .exists(environment.path.join(environment.resourcesPath, "server.asar"))
          .pipe(Effect.orElseSucceed(() => false));
        const result = yield* Effect.promise((signal) =>
          (overrides?.stageWindows ?? stageWindowsUpdateReversibly)({
            installDir,
            version,
            installerPath: downloadedFile,
            processArch: environment.processArch,
            sevenZipPath,
            pinnedPublisherName,
            requireServerAsar,
            signal,
          }),
        );
        if (!(yield* isCurrentGeneration(generation))) return;
        const durationMs = Math.max(0, (yield* Clock.currentTimeMillis) - startedAt);
        yield* Ref.set(lastMetricsRef, {
          version,
          platform: environment.platform,
          durationMs,
          throttledReasons,
          succeeded: result.ok,
        });
        if (!result.ok) {
          yield* logWarning("Windows background staging deferred to NSIS fallback installer", {
            version,
            error: result.error,
            durationMs,
          });
          return;
        }
        const latest = yield* updates.getState;
        if (
          !(yield* isCurrentGeneration(generation)) ||
          latest.status !== "downloaded" ||
          latest.downloadedVersion !== version
        ) {
          return;
        }
        yield* setStagedWindows(result.receipt);
        yield* Ref.set(settledStageKeyRef, stageKey);
        yield* updates.setPreparedForRestart(version);
        yield* logInfo("Windows update unpacked and verified for fast pointer activation", {
          version,
          durationMs,
          throttledEvents: throttledReasons.length,
        });
      }
    });

    return BackgroundUpdatePreparation.of({
      start: Effect.gen(function* () {
        if (!environment.isPackaged && !overrides?.forceEnableInTests) return;
        if (environment.platform !== "darwin" && environment.platform !== "win32") return;
        const scope = yield* Effect.scope;
        const { latest, changes } = yield* updates.subscribe;

        const handleState = Effect.fn("desktop.updatePrep.handleState")(function* (
          state: typeof latest,
        ) {
          // Never interrupt or clear a staged release once installation preparation has started.
          if (state.status === "preparing") return;

          if (state.status !== "downloaded" || state.downloadedVersion === null) {
            if (
              state.status === "available" ||
              state.status === "downloading" ||
              state.status === "up-to-date" ||
              state.status === "idle" ||
              state.status === "error"
            ) {
              const active = yield* Ref.get(activeStageRef);
              const hadStagedWindows = (yield* Ref.get(stagedWindowsRef)) !== null;
              const hadStagedMac =
                electronUpdater.stagedMacVersion !== undefined
                  ? (yield* electronUpdater.stagedMacVersion) !== null
                  : false;
              if (
                active !== null ||
                hadStagedWindows ||
                hadStagedMac ||
                state.preparedForRestart === true
              ) {
                yield* cancelInFlight({ clearPreparedFlag: state.preparedForRestart === true });
              }
            }
            return;
          }

          const version = state.downloadedVersion;
          if (state.preparedForRestart === true) return;
          const downloadedFile = yield* resolveDownloadedFile(version);
          if (downloadedFile === null) return;

          const stageKey = `${version}\0${downloadedFile}`;
          const active = yield* Ref.get(activeStageRef);
          if (active !== null && active.key === stageKey) {
            // Identical downloaded state republished while staging is already in progress.
            return;
          }
          const settled = yield* Ref.get(settledStageKeyRef);
          if (settled === stageKey) {
            return;
          }

          // Supersede any older in-flight or previously staged release cleanly.
          const generation = yield* cancelInFlight({ clearPreparedFlag: false });
          yield* Ref.set(settledStageKeyRef, stageKey);
          const fiber = yield* prepareVersion(version, downloadedFile, stageKey, generation).pipe(
            Effect.catchCause((cause) =>
              logWarning("background update preparation terminated unexpectedly", {
                version,
                cause: String(cause),
              }),
            ),
            Effect.ensuring(
              Ref.update(activeStageRef, (current) =>
                current?.generation === generation ? null : current,
              ),
            ),
            Effect.forkIn(scope),
          );
          yield* Ref.set(activeStageRef, { key: stageKey, version, generation, fiber });
        });

        yield* Stream.concat(Stream.make(latest), changes).pipe(
          Stream.runForEach(handleState),
          Effect.forkScoped,
        );
      }),
      confirmRunningVersionHealthy: Effect.gen(function* () {
        const alreadyConfirmed = yield* Ref.getAndSet(healthConfirmedRef, true);
        if (alreadyConfirmed) return;
        const active = yield* Ref.get(activeStageRef);
        const stagedWin = yield* Ref.get(stagedWindowsRef);
        if (environment.platform === "darwin") {
          yield* Effect.promise(() =>
            cleanupVerifiedMacBackup(environment.baseDir, environment.appVersion),
          ).pipe(Effect.ignore);
        } else if (environment.platform === "win32") {
          const installDir = resolveWindowsVersionedInstallDir({
            execPath,
            envInstallDir: hostEnv.SCIENT_INSTALL_DIR,
          });
          if (installDir !== null) {
            const preserveVersions = new Set<string>();
            if (active !== null) preserveVersions.add(active.version);
            if (stagedWin !== null) preserveVersions.add(stagedWin.version);
            yield* Effect.promise(() =>
              confirmWindowsReleaseHealthAndPrune({
                installDir,
                runningVersion: environment.appVersion,
                preserveVersions,
                skipStagingCleanup: active !== null,
              }),
            ).pipe(Effect.ignore);
          }
        }
      }),
      lastMetrics: Ref.get(lastMetricsRef),
    });
  },
);

export const layer = Layer.effect(BackgroundUpdatePreparation, makeBackgroundUpdatePreparation());
