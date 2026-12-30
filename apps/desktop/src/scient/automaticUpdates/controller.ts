// SCIENT-OWNED: one desktop owner for automatic updates, including tray-only sessions.
import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { ElectronPowerMonitor } from "../../electron/ElectronPowerMonitor.ts";

import { DesktopEnvironment } from "../../app/DesktopEnvironment.ts";
import { DesktopState } from "../../app/DesktopState.ts";
import { ElectronWindow } from "../../electron/ElectronWindow.ts";
import { GET_AUTOMATIC_UPDATES, SET_AUTOMATIC_UPDATES, UPDATE_NOTICE } from "../../ipc/channels.ts";
import { makeIpcMethod, makeSyncIpcMethod } from "../../ipc/DesktopIpc.ts";
import { DesktopAppSettings } from "../../settings/DesktopAppSettings.ts";
import { DesktopSshPasswordPrompts } from "../../ssh/DesktopSshPasswordPrompts.ts";
import { DesktopUpdates } from "../../updates/DesktopUpdates.ts";
import { makeRestartCheck } from "../quitGuard/quitGuard.ts";
import type { QuietRelaunchWindowMode } from "../updateCoordination/session.ts";
import type { InstallSkipReason } from "../updateOutcomes/DesktopUpdateOutcomes.ts";
import { ScientActivityTracker } from "./activityTracker.ts";
import {
  computeRolloutBucket,
  evaluateBackgroundIdleRollout,
  type PlatformRolloutPolicy,
  type RolloutPlatformKey,
} from "./rollout.ts";

export const getAutomaticUpdates = makeSyncIpcMethod({
  channel: GET_AUTOMATIC_UPDATES,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.automaticUpdates.get")(function* () {
    return (yield* (yield* DesktopAppSettings).get).automaticUpdates;
  }),
});
export const setAutomaticUpdates = makeIpcMethod({
  channel: SET_AUTOMATIC_UPDATES,
  payload: Schema.Boolean,
  result: Schema.Void,
  handler: Effect.fn("desktop.automaticUpdates.set")(function* (enabled) {
    yield* (yield* DesktopAppSettings).setAutomaticUpdates(enabled);
  }),
});

function candidate(state: DesktopUpdateState) {
  return state.enabled &&
    state.status === "downloaded" &&
    state.downloadedVersion !== state.notAppliedVersion &&
    state.downloadedVersion !== state.currentVersion &&
    !state.trackMismatch &&
    !state.channelBlockedByPolicy
    ? state.downloadedVersion
    : null;
}

const IDLE_SECONDS = 30 * 60;
const BACKGROUND_INACTIVE_MS = 2 * 60 * 60 * 1000;
const ROLLOUT_ID_FILE = "update-rollout-id";

export interface StartAutomaticUpdatesOptions {
  /** Override rollout bucket in deterministic unit tests. */
  readonly rolloutBucketOverride?: number;
  /** Override environment flags for rollout kill-switch tests. */
  readonly rolloutEnv?: Readonly<Record<string, string | undefined>>;
  /** Override per-platform rollout policy in tests. */
  readonly rolloutOverrides?: Partial<Record<RolloutPlatformKey, Partial<PlatformRolloutPolicy>>>;
}

/** Captures current window presentation so quiet background relaunch never steals focus. */
const captureQuietWindowMode = Effect.gen(function* () {
  const windows = yield* ElectronWindow;
  const appWindows = yield* windows.appWindows.pipe(Effect.orElseSucceed(() => []));
  const live = appWindows.filter((win) => !win.isDestroyed());
  if (live.length === 0) return "windowless" as QuietRelaunchWindowMode;
  if (live.every((win) => !win.isVisible())) return "hidden" as QuietRelaunchWindowMode;
  if (live.every((win) => win.isMinimized())) return "minimized" as QuietRelaunchWindowMode;
  return "unfocused-background" as QuietRelaunchWindowMode;
});

