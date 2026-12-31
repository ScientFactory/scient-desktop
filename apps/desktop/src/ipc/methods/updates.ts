import {
  DesktopUpdateActionResultSchema,
  DesktopUpdateChannelSchema,
  DesktopUpdateCheckResultSchema,
  DesktopUpdateStateSchema,
} from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopUpdates from "../../updates/DesktopUpdates.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const getUpdateState = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.UPDATE_GET_STATE_CHANNEL,
  payload: Schema.Void,
  result: DesktopUpdateStateSchema,
  handler: Effect.fn("desktop.ipc.updates.getState")(function* () {
    const updates = yield* DesktopUpdates.DesktopUpdates;
    return yield* updates.getState;
  }),
});

export const setUpdateChannel = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.UPDATE_SET_CHANNEL_CHANNEL,
  payload: Schema.Struct({
    channel: DesktopUpdateChannelSchema,
    minimumVersion: Schema.optional(Schema.String),
  }),
  result: DesktopUpdateStateSchema,
  handler: Effect.fn("desktop.ipc.updates.setChannel")(function* ({ channel, minimumVersion }) {
    const updates = yield* DesktopUpdates.DesktopUpdates;
    return yield* updates.setChannel(channel, { minimumVersion });
  }),
});

export const downloadUpdate = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.UPDATE_DOWNLOAD_CHANNEL,
  payload: Schema.Void,
  result: DesktopUpdateActionResultSchema,
  handler: Effect.fn("desktop.ipc.updates.download")(function* () {
    const updates = yield* DesktopUpdates.DesktopUpdates;
    return yield* updates.download;
  }),
});

const InstallUpdatePayload = Schema.Union([
  Schema.UndefinedOr(Schema.String),
  Schema.Struct({
    expectedVersion: Schema.optionalKey(Schema.String),
    clickedAtMs: Schema.optionalKey(Schema.Finite),
  }),
]);

export const installUpdate = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.UPDATE_INSTALL_CHANNEL,
  /** A version installs only that downloaded build, never one that replaced it. */
  payload: InstallUpdatePayload,
  result: DesktopUpdateActionResultSchema,
  handler: Effect.fn("desktop.ipc.updates.install")(function* (payload) {
    const updates = yield* DesktopUpdates.DesktopUpdates;
    const expectedVersion = typeof payload === "string" ? payload : payload?.expectedVersion;
    const clickedAtMs =
      typeof payload === "object" && payload !== null ? payload.clickedAtMs : undefined;
    if (expectedVersion === undefined && clickedAtMs === undefined) {
      return yield* updates.install;
    }
    const installOptions = clickedAtMs === undefined ? undefined : { clickedAtMs };
    const { accepted, completed, state } = yield* updates.installPrepared(
      expectedVersion,
      installOptions,
    );
    return { accepted, completed, state };
  }),
});

export const checkForUpdate = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.UPDATE_CHECK_CHANNEL,
  payload: Schema.Void,
  result: DesktopUpdateCheckResultSchema,
  handler: Effect.fn("desktop.ipc.updates.check")(function* () {
    const updates = yield* DesktopUpdates.DesktopUpdates;
    return yield* updates.check("web-ui");
  }),
});

// SCIENT-FORK:START — shared 24h dismissal for the inline sidebar update ready card.
export const dismissUpdateReadyCard = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.UPDATE_DISMISS_READY_CARD_CHANNEL,
  payload: Schema.String,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.updates.dismissReadyCard")(function* (version) {
    const updates = yield* DesktopUpdates.DesktopUpdates;
    yield* updates.dismissReadyCard(version);
  }),
});
// SCIENT-FORK:END
