import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import * as DesktopConnectionCatalogStore from "../../app/DesktopConnectionCatalogStore.ts";
// SCIENT-FORK:START — several app windows share one desktop process.
import { notifyOtherWindows } from "../../scient/multiWindow/notifyOtherWindows.ts";
// SCIENT-FORK:END
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as SshOnboardingClaims from "../SshOnboardingClaims.ts";

export const getConnectionCatalog = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.GET_CONNECTION_CATALOG_CHANNEL,
  payload: Schema.Void,
  result: Schema.NullOr(Schema.String),
  handler: Effect.fn("desktop.ipc.connectionCatalog.get")(function* () {
    const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
    return Option.getOrNull(yield* store.get);
  }),
});

export const setConnectionCatalog = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SET_CONNECTION_CATALOG_CHANNEL,
  payload: Schema.Union([
    Schema.String,
    Schema.Struct({ catalog: Schema.String, sshTunnelClaim: Schema.String }),
  ]),
  result: Schema.Boolean,
  // SCIENT-FORK:START — other windows drop their cached catalog; it holds credentials, so
  // the message carries none.
  handler: Effect.fn("desktop.ipc.connectionCatalog.set")(function* (input, event) {
    const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
    let stored: boolean;
    if (typeof input === "string") {
      stored = yield* store.set(input);
    } else {
      const renderer =
        event === undefined ? undefined : Electron.webContents.fromId(event.sender.id);
      if (renderer === undefined) return false;
      stored = yield* SshOnboardingClaims.save(
        renderer,
        input.sshTunnelClaim,
        store.set(input.catalog),
      );
    }
    if (stored) yield* notifyOtherWindows(event, IpcChannels.CONNECTION_CATALOG_CHANGED_CHANNEL);
    return stored;
  }),
  // SCIENT-FORK:END
});