const resolveInstallationRolloutBucket = Effect.fn("desktop.automaticUpdates.resolveRolloutBucket")(
  function* (override?: number) {
    if (override !== undefined) return override;
    const env = yield* DesktopEnvironment;
    const fsOpt = yield* Effect.serviceOption(FileSystem.FileSystem);
    const randOpt = yield* Effect.serviceOption(SecureRandom.SecureRandom);
    const idPath = env.path.join(env.stateDir, ROLLOUT_ID_FILE);
    if (Option.isSome(fsOpt)) {
      const existing = yield* fsOpt.value.readFileString(idPath).pipe(
        Effect.map((text) => text.trim()),
        Effect.orElseSucceed(() => ""),
      );
      if (existing.length > 0) return computeRolloutBucket(existing);
      const created = Option.isSome(randOpt)
        ? yield* randOpt.value.uuidV4()
        : `${env.platform}-${env.processArch}-${env.stateDir}`;
      yield* fsOpt.value
        .makeDirectory(env.stateDir, { recursive: true })
        .pipe(Effect.andThen(fsOpt.value.writeFileString(idPath, `${created}\n`)), Effect.ignore);
      return computeRolloutBucket(created);
    }
    return computeRolloutBucket(`${env.platform}-${env.processArch}-${env.stateDir}`);
  },
);

// No modal and no new window. Any input during the notice cancels without needing a click.
const grace = Effect.fn("desktop.automaticUpdates.grace")(function* (
  idle: Effect.Effect<boolean>,
  notice: (visible: boolean) => Effect.Effect<void>,
) {
  return yield* Effect.gen(function* () {
    yield* notice(true);
    for (let second = 0; second < 30; second++) {
      yield* Effect.sleep("1 second");
      if (!(yield* idle)) return false;
    }
    return true;
  }).pipe(
    Effect.ensuring(notice(false)),
    // A failed broadcast cancels this attempt. Keep the idle worker alive for a fresh countdown.
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterrupts(cause),
      (cause) =>
        Effect.logWarning("Could not deliver the restart notice", cause).pipe(Effect.as(false)),
    ),
  );
});

