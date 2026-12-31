// SCIENT-OWNED: Assembled integration regression tests exercising the real updater wiring
// (BackgroundUpdatePreparation + DesktopUpdates + DesktopLifecycle + controller + DesktopClerk +
// DesktopUpdateCoordinator + session + restartReadiness + DesktopRestartTiming).
// oxlint-disable effecttsgo/node-builtin-import -- Verifies real disk session locking and temp artifacts.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as DesktopClerk from "../../app/DesktopClerk.ts";
import * as DesktopConfig from "../../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as DesktopLifecycle from "../../app/DesktopLifecycle.ts";
import * as DesktopPreReadyPlatform from "../../app/DesktopPreReadyPlatform.ts";
import {
  DesktopRestartTiming,
  makeRestartTiming,
  type RestartTimingEvent,
} from "../../app/DesktopRestartTiming.ts";
import * as DesktopShutdown from "../../app/DesktopShutdown.ts";
import * as DesktopLocalEnvironmentAuth from "../../backend/DesktopLocalEnvironmentAuth.ts";
import * as ElectronApp from "../../electron/ElectronApp.ts";
import * as ElectronPowerMonitor from "../../electron/ElectronPowerMonitor.ts";
import * as ElectronShell from "../../electron/ElectronShell.ts";
import * as ElectronTheme from "../../electron/ElectronTheme.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import { reportReady } from "../../ipc/methods/restartReadiness.ts";
import * as DesktopUpdates from "../../updates/DesktopUpdates.ts";
import { makeHarness } from "../../updates/updatesTestHarness.ts";
import * as DesktopWindow from "../../window/DesktopWindow.ts";
import { startAutomaticUpdates } from "../automaticUpdates/controller.ts";
import * as DesktopBackgroundDefault from "../backgroundRunning/DesktopBackgroundDefault.ts";
import {
  authorizedUpdaterQuit,
  BackgroundUpdatePreparation,
  makeBackgroundUpdatePreparation,
} from "../updatePreparation/BackgroundUpdatePreparation.ts";
import { evaluatePreparationThrottle } from "../updatePreparation/throttle.ts";
import * as DesktopUpdateCoordinator from "./DesktopUpdateCoordinator.ts";
import {
  appendPendingActivation,
  DESKTOP_UPDATE_SESSION_TTL_MS,
  evaluateSessionLiveness,
  readUpdateInstallSessionSync,
  sessionFilePath,
  transitionSessionStage,
  writeUpdateInstallSessionSync,
  type PendingUpdateActivation,
  type UpdateInstallSession,
} from "./session.ts";

const FIXED_EPOCH_MS = 1_750_000_000_000;

function layerElectronApp(overrides: Partial<ElectronApp.ElectronApp["Service"]> = {}) {
  return Layer.succeed(ElectronApp.ElectronApp, {
    metadata: Effect.die("unexpected metadata read"),
    systemLocale: Effect.succeed("en-US"),
    preferredSystemLanguages: Effect.succeed(["en-US"]),
    whenReady: Effect.void,
    requestSingleInstanceLock: () => Effect.succeed(true),
    releaseSingleInstanceLock: Effect.void,
    emitBeforeQuitForUpdate: Effect.void,
    quit: Effect.void,
    exit: () => Effect.void,
    relaunch: () => Effect.void,
    setPath: () => Effect.void,
    setName: () => Effect.void,
    setAboutPanelOptions: () => Effect.void,
    setAppUserModelId: () => Effect.void,
    getAppMetrics: Effect.succeed([]),
    setDockIcon: () => Effect.void,
    appendCommandLineSwitch: () => Effect.void,
    onBeforeQuitForUpdate: () => Effect.void,
    removeCommandLineSwitch: () => Effect.void,
    on: () => Effect.void,
    ...overrides,
  } satisfies ElectronApp.ElectronApp["Service"]);
}

const layerElectronTheme = Layer.succeed(ElectronTheme.ElectronTheme, {
  shouldUseDarkColors: Effect.succeed(true),
  setSource: () => Effect.void,
  onUpdated: () => Effect.void,
} satisfies ElectronTheme.ElectronTheme["Service"]);

const layerElectronShell = Layer.succeed(ElectronShell.ElectronShell, {
  openExternal: () => Effect.succeed(true),
  openSystemSettings: () => Effect.succeed(true),
  copyText: () => Effect.void,
  copyPng: () => Effect.succeed(true),
  showItemInFolder: () => Effect.void,
} satisfies ElectronShell.ElectronShell["Service"]);

const layerElectronPowerMonitor = Layer.succeed(ElectronPowerMonitor.ElectronPowerMonitor, {
  onSimpleEvent: () => Effect.void,
  onThermalStateChange: () => Effect.void,
  onSpeedLimitChange: () => Effect.void,
  getSystemIdleTime: Effect.succeed(0),
  getSystemIdleState: () => Effect.succeed("active"),
  isOnBatteryPower: Effect.succeed(false),
  getCurrentThermalState: Effect.succeed("nominal"),
} satisfies ElectronPowerMonitor.ElectronPowerMonitor["Service"]);

