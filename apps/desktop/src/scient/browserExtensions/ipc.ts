import * as Electron from "electron";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import { ElectronWindow } from "../../electron/ElectronWindow.ts";
import {
  BROWSER_EXTENSIONS_CHANGED_CHANNEL,
  BROWSER_EXTENSIONS_CHANNEL,
  BROWSER_EXTENSIONS_STORE_CHANNEL,
  PREVIEW_OPEN_LINK_CHANNEL,
} from "../../ipc/channels.ts";
import { makeIpcMethod } from "../../ipc/DesktopIpc.ts";
import { resolvePartitionScope } from "../../ipc/methods/preview.ts";
import { PreviewManager } from "../../preview/Manager.ts";
import { accountsSessionIdentity } from "../accounts/sessionIdentity.ts";
import { appWindowForSender } from "../multiWindow/appWindows.ts";
import { previewTab, pressPreviewTab, previewTabs } from "../multiWindow/previewTabs.ts";
import { makeChromeApi } from "./chromeApi.ts";
import { browserExtensions, startBrowserExtensions } from "./current.ts";
import { isExtensionId } from "./store.ts";
import { STORE_ORIGIN, storePageInfo } from "./storePage.ts";

/** For a whole package, which can be tens of megabytes. */
const DOWNLOAD_MS = 5 * 60_000;

/**
 * What the Chrome Web Store's page asks, from a tab: only its own top page, in a profile that
 * keeps its data. Pressing "Add to Chrome" there is the person's choice, as the menu's is.
 */
async function answerStorePage(event: Electron.IpcMainInvokeEvent, raw: unknown) {
  const tab = previewTabs().find(({ guest }) => guest === event.sender);
  const frame = event.senderFrame;
  const identity = tab && accountsSessionIdentity(tab.guest.session);
  const extensions = browserExtensions();
  if (!tab || !frame || frame !== event.sender.mainFrame || frame.origin !== STORE_ORIGIN)
    return undefined;
  const { action, id, on, manifest } = (raw ?? {}) as Record<string, unknown>;
  if (!extensions || !identity?.persistent)
    return action === "status" ? "blocked_by_policy" : undefined;
  const { session } = tab.guest;
  const profile = { environmentId: identity.environmentId, profileId: identity.profileId };
  const added = await extensions.added(profile);
  if (action === "added") return added.map(storePageInfo);
  if (typeof id !== "string" || !isExtensionId(id)) return undefined;
  const has = added.find((each) => each.id === id);
  if (action === "status") {
    if (has) return has.on ? "enabled" : "disabled";
    const version =
      typeof manifest === "string" ? /"manifest_version"\s*:\s*(\d+)/.exec(manifest) : null;
    return version && version[1] !== "3" ? "deprecated_manifest_version" : "installable";
  }
  if (action === "add") {
    if (!(await extensions.set(session, profile, id, "on"))) return undefined;
    const now = (await extensions.added(profile)).find((each) => each.id === id);
    return now && storePageInfo(now);
  }
  if (action === "set")
    return await extensions.set(session, profile, id, on === true ? "on" : "off");
  if (action === "remove") return await extensions.set(session, profile, id, "absent");
  return undefined;
}

/** New versions are looked for a while after the app starts, then a few times a day. */
const UPDATE_AFTER = "2 minutes";
const UPDATE_EVERY = "6 hours";

