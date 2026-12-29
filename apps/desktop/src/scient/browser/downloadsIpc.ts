import {
  BrowserDownloadsReply,
  BrowserDownloadsRequest,
} from "@t3tools/contracts/scient/browserDownloads";
import * as Effect from "effect/Effect";

import { ElectronWindow } from "../../electron/ElectronWindow.ts";
import {
  BROWSER_DOWNLOADS_CHANGED_CHANNEL,
  BROWSER_DOWNLOADS_CHANNEL,
} from "../../ipc/channels.ts";
import * as DesktopIpc from "../../ipc/DesktopIpc.ts";
import { resolvePartitionScope } from "../../ipc/methods/preview.ts";
import { BrowserDownloads } from "./BrowserDownloads.ts";
import { ownerKeyProfile } from "./downloadList.ts";

/** Windows name a profile and a row. Paths stay in main, which also picks the current generation. */
const requestDownloads = DesktopIpc.makeIpcMethod({
  channel: BROWSER_DOWNLOADS_CHANNEL,
  payload: BrowserDownloadsRequest,
  result: BrowserDownloadsReply,
  handler: Effect.fn("desktop.ipc.browserDownloads")(function* (request) {
    const { list } = yield* BrowserDownloads;
    if (request.action === "forget") {
      // Every generation, in every environment: a removed profile's id is never used again.
      list.forget((key) => ownerKeyProfile(key) === request.profileId);
      return { done: true, downloads: [] };
    }
    const { scope, persistent } = resolvePartitionScope(request.environmentId, request.profileId);
    return yield* Effect.promise(() => list.request({ key: scope, persistent }, request));
  }),
});

export const installBrowserDownloadsIpc = Effect.fn("desktop.ipc.installBrowserDownloads")(
  function* () {
    const ipc = yield* DesktopIpc.DesktopIpc;
    const { list } = yield* BrowserDownloads;
    const electronWindow = yield* ElectronWindow;
    const context = yield* Effect.context();
    const runFork = Effect.runForkWith(context);
    yield* ipc.handle(requestDownloads);
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        list.onChange(
          () => void runFork(electronWindow.sendAll(BROWSER_DOWNLOADS_CHANGED_CHANNEL)),
        ),
      ),
      (stop) => Effect.sync(stop),
    );
  },
);
