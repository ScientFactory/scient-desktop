// oxlint-disable effecttsgo/node-builtin-import -- A regular, user-controlled Chrome window outlives the IPC call.
import * as NodeChildProcess from "node:child_process";
import { app } from "electron";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopIpc from "../ipc/DesktopIpc.ts";
import * as Channels from "../ipc/channels.ts";
import { BROWSER_IMPORT_SOURCES, sourcePathContext } from "../preview/BrowserImport/Sources.ts";
import { installedChromiumBrowsers } from "./accounts/chromeWindow.ts";
import { appWindowForSender } from "./multiWindow/appWindows.ts";
import { createProviderReturns } from "./providerReturn.ts";
import {
  signInProfiles,
  signInChromeArgs,
  isDefaultChrome,
  raiseSignInChrome,
} from "./providerBrowserArgs.ts";

// Read display names only. Never connect to a browser, import cookies or count passwords.
const chrome = Effect.gen(function* () {
  const context = yield* sourcePathContext;
  const browser = installedChromiumBrowsers({
    platform: context.platform,
    env: yield* HostProcess.Environment,
    home: context.home,
  }).find((b) => b.name === "Chrome");
  if (!browser) return null;
  const source = BROWSER_IMPORT_SOURCES.find((s) => s.id === "chrome");
  const root =
    source?.userDataDirectory(context) ?? source?.windowsImportBlock?.userDataDirectory(context);
  const fs = yield* FileSystem.FileSystem;
  const raw = root
    ? yield* fs
        .readFileString(context.path.join(root, "Local State"))
        .pipe(Effect.orElseSucceed(() => ""))
    : "";
  return {
    platform: context.platform,
    executable: browser.executable,
    profiles: signInProfiles(raw),
  };
});

export const providerSignInBrowsers = DesktopIpc.makeIpcMethod({
  channel: Channels.PROVIDER_SIGN_IN_BROWSERS,
  payload: Schema.Undefined,
  result: Schema.NullOr(
    Schema.Struct({
      defaultChrome: Schema.Boolean,
      profiles: Schema.Array(Schema.Struct({ name: Schema.String, directory: Schema.String })),
    }),
  ),
  handler: Effect.fn("desktop.signIn.browsers")(function* () {
    const found = yield* chrome;
    if (!found) return null;
    const name = yield* Effect.try({
      try: () => app.getApplicationNameForProtocol("https:"),
      catch: () => "no default",
    }).pipe(Effect.orElseSucceed(() => ""));
    return { profiles: found.profiles, defaultChrome: isDefaultChrome(name) };
  }),
});
export const openProviderChrome = DesktopIpc.makeIpcMethod({
  channel: Channels.OPEN_PROVIDER_CHROME,
  payload: Schema.Struct({
    url: Schema.String.check(Schema.isMaxLength(16384)),
    directory: Schema.NullOr(Schema.String),
  }),
  result: Schema.Boolean,
  handler: Effect.fn("desktop.signIn.openChrome")(function* (input, event) {
    const win = yield* appWindowForSender(yield* ElectronWindow.ElectronWindow, event?.sender.id);
    if (Option.isNone(win)) return false;
    const found = yield* chrome;
    if (!found || win.value.isDestroyed()) return false;
    const args = signInChromeArgs(
      input.url,
      input.directory,
      found.profiles,
      win.value.getBounds(),
    );
    if (!args) return false;
    return yield* Effect.tryPromise({
      try: () =>
        new Promise<boolean>((resolve) => {
          const child = NodeChildProcess.spawn(found.executable, args, {
            detached: true,
            stdio: "ignore",
          });
          child.once("error", () => resolve(false));
          child.once("spawn", () => {
            child.unref();
            resolve(true);
            raiseSignInChrome(found.platform, (script) => {
              NodeChildProcess.execFile(
                "/usr/bin/osascript",
                ["-l", "JavaScript", "-e", script],
                { timeout: 1500 },
                () => {},
              );
            });
          });
        }),
      catch: () => "unavailable",
    }).pipe(Effect.orElseSucceed(() => false));
  }),
});

const pending = new WeakMap<Electron.BrowserWindow, ReturnType<typeof createProviderReturns>>();

export const completeProviderReturn = DesktopIpc.makeIpcMethod({
  channel: Channels.COMPLETE_PROVIDER_RETURN,
  payload: Schema.Struct({
    url: Schema.String.check(Schema.isMaxLength(160)),
    connected: Schema.Boolean,
  }),
  result: Schema.Void,
  handler: Effect.fn("desktop.signIn.complete")(function* (input, event) {
    const sender = yield* appWindowForSender(
      yield* ElectronWindow.ElectronWindow,
      event?.sender.id,
    );
    if (Option.isNone(sender)) return;
    pending.get(sender.value)?.complete(input.url, input.connected);
  }),
});
export const prepareProviderReturn = DesktopIpc.makeIpcMethod({
  channel: Channels.PREPARE_PROVIDER_RETURN,
  payload: Schema.Undefined,
  result: Schema.NullOr(Schema.String),
  handler: Effect.fn("desktop.signIn.return")(function* (_, event) {
    const windows = yield* ElectronWindow.ElectronWindow;
    const sender = yield* appWindowForSender(windows, event?.sender.id);
    if (Option.isNone(sender)) return null;
    const win = sender.value;
    if (win.isDestroyed()) return null;
    let returns = pending.get(win);
    if (!returns) {
      const run = Effect.runPromiseWith(yield* Effect.context<never>());
      returns = createProviderReturns(() => {
        if (!win.isDestroyed()) void run(windows.reveal(win)).catch(() => undefined);
      });
      pending.set(win, returns);
      win.once("closed", returns.close);
    }
    return yield* Effect.tryPromise({
      try: returns.prepare,
      catch: () => "unavailable",
    }).pipe(Effect.orElseSucceed(() => null));
  }),
});