export const startAutomaticUpdates = Effect.fn("desktop.automaticUpdates.start")(function* (
  safe: Effect.Effect<boolean>,
  options?: StartAutomaticUpdatesOptions,
) {
  const state = yield* DesktopState;
  const updates = yield* DesktopUpdates;
  const settings = yield* DesktopAppSettings;
  const windows = yield* ElectronWindow;
  const environment = yield* DesktopEnvironment;
  const { platform, processArch } = environment;
  const activityTracker = yield* Effect.serviceOption(ScientActivityTracker);
  const sshPrompts = yield* Effect.serviceOption(DesktopSshPasswordPrompts);
  const hostEnv = yield* Effect.serviceOption(HostProcess.Environment).pipe(
    Effect.map(Option.getOrElse(() => ({}) as Readonly<Record<string, string | undefined>>)),
  );

  // Guard admission races between 30-min computer idle and 2h Scient background inactivity.
  const autoInstallMutex = yield* Semaphore.make(1);
  const rolloutBucket = yield* resolveInstallationRolloutBucket(options?.rolloutBucketOverride);

  // Fail closed on any desktop-side interactive veto or unknown error.
  const desktopVetoesClear = Effect.gen(function* () {
    if (Option.isSome(sshPrompts) && sshPrompts.value.hasPendingPrompt) {
      if (yield* sshPrompts.value.hasPendingPrompt) return false;
    }
    return true;
  }).pipe(Effect.catchCause(() => Effect.succeed(false)));

  // Server-side safety check wrapped to fail closed on any unknown/defect/error.
  const safeFailClosed = safe.pipe(Effect.catchCause(() => Effect.succeed(false)));

  const enabled = settings.get.pipe(Effect.map((value) => value.automaticUpdates));
  const { latest, changes } = yield* updates.subscribe;
  const { latest: bgLatest, changes: bgChanges } = yield* updates.subscribe;
  const powerMonitor = yield* ElectronPowerMonitor;
  const now = yield* Clock.Clock;
  let awakeSince = now.currentTimeMillisUnsafe();
  const reset = () => {
    awakeSince = now.currentTimeMillisUnsafe();
  };
  yield* powerMonitor.onSimpleEvent("resume", reset);
  yield* powerMonitor.onSimpleEvent("unlock-screen", reset);
  const idle = Effect.gen(function* () {
    if (now.currentTimeMillisUnsafe() - awakeSince < IDLE_SECONDS * 1000) return false;
    const systemIdleState = yield* powerMonitor.getSystemIdleState(IDLE_SECONDS);
    return (
      (yield* powerMonitor.getSystemIdleTime) >= IDLE_SECONDS &&
      (systemIdleState === "idle" || systemIdleState === "locked")
    );
  }).pipe(Effect.catchCause(() => Effect.succeed(false)));

  const onQuit = Effect.fn("desktop.automaticUpdates.onQuit")(function* (confirmed: boolean) {
    reset();
    yield* updates.stopPreparationForQuit;
    if (yield* updates.isInstallActive) return "cancel" as const;
    if (yield* Ref.get(state.quitting)) return "proceed" as const;
    const preparedNativeInstall = yield* updates.finishPreparedNativeInstallOnQuit(
      confirmed ? Effect.succeed(true) : safeFailClosed,
    );
    if (preparedNativeInstall !== "none") return preparedNativeInstall;
    // Records why this Quit leaves a downloaded update; nothing when none is downloaded.
    const skipped = (reason: InstallSkipReason) =>
      updates.noteAutomaticInstallSkipped(reason).pipe(
        Effect.andThen(updates.isInstallActive),
        // A manual install may have started while the backend was checking for work.
        Effect.map((installing) => (installing ? ("cancel" as const) : ("proceed" as const))),
      );
    // Confirmation permits stopping work, never starting a new update over it.
    if (confirmed) {
      yield* updates.noteAutomaticInstallSkipped("quit-confirmed");
      return "proceed" as const;
    }
    const version = candidate(yield* updates.getState);
    if (!version) return yield* skipped("not-installable");
    if (!(yield* enabled)) return yield* skipped("automatic-off");
    if (yield* updates.isActionActive) return yield* skipped("update-busy");
    if (!(yield* updates.canAutomaticallyInstall)) return yield* skipped("not-installable");
    if (!(yield* desktopVetoesClear) || !(yield* safeFailClosed))
      return yield* skipped("work-running");
    const result = yield* updates.installPrepared(version, {
      automatic: { reason: "quit", safe: safeFailClosed },
    });
    if (result.quitFallback) {
      // A veto asks the person next; their confirmed Quit records the skip.
      if (result.quitFallback === "unsaved") yield* updates.noteAutomaticInstallSkipped("unsaved");
      return result.quitFallback;
    }
    if (result.failed || !result.accepted) {
      return (yield* updates.isInstallActive) ? ("cancel" as const) : ("proceed" as const);
    }
    // Squirrel installs on ordinary exit. NSIS and AppImage initiate their own quit.
    return result.accepted && platform !== "darwin" ? ("handled" as const) : ("proceed" as const);
  });
  yield* Ref.set(state.updateOnQuit, onQuit);

  // A readiness request can take up to two seconds. Check for new input after it too.
  const stillIdle = Effect.gen(function* () {
    return (yield* desktopVetoesClear) && (yield* safeFailClosed) && (yield* idle);
  });
  const canContinue = Effect.gen(function* () {
    return (yield* enabled) && (yield* idle) && (yield* stillIdle);
  });
  const notice = (visible: boolean) => windows.sendAll(UPDATE_NOTICE, visible);
  // Existing 30-minute computer idle path (preserved intact).
  yield* Stream.concat(Stream.make(latest), changes).pipe(
    Stream.map(candidate),
    Stream.runForEach(
      Effect.fnUntraced(function* (version) {
        if (version === null) return;
        while (candidate(yield* updates.getState) === version) {
          yield* Effect.sleep("1 minute");
          if (candidate(yield* updates.getState) !== version || (yield* Ref.get(state.quitting)))
            return;
          if (
            !(yield* enabled) ||
            !(yield* idle) ||
            !(yield* updates.canAutomaticallyInstall) ||
            !(yield* stillIdle)
          )
            continue;
          if (!(yield* grace(idle, notice)) || !(yield* canContinue)) continue;
          if (now.currentTimeMillisUnsafe() - awakeSince < IDLE_SECONDS * 1000) continue;
          yield* autoInstallMutex.withPermitsIfAvailable(1)(
            updates.installPrepared(version, {
              automatic: { reason: "idle", safe: canContinue },
            }),
          );
        }
      }),
    ),
    Effect.forkScoped,
  );

  // 2-hour continuous Scient background inactivity path with zero focus theft, commit-time
  // recheck/abort on foreground return, and per-platform progressive rollout gating.
  if (Option.isSome(activityTracker)) {
    const tracker = activityTracker.value;
    yield* Stream.concat(Stream.make(bgLatest), bgChanges).pipe(
      Stream.map(candidate),
      Stream.runForEach(
        Effect.fnUntraced(function* (version) {
          if (version === null) return;
          while (candidate(yield* updates.getState) === version) {
            yield* Effect.sleep("1 minute");
            const current = yield* updates.getState;
            if (candidate(current) !== version || (yield* Ref.get(state.quitting))) return;
            if (!(yield* enabled)) continue;
            if (yield* updates.isActionActive) continue;
            if (!(yield* updates.canAutomaticallyInstall)) continue;

            const rollout = evaluateBackgroundIdleRollout({
              platform,
              arch: processArch,
              bucket: rolloutBucket,
              preparedForRestart: current.preparedForRestart === true,
              env: options?.rolloutEnv ?? hostEnv,
              ...(options?.rolloutOverrides ? { overrides: options.rolloutOverrides } : {}),
            });
            if (!rollout.allowed) continue;

            const inactiveMs = yield* tracker.backgroundInactiveMs;
            if (inactiveMs < BACKGROUND_INACTIVE_MS) continue;
            const snapshotBefore = yield* tracker.snapshot;
            if (!snapshotBefore.inBackground) continue;
            if (!(yield* desktopVetoesClear) || !(yield* safeFailClosed)) continue;

            // Recheck right after the server round-trip: abort if user returned while waiting.
            const snapshotAfter = yield* tracker.snapshot;
            if (
              !snapshotAfter.inBackground ||
              snapshotAfter.activityGeneration !== snapshotBefore.activityGeneration
            ) {
              continue;
            }

            const expectedGeneration = snapshotAfter.activityGeneration;
            const quietWindowMode = yield* captureQuietWindowMode;
            const stillSafeInBackground = Effect.gen(function* () {
              if (!(yield* enabled)) return false;
              const liveSnapshot = yield* tracker.snapshot;
              if (
                !liveSnapshot.inBackground ||
                liveSnapshot.activityGeneration !== expectedGeneration
              ) {
                return false;
              }
              if (!(yield* desktopVetoesClear)) return false;
              if (!(yield* safeFailClosed)) return false;
              // Final instantaneous check after the network veto call before commitment!
              const postCheck = yield* tracker.snapshot;
              return postCheck.inBackground && postCheck.activityGeneration === expectedGeneration;
            }).pipe(Effect.catchCause(() => Effect.succeed(false)));

            yield* autoInstallMutex.withPermitsIfAvailable(1)(
              updates.installPrepared(version, {
                automatic: {
                  reason: "background-idle",
                  safe: stillSafeInBackground,
                  preserveQuietRelaunch: true,
                  quietWindowMode,
                },
              }),
            );
          }
        }),
      ),
      Effect.forkScoped,
    );
  }
});

export const installAutomaticUpdates = makeRestartCheck.pipe(Effect.flatMap(startAutomaticUpdates));
