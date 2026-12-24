// SCIENT-OWNED: one desktop owner for automatic updates, including tray-only sessions.
import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ElectronPowerMonitor } from "../../electron/ElectronPowerMonitor.ts";

import { DesktopEnvironment } from "../../app/DesktopEnvironment.ts";
import { DesktopState } from "../../app/DesktopState.ts";
import { ElectronWindow } from "../../electron/ElectronWindow.ts";
import { GET_AUTOMATIC_UPDATES, SET_AUTOMATIC_UPDATES, UPDATE_NOTICE } from "../../ipc/channels.ts";
import { makeIpcMethod, makeSyncIpcMethod } from "../../ipc/DesktopIpc.ts";
import { DesktopAppSettings } from "../../settings/DesktopAppSettings.ts";
import { DesktopUpdates } from "../../updates/DesktopUpdates.ts";
import { makeRestartCheck } from "../quitGuard/quitGuard.ts";
import type { InstallSkipReason } from "../updateOutcomes/DesktopUpdateOutcomes.ts";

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
) {
  const state = yield* DesktopState;
  const updates = yield* DesktopUpdates;
  const settings = yield* DesktopAppSettings;
  const windows = yield* ElectronWindow;
  const { platform } = yield* DesktopEnvironment;

  const enabled = settings.get.pipe(Effect.map((value) => value.automaticUpdates));
  const { latest, changes } = yield* updates.subscribe;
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
      confirmed ? Effect.succeed(true) : safe,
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
    if (!(yield* safe)) return yield* skipped("work-running");
    const result = yield* updates.installPrepared(version, { automatic: { reason: "quit", safe } });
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
    return (yield* safe) && (yield* idle);
  });
  const canContinue = Effect.gen(function* () {
    return (yield* enabled) && (yield* idle) && (yield* stillIdle);
  });
  const notice = (visible: boolean) => windows.sendAll(UPDATE_NOTICE, visible);
  // Subscribe before reading the first snapshot. A stream change must never interrupt a save
  // or native handoff, so a single worker re-reads current state instead of switching fibers.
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
          yield* updates.installPrepared(version, {
            automatic: { reason: "idle", safe: canContinue },
          });
        }
      }),
    ),
    Effect.forkScoped,
  );
});

export const installAutomaticUpdates = makeRestartCheck.pipe(Effect.flatMap(startAutomaticUpdates));
