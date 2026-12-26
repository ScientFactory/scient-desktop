// SCIENT-OWNED: one per-machine choice for the tray, window closing and account keychain deferral.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  GET_KEEP_RUNNING_IN_BACKGROUND_CHANNEL,
  SET_KEEP_RUNNING_IN_BACKGROUND_CHANNEL,
} from "../../ipc/channels.ts";
import { makeIpcMethod, makeSyncIpcMethod } from "../../ipc/DesktopIpc.ts";
import * as DesktopAppSettings from "../../settings/DesktopAppSettings.ts";
import * as DesktopBackgroundDefault from "./DesktopBackgroundDefault.ts";
import * as DesktopBackgroundFacts from "./DesktopBackgroundFacts.ts";

export const getKeepRunningInBackground = makeSyncIpcMethod({
  channel: GET_KEEP_RUNNING_IN_BACKGROUND_CHANNEL,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.backgroundRunning.get")(function* () {
    const settings = yield* (yield* DesktopAppSettings.DesktopAppSettings).get;
    const { enabledByDefault } = yield* DesktopBackgroundDefault.DesktopBackgroundDefault;
    return DesktopAppSettings.keepsRunningInBackground(settings, enabledByDefault);
  }),
});

export const setKeepRunningInBackground = makeIpcMethod({
  channel: SET_KEEP_RUNNING_IN_BACKGROUND_CHANNEL,
  payload: Schema.Boolean,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.backgroundRunning.set")(function* (enabled) {
    const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
    const previous = (yield* appSettings.get).keepRunningInBackground;
    const { changed } = yield* appSettings.setKeepRunningInBackground(enabled);
    if (changed)
      yield* (yield* DesktopBackgroundFacts.DesktopBackgroundFacts).settingChanged({
        enabled,
        previous,
      });
  }),
});
