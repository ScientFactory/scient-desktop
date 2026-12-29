import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import type * as Scope from "effect/Scope";
import { msg } from "gt-i18n";

import * as Electron from "electron";

import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { makeComponentLogger } from "../app/DesktopObservability.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { m, onLocaleChange } from "../i18n/messages.ts";
// SCIENT-FORK:START — the tray follows the same startup choice as Accounts.
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopBackgroundDefault from "../scient/backgroundRunning/DesktopBackgroundDefault.ts";
import * as DesktopBackgroundFacts from "../scient/backgroundRunning/DesktopBackgroundFacts.ts";
import { backgroundRunningInEffect } from "../scient/backgroundRunning/backgroundRunningInEffect.ts";
import { isAwaitingFirstReveal } from "../scient/backgroundRunning/firstReveal.ts";
// SCIENT-FORK:END
import * as DesktopWindow from "./DesktopWindow.ts";
import { linuxTrayIconRegistered } from "./LinuxTrayHost.ts";

export class DesktopTray extends Context.Service<
  DesktopTray,
  {
    readonly initialize: Effect.Effect<void, never, Scope.Scope>;
  }
>()("@t3tools/desktop/window/DesktopTray") {}

const { logWarning } = makeComponentLogger("desktop-tray");

/** @public */
export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const assets = yield* DesktopAssets.DesktopAssets;
  const state = yield* DesktopState.DesktopState;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const electronApp = yield* ElectronApp.ElectronApp;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
  const backgroundDefault = yield* DesktopBackgroundDefault.DesktopBackgroundDefault;
  const facts = yield* DesktopBackgroundFacts.DesktopBackgroundFacts;
  const context = yield* Effect.context<never>();
  const runPromise = Effect.runPromiseWith(context);
  let tray: Electron.Tray | null = null;

  const activate = (via: DesktopBackgroundFacts.ReturnVia) => {
    void runPromise(
      desktopWindow.activate.pipe(
        Effect.provideService(DesktopBackgroundFacts.CurrentReturnVia, via),
        Effect.catchCause((cause) => logWarning("failed to focus the desktop window", { cause })),
      ),
    );
  };

  const applyContextMenu = (target: Electron.Tray) => {
    target.setContextMenu(
      Electron.Menu.buildFromTemplate([
        {
          label: m(msg`Open ${{ appName: environment.displayName }}`),
          click: () => activate("tray"),
        },
        { type: "separator" },
        {
          label: m(msg`Quit ${{ appName: environment.displayName }}`),
          click: () => {
            void runPromise(facts.trayQuitChosen.pipe(Effect.andThen(electronApp.quit)));
          },
        },
      ]),
    );
  };

  const unsubscribeLocaleChange = onLocaleChange(() => {
    if (tray === null) return;
    try {
      applyContextMenu(tray);
    } catch (error) {
      void runPromise(logWarning("failed to refresh the tray menu for locale change", { error }));
    }
  });

  const destroyTray = Effect.sync(() => {
    const previous = tray;
    tray = null;
    previous?.destroy();
  });

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      unsubscribeLocaleChange();
    }).pipe(Effect.andThen(Ref.set(state.closeToTray, false)), Effect.andThen(destroyTray)),
  );

  const applyEnabled = Effect.gen(function* () {
    if (tray !== null || environment.platform === "darwin") return;
    const iconPaths = yield* assets.iconPaths;
    // Tray icons need a real image; a missing or undecodable asset leaves the
    // feature off so window close keeps its normal quit behavior.
    const created = yield* Effect.sync(() => {
      if (environment.platform === "win32") {
        const icoPath = Option.getOrNull(iconPaths.ico);
        return icoPath === null ? null : new Electron.Tray(icoPath);
      }
      const pngPath = Option.getOrNull(iconPaths.png);
      if (pngPath === null) return null;
      const image = Electron.nativeImage.createFromPath(pngPath).resize({ width: 32, height: 32 });
      return image.isEmpty() ? null : new Electron.Tray(image);
    });
    if (created === null) {
      yield* facts.trayFailed("no-icon");
      yield* Ref.set(state.closeToTray, false);
      yield* logWarning("no tray icon image is available; close to tray stays off");
      return;
    }
    tray = created;
    tray.setToolTip(environment.displayName);
    applyContextMenu(tray);
    tray.on("click", () => activate("tray"));
    yield* Ref.set(state.closeToTray, true);
  }).pipe(
    Effect.catchCause((cause) =>
      Ref.set(state.closeToTray, false).pipe(
        Effect.andThen(
          destroyTray.pipe(
            Effect.catchCause((cleanupCause) =>
              logWarning("failed to destroy the unfinished tray", { cause: cleanupCause }),
            ),
          ),
        ),
        Effect.andThen(facts.trayFailed("error")),
        Effect.andThen(logWarning("failed to configure the system tray", { cause })),
      ),
    ),
  );

  const configureMutex = yield* Semaphore.make(1);
  // Electron looks for a tray host only when it creates the icon, so an icon older than the host
  // never shows up there.
  const restoreIcon = Effect.gen(function* () {
    if (tray === null || (yield* linuxTrayIconRegistered)) return;
    yield* destroyTray;
    yield* applyEnabled;
  }).pipe(
    configureMutex.withPermits(1),
    Effect.catchCause((cause) =>
      Ref.set(state.closeToTray, false).pipe(
        Effect.andThen(logWarning("failed to restore the tray icon", { cause })),
      ),
    ),
    Effect.withSpan("desktop.tray.restoreIcon"),
  );
  yield* Ref.set(state.restoreTrayIcon, restoreIcon);

  // SCIENT-FORK:START — saving the switch changes the next launch only. The server's
  // keychain policy, Quit and window closing use this same value for the whole process.
  return DesktopTray.of({
    initialize: Effect.gen(function* () {
      const enabled = yield* backgroundRunningInEffect.pipe(
        Effect.provideService(DesktopState.DesktopState, state),
        Effect.provideService(DesktopBackgroundDefault.DesktopBackgroundDefault, backgroundDefault),
        Effect.provideService(DesktopAppSettings.DesktopAppSettings, appSettings),
      );
      if (enabled) yield* applyEnabled;
      // Clerk reveals loaded windows. Only DesktopWindow can retry a failed first load.
      yield* electronApp.on("second-instance", () => {
        void runPromise(
          Effect.gen(function* () {
            if (!(yield* Ref.get(state.background))) return;
            const window = yield* electronWindow.currentMainOrFirst;
            if (Option.isNone(window) || isAwaitingFirstReveal(window.value))
              activate("second-launch");
          }),
        );
      });
      const choice = (yield* appSettings.get).keepRunningInBackground;
      yield* facts.summaries(Effect.succeed(choice));
    }).pipe(Effect.withSpan("desktop.tray.initialize")),
  });
  // SCIENT-FORK:END
});

export const layer = Layer.effect(DesktopTray, make);
