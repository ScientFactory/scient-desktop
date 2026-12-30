import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as DesktopRestartTiming from "../../app/DesktopRestartTiming.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as DesktopInstallTiming from "../../scient/installTiming/DesktopInstallTiming.ts";
import * as DesktopStartupTiming from "../../scient/startupTiming/DesktopStartupTiming.ts";
import * as DesktopUpdateCoordinator from "../../scient/updateCoordination/DesktopUpdateCoordinator.ts";
import * as BackgroundUpdatePreparation from "../../scient/updatePreparation/BackgroundUpdatePreparation.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as IpcChannels from "../channels.ts";

const Token = Schema.Struct({
  attemptId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  launchId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
});

const Interaction = Schema.Struct({
  projectControlsVisible: Schema.Boolean,
  composerUsable: Schema.Boolean,
  windowUnlocked: Schema.Boolean,
});

const isAppFrame = Effect.fn("desktop.restartReadiness.isAppFrame")(function* (
  event: DesktopIpc.DesktopIpcInvokeEvent | undefined,
) {
  if (event === undefined) return false;
  const windows = yield* (yield* ElectronWindow.ElectronWindow).appWindows;
  return windows.some(
    (window) =>
      !window.isDestroyed() &&
      window.webContents.id === event.sender.id &&
      window.webContents.mainFrame === event.senderFrame,
  );
});

export const getToken = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.GET_RESTART_READINESS_TOKEN_CHANNEL,
  payload: Schema.Void,
  result: Schema.NullOr(Token),
  handler: Effect.fn("desktop.restartReadiness.getToken")(function* (_, event) {
    if (!(yield* isAppFrame(event))) return null;
    const timing = yield* Effect.serviceOption(DesktopRestartTiming.DesktopRestartTiming);
    return Option.isSome(timing) ? yield* timing.value.readinessToken : null;
  }),
});

/**
 * Every launch's workspace readiness: it ends this launch's startup timing, and with a restart
 * token also the update restart it belongs to. True only when it completed a restart measurement.
 */
export const reportReady = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.REPORT_WORKSPACE_READY_CHANNEL,
  payload: Schema.Struct({
    attemptId: Schema.optionalKey(Token.fields.attemptId),
    launchId: Schema.optionalKey(Token.fields.launchId),
    projectRestored: Schema.Boolean,
    interaction: Schema.optionalKey(Interaction),
  }),
  result: Schema.Boolean,
  handler: Effect.fn("desktop.restartReadiness.reportReady")(function* (ack, event) {
    if (!(yield* isAppFrame(event))) return false;
    const { attemptId, launchId, projectRestored, interaction } = ack;
    const startup = yield* Effect.serviceOption(DesktopStartupTiming.DesktopStartupTiming);
    const timing = yield* Effect.serviceOption(DesktopRestartTiming.DesktopRestartTiming);
    // Both take their ready time before either logs or writes, so neither counts the other's I/O.
    const recordStartup = Option.isSome(startup)
      ? yield* startup.value.workspaceReady({ projectRestored })
      : () => Effect.void;
    const restartCompleted =
      attemptId !== undefined && launchId !== undefined && Option.isSome(timing)
        ? yield* timing.value.workspaceReady({
            attemptId,
            launchId,
            projectRestored,
            ...(interaction === undefined ? {} : { interaction }),
          })
        : false;
    yield* recordStartup(
      restartCompleted && Option.isSome(timing) ? yield* timing.value.confirmToReadyMs : undefined,
    );
    const install = yield* Effect.serviceOption(DesktopInstallTiming.DesktopInstallTiming);
    if (Option.isSome(install)) {
      yield* install.value.workspaceReady({
        restartConfirmedAt: Option.isSome(timing) ? yield* timing.value.confirmedAt : undefined,
      });
    }
    // SCIENT-FORK:START — strictly gate update session completion and backup pruning by genuine
    // target readiness. Never clear an outgoing old-version session, a mismatched attempt, or an
    // active background stage on unrelated/late/multi-window acknowledgements.
    const interactionHealthy =
      interaction === undefined ||
      (interaction.projectControlsVisible &&
        interaction.composerUsable &&
        interaction.windowUnlocked);
    const coordinator = yield* Effect.serviceOption(
      DesktopUpdateCoordinator.DesktopUpdateCoordinator,
    );
    let completedSession = false;
    if (
      Option.isSome(coordinator) &&
      interactionHealthy &&
      (restartCompleted || (attemptId === undefined && launchId === undefined))
    ) {
      completedSession = yield* coordinator.value.completeWorkspaceUsable(
        attemptId !== undefined ? { attemptId } : undefined,
      );
    }
    const backgroundPrep = yield* Effect.serviceOption(
      BackgroundUpdatePreparation.BackgroundUpdatePreparation,
    );
    if (
      Option.isSome(backgroundPrep) &&
      interactionHealthy &&
      (restartCompleted || completedSession || (attemptId === undefined && projectRestored))
    ) {
      yield* Effect.forkDetach(backgroundPrep.value.confirmRunningVersionHealthy);
    }
    // SCIENT-FORK:END
    return restartCompleted;
  }),
});

/** The restored workspace a moment after its restart completed; true only for that workspace. */
export const reportSettled = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.REPORT_WORKSPACE_SETTLED_CHANNEL,
  payload: Schema.Struct({ ...Token.fields, interaction: Interaction }),
  result: Schema.Boolean,
  handler: Effect.fn("desktop.restartReadiness.reportSettled")(function* (ack, event) {
    if (!(yield* isAppFrame(event))) return false;
    const timing = yield* Effect.serviceOption(DesktopRestartTiming.DesktopRestartTiming);
    return Option.isSome(timing) ? yield* timing.value.workspaceSettled(ack) : false;
  }),
});
