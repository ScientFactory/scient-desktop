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
  canFastSwapMacBundle,
  cleanupVerifiedMacBackup,
  clearStagedMacUpdates,
  macRollbackRecordPath,
  resolveMacRunningAppBundle,
  resolveMacUpdateHelperPath,
  spawnMacFastApplyHelper,
  stageMacUpdateReversibly,
} from "./MacUpdateStaging.ts";
import {
  confirmWindowsReleaseHealthAndPrune,
  resolveWindowsVersionedInstallDir,
  spawnWindowsFastActivator,
  stageWindowsUpdateReversibly,
  type WindowsStageReceipt,
} from "./WindowsUpdateStaging.ts";
import {
  evaluatePreparationThrottle,
  readFreeDiskBytes,
  sampleHostCpuAndMemory,
  type PreparationThrottleReason,
} from "./throttle.ts";

const ESTIMATED_UNPACKED_BYTES = 750 * 1024 * 1024;
const { logInfo, logWarning } = makeComponentLogger("desktop-update-prep");

const ReadyRecordFileSchema = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.String,
    downloadedFile: Schema.optionalKey(Schema.String),
  }),
);
const decodeReadyRecordFile = Schema.decodeUnknownOption(ReadyRecordFileSchema);

interface BackgroundPrepMetrics {
  readonly version: string;
  readonly platform: NodeJS.Platform;
  readonly durationMs: number;
  readonly throttledReasons: ReadonlyArray<PreparationThrottleReason>;
  readonly succeeded: boolean;
}

export class BackgroundUpdatePreparation extends Context.Service<
  BackgroundUpdatePreparation,
  {
    /** Starts watching downloaded updates and runs throttled reversible background staging. */
    readonly start: Effect.Effect<void, never, Scope.Scope>;
    /** Confirms health of the running release and cleans up verified backups / obsolete releases. */
    readonly confirmRunningVersionHealthy: Effect.Effect<void>;
    /** Returns the verified staged Windows receipt for `version`, if fast activation is ready. */
    readonly getStagedWindowsReceipt: (
      version: string,
    ) => Effect.Effect<WindowsStageReceipt | null>;
    /** Spawns fast Windows pointer activation for a verified staged release. */
    readonly activateStagedWindows: (version: string) => Effect.Effect<boolean>;
    /** Last recorded preparation metrics for diagnostics & qualification receipts. */
    readonly lastMetrics: Effect.Effect<BackgroundPrepMetrics | null>;
  }
>()("@t3tools/desktop/scient/updatePreparation/BackgroundUpdatePreparation") {}