const layerDesktopWindowHeadless = Layer.succeed(DesktopWindow.DesktopWindow, {
  createMain: Effect.void as never,
  ensureMain: Effect.void as never,
  revealOrCreateMain: Effect.void as never,
  activate: Effect.void,
  createMainIfBackendReady: Effect.void,
  showConnectingSplash: Effect.void,
  handleBackendReady: () => Effect.void,
  handleBackendNotReady: Effect.void,
  setQuietRelaunchMode: () => Effect.void,
  flushMainWindowBounds: Effect.void,
  prepareCaptureReveal: Effect.void,
  activateForCapture: Effect.void,
  workingThreadPopout: Effect.succeedNone,
  dispatchMenuAction: () => Effect.void,
  dispatchSnapShotEvent: () => Effect.void,
  zoomMain: () => Effect.void,
  allowThreadPopout: () => Effect.void,
  revealThreadPopout: () => Effect.void,
  threadPopout: () => Effect.succeedNone,
  runMainContentsCommand: () => Effect.void,
  syncAppearance: Effect.void,
  openNewWindow: () => Effect.succeed(false),
} satisfies DesktopWindow.DesktopWindow["Service"]);

describe("assembled updater integration regressions", () => {
  it.effect(
    "BackgroundUpdatePreparation + real DesktopUpdates has zero feedback-loop broadcasts, keys one stage, and supersedes cleanly",
    () => {
      let broadcastCount = 0;
      const stageStarts: Array<{ version: string; aborted: boolean }> = [];
      const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-prep-loop-"));
      const zip1 = NodePath.join(tmpDir, "Scient-1.2.4.zip");
      const zip2 = NodePath.join(tmpDir, "Scient-1.2.5.zip");
      NodeFS.writeFileSync(zip1, "zip-1");
      NodeFS.writeFileSync(zip2, "zip-2");

      const harness = makeHarness({
        platform: "darwin",
        beforeBroadcast: () =>
          Effect.sync(() => {
            broadcastCount += 1;
          }),
      });

      const stubAuth = Layer.succeed(DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth, {
        getBearerToken: Effect.succeed("tok"),
        forgetBearerToken: () => Effect.void,
      } satisfies DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth["Service"]);

      const stubHttp = Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make(() => Effect.die("unexpected http call")),
      );

      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;

          const stage1Started = yield* Deferred.make<void>();
          const stage1Aborted = yield* Deferred.make<void>();
          const stage2Completed = yield* Deferred.make<void>();

          const prep = yield* makeBackgroundUpdatePreparation({
            forceEnableInTests: true,
            readThrottleDecision: () => Effect.succeed({ allowed: true, priority: "background" }),
            stageMac: ({ version, zipPath, signal }) =>
              new Promise((resolve) => {
                const entry = { version, aborted: false };
                stageStarts.push(entry);
                if (version === "1.2.4") {
                  Deferred.doneUnsafe(stage1Started, Exit.void);
                  signal?.addEventListener("abort", () => {
                    entry.aborted = true;
                    Deferred.doneUnsafe(stage1Aborted, Exit.void);
                    resolve({ ok: false, error: "aborted" });
                  });
                } else {
                  queueMicrotask(() => {
                    resolve({
                      ok: true,
                      receipt: {
                        schemaVersion: 1,
                        version,
                        zipPath,
                        stagedAppPath: NodePath.join(tmpDir, `Scient-${version}.app`),
                        bundleId: "com.scientfactory.scient",
                        signed: true,
                        verifiedAtMs: FIXED_EPOCH_MS,
                      },
                    });
                    Deferred.doneUnsafe(stage2Completed, Exit.void);
                  });
                }
              }),
          });
          yield* prep.start;

          // 1) Up-to-date emissions must NEVER trigger a cancel/broadcast feedback loop!
          const beforeUpToDate = broadcastCount;
          harness.emit("update-not-available");
          for (let i = 0; i < 8; i += 1) yield* Effect.yieldNow;
          const afterUpToDate = broadcastCount;
          assert.isAtMost(afterUpToDate - beforeUpToDate, 1);

          // Repeated setPreparedForRestart(null) must be strictly idempotent (0 broadcasts!).
          const beforeNullRepeat = broadcastCount;
          yield* updates.setPreparedForRestart(null);
          yield* updates.setPreparedForRestart(null);
          assert.equal(broadcastCount, beforeNullRepeat);

          // 2) Downloaded 1.2.4 starts staging ONCE; duplicate identical downloaded events do NOT restart it.
          harness.emit("update-downloaded", { version: "1.2.4", downloadedFile: zip1 });
          yield* Deferred.await(stage1Started);
          harness.emit("update-downloaded", { version: "1.2.4", downloadedFile: zip1 });
          for (let i = 0; i < 8; i += 1) yield* Effect.yieldNow;
          assert.equal(stageStarts.length, 1);
          assert.equal(stageStarts[0]?.version, "1.2.4");
          assert.equal(stageStarts[0]?.aborted, false);

          // 3) Supersession with 1.2.5 (update-available then update-downloaded) aborts 1.2.4 cleanly and prepares 1.2.5!
          harness.emit("update-available", { version: "1.2.5" });
          yield* Deferred.await(stage1Aborted);
          assert.equal(stageStarts[0]?.aborted, true);
          harness.emit("update-downloaded", { version: "1.2.5", downloadedFile: zip2 });
          yield* Deferred.await(stage2Completed);
          for (let i = 0; i < 8; i += 1) yield* Effect.yieldNow;
          assert.equal(stageStarts.length, 2);
          assert.equal(stageStarts[1]?.version, "1.2.5");
          assert.equal((yield* updates.getState).preparedForRestart, true);
          assert.equal((yield* updates.getState).downloadedVersion, "1.2.5");
        }),
      ).pipe(
        Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tmpDir, { recursive: true, force: true }))),
        Effect.provide(
          Layer.mergeAll(
            TestClock.layer(),
            harness.layer,
            layerElectronApp(),
            stubAuth,
            stubHttp,
            Layer.succeed(
              HostProcess.ExecutablePath,
              "/Applications/Scient.app/Contents/MacOS/Scient",
            ),
            Layer.succeed(HostProcess.Environment, {}),
          ),
        ),
      );
    },
  );

  it.effect(
    "BackgroundUpdatePreparation NEVER falls through into staging after 6 deferrals while still throttled, and unknown work fails closed",
    () => {
      const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-prep-throttle-"));
      const zip1 = NodePath.join(tmpDir, "Scient-1.2.4.zip");
      NodeFS.writeFileSync(zip1, "zip-1");
      let stageCalls = 0;
      let throttleChecks = 0;

      // Pure unknown-work fail-closed check (Opus Medium #1).
      assert.deepEqual(
        evaluatePreparationThrottle({
          onBatteryPower: false,
          thermalState: "nominal",
          cpuLoadRatio: 0.1,
          freeMemoryBytes: 8 * 1024 ** 3,
          totalMemoryBytes: 16 * 1024 ** 3,
          freeDiskBytes: 20 * 1024 ** 3,
          estimatedPayloadBytes: 500 * 1024 ** 2,
          activeComputeCount: null,
        }),
        { allowed: false, reason: "active-compute", retryAfterMs: 120_000 },
      );

      const harness = makeHarness({ platform: "darwin" });
      const stubAuth = Layer.succeed(DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth, {
        getBearerToken: Effect.succeed("tok"),
        forgetBearerToken: () => Effect.void,
      } satisfies DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth["Service"]);
      const stubHttp = Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make(() => Effect.die("unexpected http call")),
      );

      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;

          const seventhCheck = yield* Deferred.make<void>();
          const prep = yield* makeBackgroundUpdatePreparation({
            forceEnableInTests: true,
            sleep: () => Effect.void,
            readThrottleDecision: () =>
              Effect.sync(() => {
                throttleChecks += 1;
                if (throttleChecks > 7)
                  return { allowed: true as const, priority: "background" as const };
                if (throttleChecks >= 7) {
                  Deferred.doneUnsafe(seventhCheck, Exit.void);
                }
                return { allowed: false as const, reason: "battery" as const, retryAfterMs: 1 };
              }),
            stageMac: async () => {
              stageCalls += 1;
              return { ok: false, error: "synthetic retry" };
            },
          });
          yield* prep.start;

          harness.emit("update-downloaded", { version: "1.2.4", downloadedFile: zip1 });
          yield* Deferred.await(seventhCheck);
          for (let i = 0; i < 8; i += 1) yield* Effect.yieldNow;

          // 6 deferral loop checks + 1 final check = 7 checks, 0 staging executions!
          assert.equal(throttleChecks, 7);
          assert.equal(stageCalls, 0);
          const metrics = yield* prep.lastMetrics;
          assert.equal(metrics?.succeeded, false);
          assert.equal(metrics?.throttledReasons.length, 7);
          yield* TestClock.adjust("10 minutes");
          assert.equal(stageCalls, 1);
          assert.equal(throttleChecks, 8);
          assert.equal((yield* updates.getState).preparedForRestart, undefined);
        }),
      ).pipe(
        Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tmpDir, { recursive: true, force: true }))),
        Effect.provide(
          Layer.mergeAll(
            TestClock.layer(),
            harness.layer,
            layerElectronApp(),
            stubAuth,
            stubHttp,
            Layer.succeed(
              HostProcess.ExecutablePath,
              "/Applications/Scient.app/Contents/MacOS/Scient",
            ),
            Layer.succeed(HostProcess.Environment, {}),
          ),
        ),
      );
    },
  );

  it.effect(
    "fast-activated quit emits before-quit-for-update so DesktopLifecycle allows quit instead of cancelling it",
    () => {
      const beforeQuitListeners: Array<(event: { preventDefault: () => void }) => void> = [];
      const beforeQuitForUpdateListeners: Array<() => void> = [];
      let lockReleased = false;
      let quitCalls = 0;

      const harness = makeHarness({ platform: "darwin" });
      const fakeElectronApp = layerElectronApp({
        releaseSingleInstanceLock: Effect.sync(() => {
          lockReleased = true;
        }),
        emitBeforeQuitForUpdate: Effect.sync(() => {
          for (const listener of beforeQuitForUpdateListeners) listener();
        }),
        quit: Effect.sync(() => {
          quitCalls += 1;
        }),
        on: (event, listener) =>
          Effect.sync(() => {
            if (event === "before-quit") {
              beforeQuitListeners.push(
                listener as unknown as (event: { preventDefault: () => void }) => void,
              );
            }
          }),
        onBeforeQuitForUpdate: (listener) =>
          Effect.sync(() => {
            beforeQuitForUpdateListeners.push(listener);
          }),
      });

      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
          const electronApp = yield* ElectronApp.ElectronApp;
          yield* updates.configure;
          yield* startAutomaticUpdates(Effect.succeed(true));
          yield* lifecycle.register(Effect.succeed(true));

          // 1) Plain before-quit WITHOUT before-quit-for-update is prevented while install is active.
          let preventedWithoutAuth = false;
          for (const listener of beforeQuitListeners) {
            listener({
              preventDefault: () => {
                preventedWithoutAuth = true;
              },
            });
          }
          assert.equal(preventedWithoutAuth, true);

          // 2) Real authorizedUpdaterQuit releases lock, emits before-quit-for-update, and quits cleanly.
          yield* authorizedUpdaterQuit(electronApp);

          let preventedAfterAuth = false;
          for (const listener of beforeQuitListeners) {
            listener({
              preventDefault: () => {
                preventedAfterAuth = true;
              },
            });
          }
          assert.equal(lockReleased, true);
          assert.equal(quitCalls, 1);
          assert.equal(preventedAfterAuth, false);
        }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(
            harness.layer,
            DesktopBackgroundDefault.layer.pipe(Layer.provide(harness.layer)),
            DesktopLifecycle.layer,
            DesktopShutdown.layer,
            fakeElectronApp,
            layerElectronTheme,
            layerDesktopWindowHeadless,
          ),
        ),
      );
    },
  );

  it.effect(
    "DesktopClerk pre-ready guard records activations and exits WITHOUT acquiring single-instance lock during active install",
    () => {
      const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-clerk-guard-"));
      let lockRequested = false;
      let exitCode: number | null = null;

      const envLayer = DesktopEnvironment.layer({
        dirname: tmpDir,
        homeDirectory: tmpDir,
        platform: "win32",
        processArch: "x64",
        appPath: tmpDir,
        appVersion: "1.0.0",
        isPackaged: true,
        resourcesPath: tmpDir,
        runningUnderArm64Translation: false,
      }).pipe(
        Layer.provideMerge(
          Layer.merge(NodeServices.layer, DesktopConfig.layerTest({ SCIENT_NEXT_HOME: tmpDir })),
        ),
      );

      const clerkDeps = Layer.mergeAll(
        TestClock.layer(),
        envLayer,
        NodeCrypto.layer,
        Layer.succeed(HostProcess.ExecutablePath, NodePath.join(tmpDir, "Scient.exe")),
        Layer.succeed(HostProcess.Environment, {}),
        Layer.succeed(HostProcess.Arguments, [
          "Scient.exe",
          "scient://thread/77",
          NodePath.join(tmpDir, "case.scic"),
        ]),
        Layer.succeed(DesktopPreReadyPlatform.DesktopPreReadyElectronOptions, {
          linux: null,
          linuxPasswordStoreCommandLine: null,
          completeForwardedLaunch: Effect.void,
        } satisfies DesktopPreReadyPlatform.DesktopPreReadyElectronOptions["Service"]),
        layerElectronShell,
        layerElectronApp({
          requestSingleInstanceLock: () =>
            Effect.sync(() => {
              lockRequested = true;
              return true;
            }),
          exit: (code) =>
            Effect.sync(() => {
              exitCode = code;
            }),
        }),
      );

      return Effect.gen(function* () {
        yield* TestClock.setTime(FIXED_EPOCH_MS);
        const now = yield* Clock.currentTimeMillis;
        const env = yield* DesktopEnvironment.DesktopEnvironment;
        assert.equal(env.baseDir, tmpDir);
        const sPath = sessionFilePath(env.baseDir);
        writeUpdateInstallSessionSync(sPath, {
          schemaVersion: 1,
          attemptId: "active-install-1",
          fromVersion: "1.0.0",
          targetVersion: "1.1.0",
          installMode: "quit",
          stage: "installing",
          reopenAfterInstall: false,
          visibleProgress: false,
          preserveQuietRelaunch: false,
          startedAt: now,
          stageStartedAt: now,
          progressUpdatedAt: now,
          updatedAt: now,
          expiresAt: now + DESKTOP_UPDATE_SESSION_TTL_MS,
          ownerPid: process.pid,
          pendingActivations: [],
        });

        const exit = yield* Effect.scoped(DesktopClerk.make).pipe(Effect.exit);
        assert.isTrue(Exit.isFailure(exit));
        // Must NEVER acquire single-instance lock during active install, and must exit(0) at once!
        assert.equal(lockRequested, false);
        assert.equal(exitCode, 0);

        const updated = readUpdateInstallSessionSync(sPath);
        assert.isNotNull(updated);
        assert.equal(updated?.reopenAfterInstall, true);
        assert.equal(updated?.explicitReopenRequested, true);
        assert.equal(updated?.visibleProgress, true);
        assert.equal(updated?.pendingActivations.length, 2);
        assert.equal(updated?.pendingActivations[0]?.value, "scient://thread/77");
        assert.isTrue(updated?.pendingActivations[1]?.value?.endsWith("case.scic"));
      }).pipe(
        Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tmpDir, { recursive: true, force: true }))),
        Effect.provide(clerkDeps),
      );
    },
  );

  it.effect(
    "DesktopUpdateCoordinator hands off without holding single-instance lock, consumes activations once, replays on cancel, and gates reportReady strictly",
    () => {
      const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-coord-int-"));
      let lockReleasedCount = 0;
      let progressWindowShown = 0;
      let progressWindowDestroyed = 0;

      const makeFakeProgressWindow = () => {
        const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
        let destroyed = false;
        let visible = false;
        const win = {
          isDestroyed: () => destroyed,
          isVisible: () => visible,
          show: () => {
            visible = true;
            progressWindowShown += 1;
            for (const fn of listeners.get("show") ?? []) fn();
          },
          destroy: () => {
            if (destroyed) return;
            destroyed = true;
            visible = false;
            progressWindowDestroyed += 1;
            for (const fn of listeners.get("closed") ?? []) fn();
          },
          once: (event: string, fn: (...args: unknown[]) => void) => {
            const list = listeners.get(event) ?? [];
            list.push(fn);
            listeners.set(event, list);
          },
          loadURL: async () => {
            for (const fn of listeners.get("ready-to-show") ?? []) fn();
          },
          webContents: {
            setWindowOpenHandler: () => undefined,
            on: () => undefined,
          },
        };
        return win as never;
      };

      const makeCoordEnv = (appVersion: string) => {
        const envLayer = DesktopEnvironment.layer({
          dirname: tmpDir,
          homeDirectory: tmpDir,
          platform: "darwin",
          processArch: "arm64",
          appPath: tmpDir,
          appVersion,
          isPackaged: false,
          resourcesPath: tmpDir,
          runningUnderArm64Translation: false,
        }).pipe(
          Layer.provideMerge(
            Layer.merge(NodeServices.layer, DesktopConfig.layerTest({ SCIENT_NEXT_HOME: tmpDir })),
          ),
        );
        return Layer.mergeAll(
          envLayer,
          layerElectronApp({
            releaseSingleInstanceLock: Effect.sync(() => {
              lockReleasedCount += 1;
            }),
          }),
          Layer.succeed(ElectronWindow.ElectronWindow, {
            main: Effect.succeedNone,
            appWindows: Effect.succeed([]),
            currentMainOrFirst: Effect.succeedNone,
            focusedMainOrFirst: Effect.succeedNone,
            create: () => Effect.sync(() => makeFakeProgressWindow()),
            setMain: () => Effect.void,
            clearMain: () => Effect.void,
            prepareReveal: () => Effect.succeed(true),
            reveal: () => Effect.void,
            sendAll: () => Effect.void,
            syncAllAppearance: () => Effect.void,
            destroyAll: Effect.void,
          } satisfies ElectronWindow.ElectronWindow["Service"]),
          layerElectronTheme,
          layerElectronShell,
          layerElectronPowerMonitor,
        );
      };

      return Effect.gen(function* () {
        yield* TestClock.setTime(FIXED_EPOCH_MS);
        const now = yield* Clock.currentTimeMillis;
        const resolvedEnv = yield* Effect.scoped(
          DesktopEnvironment.DesktopEnvironment.pipe(Effect.provide(makeCoordEnv("1.0.0"))),
        );
        assert.equal(resolvedEnv.baseDir, tmpDir);
        const sPath = sessionFilePath(resolvedEnv.baseDir);

        // 1) Owner process itself (currentPid === ownerPid) MUST be classified as active-old-version,
        // NOT stale, during saving/preparing/stopping (Opus #10a!).
        const ownSession: UpdateInstallSession = {
          schemaVersion: 1,
          attemptId: "att-1",
          fromVersion: "1.0.0",
          targetVersion: "1.1.0",
          installMode: "quit",
          stage: "saving",
          reopenAfterInstall: false,
          visibleProgress: false,
          preserveQuietRelaunch: false,
          startedAt: now,
          stageStartedAt: now,
          progressUpdatedAt: now,
          updatedAt: now,
          expiresAt: now + DESKTOP_UPDATE_SESSION_TTL_MS,
          ownerPid: process.pid,
          pendingActivations: [],
        };
        assert.equal(
          evaluateSessionLiveness({
            session: ownSession,
            now: now + 100,
            runningVersion: "1.0.0",
            currentPid: process.pid,
            isPidAlive: () => false,
          }).kind,
          "active-old-version",
        );

        // 2) Repeated clicks must NOT extend dead-installer grace beyond progressUpdatedAt + 180s (Opus Med #3).
        const clickedSession = appendPendingActivation(
          {
            ...ownSession,
            stage: "installing",
            ownerPid: 999_999,
            stageStartedAt: now - 200_000,
            progressUpdatedAt: now - 200_000,
          },
          { kind: "activate", receivedAt: now },
        );
        assert.equal(
          evaluateSessionLiveness({
            session: clickedSession,
            now,
            runningVersion: "1.0.0",
            currentPid: process.pid,
            isPidAlive: () => false,
          }).kind,
          "stale",
        );

        // 3) transitionSessionStage NEVER downgrades reopenAfterInstall/visibleProgress once explicitReopenRequested=true.
        const downgradedAttempt = transitionSessionStage(clickedSession, "installing", now + 50, {
          reopenAfterInstall: false,
          visibleProgress: false,
        });
        assert.equal(downgradedAttempt.reopenAfterInstall, true);
        assert.equal(downgradedAttempt.visibleProgress, true);
        assert.equal(downgradedAttempt.explicitReopenRequested, true);

        // 4) Old-version coordinateLaunch during active install releases single-instance lock & returns
        // IMMEDIATELY (no 120s loop!), recording activations with explicitReopenRequested=true.
        writeUpdateInstallSessionSync(sPath, {
          ...ownSession,
          stage: "installing",
          ownerPid: process.pid,
        });
        const oldOutcome = yield* Effect.scoped(
          Effect.gen(function* () {
            const coord = yield* DesktopUpdateCoordinator.DesktopUpdateCoordinator;
            const outcome = yield* coord.coordinateLaunch([
              { kind: "open-file", value: "/tmp/demo.scic", source: "launch-argv" },
              { kind: "open-url", value: "scient://thread/42", source: "launch-argv" },
            ]);
            assert.equal(yield* coord.completeWorkspaceUsable(), false);
            assert.isNotNull(readUpdateInstallSessionSync(sPath));
            return outcome;
          }),
        ).pipe(
          Effect.provide(DesktopUpdateCoordinator.layer.pipe(Layer.provide(makeCoordEnv("1.0.0")))),
        );
        assert.equal(oldOutcome.action, "wait-and-exit");
        assert.equal(lockReleasedCount, 1);

        // 5) New-version coordinateLaunch adopts session, consumes pendingActivations ONCE (clearing disk queue!),
        // and reportReady gates completion & backup pruning by restartCompleted & matching attemptId!
        let pruneCalls = 0;
        const fakeMainFrame = {};
        const fakeAppWin = {
          isDestroyed: () => false,
          webContents: { id: 7, mainFrame: fakeMainFrame },
        } as never;
        const fakeEvent = { sender: { id: 7 }, senderFrame: fakeMainFrame } as never;

        yield* Effect.scoped(
          Effect.gen(function* () {
            const coord = yield* DesktopUpdateCoordinator.DesktopUpdateCoordinator;
            const outcome = yield* coord.coordinateLaunch([]);
            if (outcome.action !== "continue") {
              assert.fail("expected continue");
            }
            assert.equal(outcome.adoptedSession?.attemptId, "att-1");

            // Disk session now has empty pendingActivations so they can NEVER be consumed twice.
            assert.deepEqual(readUpdateInstallSessionSync(sPath)?.pendingActivations, []);
            const drained = yield* coord.drainPendingActivations;
            assert.equal(drained.length, 2);
            assert.deepEqual(yield* coord.drainPendingActivations, []);

            // Calling reportReady with a mismatched attempt (restartCompleted === false) MUST NOT
            // clear the active session or prune backups!
            const wrongAck = yield* reportReady.handler(
              { attemptId: "wrong-id", launchId: "launch-1", projectRestored: true },
              fakeEvent,
            );
            assert.equal(wrongAck, false);
            assert.isNotNull(readUpdateInstallSessionSync(sPath));
            assert.equal(pruneCalls, 0);
            assert.isAtLeast(progressWindowShown, 1);
            assert.equal(progressWindowDestroyed, 0);

            // Matching target reportReady completes ONCE, closes progress window, and clears disk session.
            const rightAck = yield* reportReady.handler(
              {
                attemptId: "att-1",
                launchId: "launch-1",
                projectRestored: false,
                interaction: {
                  projectControlsVisible: false,
                  composerUsable: false,
                  windowUnlocked: true,
                },
              },
              fakeEvent,
            );
            assert.equal(rightAck, true);
            assert.isNull(readUpdateInstallSessionSync(sPath));
            assert.equal(progressWindowDestroyed, 1);
            // Give forked confirmRunningVersionHealthy a tick to run.
            yield* Effect.yieldNow;
            assert.equal(pruneCalls, 1);
          }),
        ).pipe(
          Effect.provide(
            Layer.mergeAll(
              DesktopUpdateCoordinator.layer.pipe(Layer.provide(makeCoordEnv("1.1.0"))),
              Layer.succeed(ElectronWindow.ElectronWindow, {
                main: Effect.succeedSome(fakeAppWin),
                appWindows: Effect.succeed([fakeAppWin]),
                currentMainOrFirst: Effect.succeedSome(fakeAppWin),
                focusedMainOrFirst: Effect.succeedSome(fakeAppWin),
                create: () => Effect.sync(() => makeFakeProgressWindow()),
                setMain: () => Effect.void,
                clearMain: () => Effect.void,
                prepareReveal: () => Effect.succeed(true),
                reveal: () => Effect.void,
                sendAll: () => Effect.void,
                syncAllAppearance: () => Effect.void,
                destroyAll: Effect.void,
              } satisfies ElectronWindow.ElectronWindow["Service"]),
              Layer.succeed(DesktopRestartTiming, {
                begin: () => Effect.void,
                shutdownStarted: Effect.void,
                nativeHandoff: Effect.void,
                cancel: () => Effect.void,
                launch: Effect.void,
                backendReady: Effect.void,
                readinessToken: Effect.succeed({ attemptId: "att-1", launchId: "launch-1" }),
                workspaceReady: (input) =>
                  Effect.succeed(input.attemptId === "att-1" && input.launchId === "launch-1"),
                confirmedAt: Effect.succeed(now),
                confirmToReadyMs: Effect.succeed(1_200),
                workspaceSettled: () => Effect.succeed(true),
              } satisfies DesktopRestartTiming["Service"]),
              Layer.succeed(BackgroundUpdatePreparation, {
                start: Effect.void,
                confirmRunningVersionHealthy: Effect.sync(() => {
                  pruneCalls += 1;
                }),
                lastMetrics: Effect.succeed(null),
              } satisfies BackgroundUpdatePreparation["Service"]),
            ),
          ),
        );

        // A failed install must preserve file requests for exactly one recovery launch.
        writeUpdateInstallSessionSync(sPath, {
          ...ownSession,
          stage: "failed",
          pendingActivations: [
            { kind: "open-file", value: "/tmp/recover.scic", source: "open-file", receivedAt: now },
          ],
        });
        yield* Effect.scoped(
          Effect.gen(function* () {
            const coord = yield* DesktopUpdateCoordinator.DesktopUpdateCoordinator;
            yield* coord.coordinateLaunch([]);
            assert.equal((yield* coord.drainPendingActivations)[0]?.value, "/tmp/recover.scic");
            assert.deepEqual(yield* coord.drainPendingActivations, []);
            assert.isNull(readUpdateInstallSessionSync(sPath));
          }),
        ).pipe(
          Effect.provide(DesktopUpdateCoordinator.layer.pipe(Layer.provide(makeCoordEnv("1.0.0")))),
        );

        // No local readiness report, e.g. a remote workspace. Never leave progress up indefinitely.
        writeUpdateInstallSessionSync(sPath, {
          ...ownSession,
          attemptId: "att-timeout",
          stage: "launching",
          visibleProgress: true,
        });
        yield* Effect.scoped(
          Effect.gen(function* () {
            const coord = yield* DesktopUpdateCoordinator.DesktopUpdateCoordinator;
            yield* coord.coordinateLaunch([]);
            assert.isFalse(yield* coord.hasOutgoingSession);
            assert.isNotNull(readUpdateInstallSessionSync(sPath));
            yield* TestClock.adjust("2 minutes");
            assert.isNull(readUpdateInstallSessionSync(sPath));
            assert.isFalse(yield* coord.completeWorkspaceUsable());
            assert.equal(pruneCalls, 1);
          }),
        ).pipe(
          Effect.provide(DesktopUpdateCoordinator.layer.pipe(Layer.provide(makeCoordEnv("1.1.0")))),
        );

        // 6) Windowless quiet relaunch completes session at backend readiness so Dock clicks open Scient!
        writeUpdateInstallSessionSync(sPath, {
          ...ownSession,
          attemptId: "att-windowless",
          installMode: "background-idle",
          stage: "launching",
          reopenAfterInstall: true,
          visibleProgress: false,
          preserveQuietRelaunch: true,
          quietWindowMode: "windowless",
        });
        yield* Effect.scoped(
          Effect.gen(function* () {
            const coord = yield* DesktopUpdateCoordinator.DesktopUpdateCoordinator;
            const adopted = yield* coord.coordinateLaunch([]);
            assert.equal(adopted.action, "continue");
            assert.equal(yield* coord.quietRelaunchMode, "windowless");
            assert.equal(yield* coord.hasOutgoingSession, false);
            assert.equal(yield* coord.completeWorkspaceUsable({ windowless: true }), true);
            assert.equal(yield* coord.hasOutgoingSession, false);
            assert.isNull(readUpdateInstallSessionSync(sPath));
          }),
        ).pipe(
          Effect.provide(DesktopUpdateCoordinator.layer.pipe(Layer.provide(makeCoordEnv("1.1.0")))),
        );

        // 7) cancelSession replays queued activations to the registered handler (Opus #10b!).
        const replayed: Array<PendingUpdateActivation> = [];
        yield* Effect.scoped(
          Effect.gen(function* () {
            const coord = yield* DesktopUpdateCoordinator.DesktopUpdateCoordinator;
            yield* coord.registerCancelReplay!((items) =>
              Effect.sync(() => {
                replayed.push(...items);
              }),
            );
            yield* coord.beginSession({
              attemptId: "att-cancel",
              targetVersion: "1.1.0",
              installMode: "background-idle",
              reopenAfterInstall: true,
              visibleProgress: false,
              preserveQuietRelaunch: true,
            });
            yield* coord.recordActivation(
              { kind: "open-file", value: "/tmp/replayed.scic", source: "open-file" },
              { revealProgress: true },
            );
            yield* coord.cancelSession;
            yield* coord.beginSession({
              attemptId: "att-fail",
              targetVersion: "1.1.0",
              installMode: "click",
              reopenAfterInstall: true,
              visibleProgress: true,
              preserveQuietRelaunch: false,
            });
            yield* coord.recordActivation({
              kind: "open-file",
              value: "/tmp/failed.scic",
              source: "open-file",
            });
            yield* coord.failSession("install failed");
            assert.deepEqual(readUpdateInstallSessionSync(sPath)?.pendingActivations, []);
            yield* coord.cancelSession;
          }),
        ).pipe(
          Effect.provide(DesktopUpdateCoordinator.layer.pipe(Layer.provide(makeCoordEnv("1.0.0")))),
        );
        assert.equal(replayed.length, 2);
        assert.equal(replayed[1]?.value, "/tmp/failed.scic");
        assert.equal(replayed[0]?.value, "/tmp/replayed.scic");
        assert.isNull(readUpdateInstallSessionSync(sPath));
      }).pipe(
        Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tmpDir, { recursive: true, force: true }))),
        Effect.provide(TestClock.layer()),
      );
    },
  );

  it.effect(
    "DesktopRestartTiming anchors confirmToReadyMs to renderer clickedAtMs and preserves clickToAckMs",
    () =>
      Effect.gen(function* () {
        let saved: string | null = null;
        const events: Array<RestartTimingEvent> = [];
        const timing = yield* makeRestartTiming({
          appVersion: "1.0.0",
          launchId: "launch-1",
          processId: 42,
          processStartedAt: 10_500,
          now: Effect.sync(() => ({ wall: 10_000, monotonic: 1_000 })),
          randomId: Effect.succeed("fallback-id"),
          read: Effect.sync(() => saved),
          write: (text) =>
            Effect.sync(() => {
              saved = text;
              return true;
            }),
          remove: Effect.sync(() => {
            saved = null;
          }),
          emit: (event) =>
            Effect.sync(() => {
              events.push(event);
            }),
        });

        // Renderer clicked 25ms before main process reached begin().
        yield* timing.begin("1.1.0", {
          attemptId: "unified-attempt-9",
          preparedForRestart: true,
          clickedAtMs: 9_975,
          clickToAckMs: 32,
        });
        assert.equal(events[0]?.attemptId, "unified-attempt-9");
        assert.equal(events[0]?.clickToAckMs, 32);
        const persisted = JSON.parse(saved!);
        assert.equal(persisted.confirmedAt, 9_975);
        assert.equal(persisted.attemptId, "unified-attempt-9");
        assert.equal(persisted.clickToAckMs, 32);
      }),
  );
});