/** Before any page opens: extensions need the app's folders and its windows. */
export const installBrowserExtensions = Effect.fn("desktop.ipc.browserExtensions.install")(
  function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const run = Effect.runForkWith(yield* Effect.context<never>());
    startBrowserExtensions({
      makeApi: makeChromeApi,
      stateDir: environment.stateDir,
      preloadPath: environment.browserExtensionPreloadPath,
      chromeVersion: process.versions.chrome,
      offerStore: (session) =>
        void session.registerPreloadScript({
          id: "scient-web-store",
          type: "frame",
          filePath: environment.browserExtensionPreloadPath,
          includeGlobs: [`${STORE_ORIGIN}/*`],
        }),
      download: (url) =>
        Electron.net.fetch(url, {
          credentials: "omit",
          signal: AbortSignal.timeout(DOWNLOAD_MS),
        }),
      openPage: ({ tabId, guest, window }, url) =>
        window.webContents.send(PREVIEW_OPEN_LINK_CHANNEL, {
          tabId,
          url,
          background: false,
          profileId: accountsSessionIdentity(guest.session)?.profileId,
        }),
      warn: (message, cause) =>
        void run(Effect.logWarning(`Browser extensions: ${message}`, { cause })),
      onChange: () => {
        for (const window of new Set(previewTabs().map((tab) => tab.window)))
          window.webContents.send(BROWSER_EXTENSIONS_CHANGED_CHANNEL);
      },
    });
    // The app's own guard admits only its windows; this one answers the store's page in a tab.
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        Electron.ipcMain.handle(BROWSER_EXTENSIONS_STORE_CHANNEL, (event, raw) =>
          answerStorePage(event, raw).catch(() => undefined),
        ),
      ),
      () => Effect.sync(() => Electron.ipcMain.removeHandler(BROWSER_EXTENSIONS_STORE_CHANNEL)),
    );
    yield* Effect.promise(async () => browserExtensions()?.update()).pipe(
      Effect.delay(UPDATE_AFTER),
      Effect.repeat(Schedule.spaced(UPDATE_EVERY)),
      Effect.forkScoped,
    );
  },
);

const Profile = { environmentId: Schema.String, profileId: Schema.String };
const Status = Schema.Literals(["absent", "off", "on"]);
const number = Schema.Finite;

export const browserExtensionsRequest = makeIpcMethod({
  channel: BROWSER_EXTENSIONS_CHANNEL,
  payload: Schema.Union([
    Schema.Struct({
      action: Schema.Literal("list"),
      ...Profile,
      tabId: Schema.optional(Schema.String),
    }),
    Schema.Struct({
      action: Schema.Literal("set"),
      ...Profile,
      id: Schema.String,
      status: Status,
    }),
    Schema.Struct({ action: Schema.Literal("reload"), ...Profile }),
    Schema.Struct({
      action: Schema.Literal("press"),
      tabId: Schema.String,
      id: Schema.String,
      anchor: Schema.Struct({ x: number, y: number, width: number, height: number }),
    }),
  ]),
  result: Schema.Unknown,
  handler: Effect.fn("desktop.ipc.browserExtensions")(function* (input, event) {
    const owner = yield* appWindowForSender(yield* ElectronWindow, event?.sender.id);
    const extensions = browserExtensions();
    if (Option.isNone(owner) || !extensions) return undefined;
    if (input.action === "press") {
      if (previewTab(input.tabId)?.window !== owner.value) return undefined;
      pressPreviewTab(input.tabId);
      const zoom = owner.value.webContents.getZoomFactor();
      const { x, y, width, height } = input.anchor;
      return yield* Effect.promise(() =>
        extensions
          .press(input.tabId, input.id, {
            x: Math.round(x * zoom),
            y: Math.round(y * zoom),
            width: Math.round(width * zoom),
            height: Math.round(height * zoom),
          })
          .catch(() => undefined),
      );
    }
    const { environmentId, profileId } = input;
    const { scope, persistent, namespace } = resolvePartitionScope(environmentId, profileId);
    // Electron loads no extension in a session that keeps nothing.
    if (!persistent) return input.action === "list" ? [] : false;
    const manager = yield* PreviewManager;
    const session = yield* manager.getBrowserSession(scope, persistent, namespace);
    const profile = { environmentId, profileId };
    if (input.action === "reload") return extensions.reloadPages(session);
    return yield* Effect.promise<unknown>(() =>
      input.action === "list"
        ? extensions.list(session, profile, input.tabId)
        : extensions.set(session, profile, input.id, input.status),
    );
  }),
});