const make = Effect.gen(function* () {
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
  const activeFiberRef = yield* Ref.make<Fiber.Fiber<void, never> | null>(null);
  const lastMetricsRef = yield* Ref.make<BackgroundPrepMetrics | null>(null);

  // Wire macOS & Windows fast activators cleanly into ElectronUpdater without circular layers.
  const defaultSessionPath = Option.isSome(coordinator)
    ? coordinator.value.sessionPath
    : environment.path.join(environment.baseDir, "runtime", "desktop-update-session.json");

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
        if (!targetAppPath) return;
        const helperPid = spawnMacFastApplyHelper({
          helperPath,
          sessionPath: defaultSessionPath,
          targetAppPath,
          stagedAppPath: staged.stagedAppPath,
          expectedVersion: staged.version,
          oldPid: process.pid,
          rollbackRecordPath: rollbackPath,
        });
        if (helperPid !== undefined && Option.isSome(coordinator)) {
          runFork(
            coordinator.value
              .updateStage("installing", {
                helperPid,
                ...(relaunch ? {} : { reopenAfterInstall: false, visibleProgress: false }),
              })
              .pipe(Effect.ignore),
          );
        }
        // Exit old process cleanly so the detached helper's kqueue wakes immediately (<1ms).
        runFork(electronApp.quit.pipe(Effect.ignore));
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
          });
          if (helperPid === undefined) return false;
          if (Option.isSome(coordinator)) {
            runFork(
              coordinator.value
                .updateStage("installing", {
                  helperPid,
                  ...(isForceRunAfter ? {} : { reopenAfterInstall: false, visibleProgress: false }),
                })
                .pipe(Effect.ignore),
            );
          }
          runFork(electronApp.quit.pipe(Effect.ignore));
          return true;
        },
      });
    }
  }

  const readThrottleDecision = Effect.fn("desktop.updatePrep.readThrottle")(function* (
    diskTargetPath: string,
  ) {
    const onBatteryPower = yield* powerMonitor.isOnBatteryPower.pipe(
      Effect.orElseSucceed(() => false),
    );
    const thermalState = yield* powerMonitor.getCurrentThermalState.pipe(
      Effect.orElseSucceed(() => "unknown" as const),
    );
    const { cpuLoadRatio, freeMemoryBytes, totalMemoryBytes } = sampleHostCpuAndMemory();
    const freeDiskBytes = yield* Effect.promise(() => readFreeDiskBytes(diskTargetPath));
    // Active Compute/agent work count (unknown treated conservatively as 0 here; auto-install
    // vetoes separately fail closed on unknown).
    const runningWork = yield* readRunningWork.pipe(
      Effect.provide(runningWorkContext),
      Effect.orElseSucceed(() => 0),
    );
    return evaluatePreparationThrottle({
      onBatteryPower,
      thermalState,
      cpuLoadRatio,
      freeMemoryBytes,
      totalMemoryBytes,
      freeDiskBytes,
      estimatedPayloadBytes: ESTIMATED_UNPACKED_BYTES,
      activeComputeCount: runningWork ?? 0,
    });
  });

  const cancelInFlight = Effect.gen(function* () {
    const fiber = yield* Ref.getAndSet(activeFiberRef, null);
    if (fiber) yield* Fiber.interrupt(fiber).pipe(Effect.ignore);
    if (electronUpdater.clearStagedMacRelease) {
      yield* electronUpdater.clearStagedMacRelease;
    }
    yield* setStagedWindows(null);
    yield* updates.setPreparedForRestart(null);
  });

  const prepareVersion = Effect.fn("desktop.updatePrep.prepareVersion")(function* (
    version: string,
    downloadedFile: string,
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

    // Cooperatively wait out battery/thermal/CPU/memory/Compute/disk pressure without blocking updates.
    for (let attempt = 0; attempt < 6; attempt++) {
      const decision = yield* readThrottleDecision(targetDiskPath);
      if (decision.allowed) break;
      throttledReasons.push(decision.reason);
      yield* logInfo("deferring background update preparation due to host resource pressure", {
        version,
        reason: decision.reason,
        retryAfterMs: decision.retryAfterMs,
      });
      if (decision.reason === "low-disk") {
        const now = yield* Clock.currentTimeMillis;
        yield* Ref.set(lastMetricsRef, {
          version,
          platform: environment.platform,
          durationMs: Math.max(0, now - startedAt),
          throttledReasons,
          succeeded: false,
        });
        return;
      }
      yield* Effect.sleep(Duration.millis(decision.retryAfterMs));
      const latest = yield* updates.getState;
      if (latest.status !== "downloaded" || latest.downloadedVersion !== version) return;
    }

    if (environment.platform === "darwin") {
      const helperPath = resolveMacUpdateHelperPath(environment.resourcesPath);
      const referenceAppPath = resolveMacRunningAppBundle(execPath);
      const result = yield* Effect.promise((signal) =>
        stageMacUpdateReversibly({
          helperPath,
          baseDir: environment.baseDir,
          version,
          zipPath: downloadedFile,
          referenceAppPath,
          priority: "background",
          signal,
        }),
      );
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
      if (latest.status !== "downloaded" || latest.downloadedVersion !== version) {
        yield* Effect.promise(() => clearStagedMacUpdates(environment.baseDir));
        return;
      }
      if (electronUpdater.recordStagedMacRelease) {
        yield* electronUpdater.recordStagedMacRelease({
          version: result.receipt.version,
          stagedAppPath: result.receipt.stagedAppPath,
          zipPath: result.receipt.zipPath,
          verifiedAtMs: result.receipt.verifiedAtMs,
        });
      }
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
      const sevenZipPath = environment.path.join(environment.resourcesPath, "7za.exe");
      const result = yield* Effect.promise((signal) =>
        stageWindowsUpdateReversibly({
          installDir,
          version,
          installerPath: downloadedFile,
          sevenZipPath,
          pinnedPublisherName: null,
          signal,
        }),
      );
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
      if (latest.status !== "downloaded" || latest.downloadedVersion !== version) return;
      yield* setStagedWindows(result.receipt);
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
      if (!environment.isPackaged) return;
      if (environment.platform !== "darwin" && environment.platform !== "win32") return;
      const scope = yield* Effect.scope;
      const { latest, changes } = yield* updates.subscribe;

      const handleState = Effect.fn("desktop.updatePrep.handleState")(function* (
        state: typeof latest,
      ) {
        if (state.status !== "downloaded" || state.downloadedVersion === null) {
          if (
            state.status === "available" ||
            state.status === "downloading" ||
            state.status === "up-to-date"
          ) {
            yield* cancelInFlight;
          }
          return;
        }
        const version = state.downloadedVersion;
        if (state.preparedForRestart) return;
        const readyPath = environment.path.join(
          environment.baseDir,
          "runtime",
          DesktopUpdates.DESKTOP_UPDATE_READY_RECORD_FILE,
        );
        const downloadedFile = yield* fileSystem.readFileString(readyPath).pipe(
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
        if (downloadedFile === null) return;
        yield* cancelInFlight;
        const fiber = yield* prepareVersion(version, downloadedFile).pipe(
          Effect.catchCause((cause) =>
            logWarning("background update preparation terminated unexpectedly", {
              version,
              cause: String(cause),
            }),
          ),
          Effect.forkIn(scope),
        );
        yield* Ref.set(activeFiberRef, fiber);
      });

      yield* Stream.concat(Stream.make(latest), changes).pipe(
        Stream.runForEach(handleState),
        Effect.forkScoped,
      );
    }),
    confirmRunningVersionHealthy: Effect.gen(function* () {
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
          yield* Effect.promise(() =>
            confirmWindowsReleaseHealthAndPrune({
              installDir,
              runningVersion: environment.appVersion,
            }),
          ).pipe(Effect.ignore);
        }
      }
    }),
    getStagedWindowsReceipt: Effect.fn("BackgroundUpdatePreparation.getStagedWindowsReceipt")(
      function* (version) {
        const receipt = yield* Ref.get(stagedWindowsRef);
        return receipt !== null && receipt.version === version ? receipt : null;
      },
    ),
    activateStagedWindows: Effect.fn("BackgroundUpdatePreparation.activateStagedWindows")(
      function* (version) {
        if (environment.platform !== "win32") return false;
        const receipt = yield* Ref.get(stagedWindowsRef);
        if (receipt === null || receipt.version !== version) return false;
        const installDir = resolveWindowsVersionedInstallDir({
          execPath,
          envInstallDir: hostEnv.SCIENT_INSTALL_DIR,
        });
        if (installDir === null) return false;
        const sessionPath = Option.isSome(coordinator)
          ? coordinator.value.sessionPath
          : environment.path.join(environment.baseDir, "runtime", "desktop-update-session.json");
        const helperPid = spawnWindowsFastActivator({
          installDir,
          sessionPath,
          targetVersion: version,
          oldPid: process.pid,
        });
        if (helperPid === undefined) return false;
        if (Option.isSome(coordinator)) {
          yield* coordinator.value.updateStage("installing", { helperPid });
        }
        yield* electronApp.quit;
        return true;
      },
    ),
    lastMetrics: Ref.get(lastMetricsRef),
  });
});

export const layer = Layer.effect(BackgroundUpdatePreparation, make);
