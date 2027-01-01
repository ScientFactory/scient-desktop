import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import type * as Electron from "electron";

import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronTheme from "../electron/ElectronTheme.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopLifecycle from "./DesktopLifecycle.ts";
import * as DesktopShutdown from "./DesktopShutdown.ts";
import * as DesktopState from "./DesktopState.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopBackgroundDefault from "../scient/backgroundRunning/DesktopBackgroundDefault.ts";
import * as DesktopBackgroundFacts from "../scient/backgroundRunning/DesktopBackgroundFacts.ts";
import { backgroundRunningInEffect } from "../scient/backgroundRunning/backgroundRunningInEffect.ts";
import { authorizedUpdaterQuit } from "../scient/updatePreparation/BackgroundUpdatePreparation.ts";
import { makeHarness } from "../updates/updatesTestHarness.ts";
import { vi } from "vite-plus/test";

const quitGuard = vi.hoisted(() => ({
  prompt: "none" as "none" | "confirmed" | "cancelled",
  sources: [] as Array<"reported" | "read" | "update" | "unsaved">,
  second: "cancelled" as "confirmed" | "cancelled",
  /** While set, the check waits on it, as a person deciding in the dialog. */
  gate: undefined as Promise<void> | undefined,
}));
vi.mock("../scient/quitGuard/quitGuard.ts", () => ({
  confirmQuitStopsRunningWork: async (source: "reported" | "read" | "update" | "unsaved") => {
    quitGuard.sources.push(source);
    await quitGuard.gate;
    return source === "update" || source === "unsaved" ? quitGuard.second : quitGuard.prompt;
  },
}));

const announced = vi.hoisted(() => ({ by: () => {} }));
vi.mock("../scient/quitGuard/announceQuit.ts", async () => {
  const { sync } = await import("effect/Effect");
  return { announceQuit: sync(() => announced.by()) };
});

/** This computer's background default; a Linux desktop has a tray area only when told so. */
const layerBackgroundDefault = (platform: NodeJS.Platform, linuxTrayHost = false) =>
  DesktopBackgroundDefault.layerTest(
    DesktopBackgroundDefault.enabledByDefault(platform, linuxTrayHost),
  );

/** Background facts the lifecycle records, kept in memory. */
function layerBackgroundFacts(
  platform: NodeJS.Platform,
  recorded: Array<Readonly<Record<string, string | number | boolean>>>,
  onRecord: Effect.Effect<void> = Effect.void,
) {
  return Layer.effect(
    DesktopBackgroundFacts.DesktopBackgroundFacts,
    DesktopBackgroundFacts.make({
      platform,
      enabledByDefault: DesktopBackgroundDefault.enabledByDefault(platform, false),
      record: (_name, properties) =>
        Effect.sync(() => void recorded.push(properties)).pipe(Effect.andThen(onRecord)),
    }),
  );
}

function layerElectronApp(
  appListeners: Map<string, (...args: readonly unknown[]) => void>,
  quit: Effect.Effect<void> = Effect.void,
  exit: (code: number) => Effect.Effect<void> = () => Effect.void,
  relaunch: (options: Electron.RelaunchOptions) => Effect.Effect<void> = () => Effect.void,
  releaseSingleInstanceLock: Effect.Effect<void> = Effect.void,
) {
  const registerListener = (eventName: string, listener: (...args: readonly unknown[]) => void) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        appListeners.set(eventName, listener);
      }),
      () =>
        Effect.sync(() => {
          appListeners.delete(eventName);
        }),
    ).pipe(Effect.asVoid);

  return Layer.succeed(ElectronApp.ElectronApp, {
    metadata: Effect.die("unexpected metadata read"),
    systemLocale: Effect.succeed("en-US"),
    preferredSystemLanguages: Effect.succeed(["en-US"]),
    whenReady: Effect.void,
    requestSingleInstanceLock: () => Effect.succeed(true),
    releaseSingleInstanceLock,
    emitBeforeQuitForUpdate: Effect.sync(() => {
      appListeners.get("before-quit-for-update")?.();
    }),
    quit,
    exit,
    relaunch,
    setPath: () => Effect.void,
    setName: () => Effect.void,
    setAboutPanelOptions: () => Effect.void,
    setAppUserModelId: () => Effect.void,
    getAppMetrics: Effect.succeed([]),
    setDockIcon: () => Effect.void,
    appendCommandLineSwitch: () => Effect.void,
    removeCommandLineSwitch: () => Effect.void,
    onBeforeQuitForUpdate: (listener) => registerListener("before-quit-for-update", listener),
    on: (eventName, listener) =>
      registerListener(eventName, listener as unknown as (...args: readonly unknown[]) => void),
  } satisfies ElectronApp.ElectronApp["Service"]);
}

const layerElectronTheme = Layer.succeed(ElectronTheme.ElectronTheme, {
  shouldUseDarkColors: Effect.succeed(false),
  setSource: () => Effect.void,
  onUpdated: () => Effect.void,
});

function layerElectronWindow(
  destroyAll: Effect.Effect<void> = Effect.void,
  currentMainOrFirst: Effect.Effect<Option.Option<Electron.BrowserWindow>> = Effect.die(
    "unexpected current window read",
  ),
) {
  return Layer.succeed(ElectronWindow.ElectronWindow, {
    create: () => Effect.die("unexpected window creation"),
    main: Effect.die("unexpected main window read"),
    appWindows: Effect.die("unexpected app window read"),
    currentMainOrFirst,
    focusedMainOrFirst: Effect.die("unexpected focused window read"),
    setMain: () => Effect.void,
    clearMain: () => Effect.void,
    prepareReveal: () => Effect.succeed(false),
    reveal: () => Effect.void,
    sendAll: () => Effect.void,
    destroyAll,
    syncAllAppearance: () => Effect.void,
  });
}

function layerDesktopWindow(
  input: {
    readonly activate?: Effect.Effect<void>;
    readonly flushMainWindowBounds?: Effect.Effect<void>;
    readonly showConnectingSplash?: Effect.Effect<void>;
  } = {},
) {
  return Layer.succeed(DesktopWindow.DesktopWindow, {
    createMain: Effect.die("unexpected window creation"),
    ensureMain: Effect.die("unexpected window creation"),
    revealOrCreateMain: Effect.die("unexpected window creation"),
    activate: input.activate ?? Effect.void,
    createMainIfBackendReady: Effect.void,
    showConnectingSplash: input.showConnectingSplash ?? Effect.void,
    handleBackendReady: () => Effect.void,
    handleBackendNotReady: Effect.void,
    flushMainWindowBounds: input.flushMainWindowBounds ?? Effect.void,
    prepareCaptureReveal: Effect.void,
    activateForCapture: Effect.void,
    workingThreadPopout: Effect.succeedNone,
    dispatchMenuAction: () => Effect.void,
    dispatchSnapShotEvent: () => Effect.void,
    zoomMain: () => Effect.void,
    allowThreadPopout: () => Effect.void,
    revealThreadPopout: () => Effect.void,
    threadPopout: () => Effect.succeedNone,
    runMainContentsCommand: () => Effect.void,
    syncAppearance: Effect.void,
    setQuietRelaunchMode: () => Effect.void,
    openNewWindow: () => Effect.die("unexpected window creation"),
  });
}

describe("Scient DesktopLifecycle background running", () => {
  it.effect.each(["darwin", "win32"] as const)(
    "allows a prepared updater quit on %s without asking to quit again",
    (platform) => {
      const { layer } = makeHarness({ platform });
      const listeners = new Map<string, (...args: readonly unknown[]) => void>();
      const events: string[] = [];
      const app = layerElectronApp(
        listeners,
        Effect.sync(() => {
          events.push("quit");
          listeners.get("before-quit")?.({ preventDefault: () => events.push("prevented") });
        }),
        undefined,
        undefined,
        Effect.sync(() => {
          events.push("release");
        }),
      );
      return Effect.gen(function* () {
        const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
        yield* lifecycle.register(Effect.succeed(true));
        assert.isTrue(listeners.has("before-quit"));
        yield* authorizedUpdaterQuit(yield* ElectronApp.ElectronApp);
        assert.deepEqual(events, ["release", "quit"]);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(
            layer,
            DesktopLifecycle.layer(() => {}),
            DesktopShutdown.layer,
            layerBackgroundDefault(platform),
            app,
            layerElectronTheme,
            layerDesktopWindow(),
          ),
        ),
      );
    },
  );

  it.effect("keeps the Windows profile lock until the native updater commits to quit", () => {
    const { layer } = makeHarness({ platform: "win32" });
    const listeners = new Map<string, (...args: readonly unknown[]) => void>();
    let released = 0;
    const app = layerElectronApp(
      listeners,
      undefined,
      undefined,
      undefined,
      Effect.sync(() => {
        released += 1;
      }),
    );
    return Effect.gen(function* () {
      const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
      yield* lifecycle.register(Effect.succeed(true));
      assert.equal(released, 0);
      listeners.get("before-quit-for-update")?.();
      assert.equal(released, 1);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          layer,
          DesktopLifecycle.layer(() => {}),
          DesktopShutdown.layer,
          layerBackgroundDefault("win32"),
          app,
          layerElectronTheme,
          layerDesktopWindow(),
        ),
      ),
    );
  });

  const closeLastWindow = Effect.fn("test.closeLastWindow")(function* (
    platform: NodeJS.Platform,
    keepRunningInBackground: boolean | null,
    expectQuit: boolean,
    linuxTrayHost = false,
    trayReady = true,
  ) {
    const appListeners = new Map<string, (...args: readonly unknown[]) => void>();
    const quitRequested = yield* Deferred.make<void>();
    const layer = DesktopLifecycle.layer(() => {}).pipe(
      Layer.provideMerge(
        layerElectronApp(
          appListeners,
          Deferred.succeed(quitRequested, undefined).pipe(Effect.asVoid),
        ),
      ),
      Layer.provideMerge(layerElectronTheme),
      Layer.provideMerge(layerElectronWindow()),
      Layer.provideMerge(layerDesktopWindow()),
      Layer.provideMerge(
        Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
          platform,
          isDevelopment: false,
          appImagePath: Option.none(),
        } as DesktopEnvironment.DesktopEnvironment["Service"]),
      ),
      Layer.provideMerge(DesktopShutdown.layer),
      Layer.provideMerge(DesktopState.layer),
      Layer.provideMerge(
        DesktopAppSettings.layerTest({
          ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
          keepRunningInBackground,
        }),
      ),
      Layer.provideMerge(layerBackgroundDefault(platform, linuxTrayHost)),
    );
    return yield* Effect.scoped(
      Effect.gen(function* () {
        yield* (yield* DesktopLifecycle.DesktopLifecycle).register(Effect.succeed(false));
        const state = yield* DesktopState.DesktopState;
        yield* Ref.set(state.closeToTray, trayReady);
        appListeners.get("window-all-closed")?.();
        if (expectQuit) yield* Deferred.await(quitRequested);
        else yield* Effect.yieldNow;
        return {
          background: yield* Ref.get(state.background),
          quit: yield* Deferred.isDone(quitRequested),
        };
      }),
    ).pipe(Effect.provide(layer));
  });

  it.effect.each([
    { platform: "win32", keepRunningInBackground: null, source: "read" },
    { platform: "linux", keepRunningInBackground: null, source: "reported" },
    { platform: "linux", keepRunningInBackground: null, linuxTrayHost: true, source: "read" },
    { platform: "win32", keepRunningInBackground: false, source: "reported" },
    { platform: "linux", keepRunningInBackground: true, source: "read" },
    { platform: "darwin", keepRunningInBackground: null, source: "read" },
    { platform: "darwin", keepRunningInBackground: false, source: "reported", confirmed: true },
    { platform: "darwin", keepRunningInBackground: false, source: "reported", second: "confirmed" },
    { platform: "darwin", keepRunningInBackground: false, source: "reported", second: "cancelled" },
    {
      platform: "darwin",
      keepRunningInBackground: false,
      source: "reported",
      second: "confirmed",
      duringSave: "update",
    },
    {
      platform: "darwin",
      keepRunningInBackground: false,
      source: "reported",
      second: "cancelled",
      duringSave: "unsaved",
    },
  ] satisfies ReadonlyArray<{
    platform: NodeJS.Platform;
    keepRunningInBackground: boolean | null;
    linuxTrayHost?: boolean;
    source: "reported" | "read";
    confirmed?: boolean;
    second?: "confirmed" | "cancelled";
    duringSave?: "update" | "unsaved";
  }>)("Quit reads running work only while background running is in effect: %o", (scenario) =>
    Effect.gen(function* () {
      const { platform, keepRunningInBackground, source } = scenario;
      const linuxTrayHost = "linuxTrayHost" in scenario && scenario.linuxTrayHost;
      const confirmed = "confirmed" in scenario && scenario.confirmed;
      const hooks: boolean[] = [];
      const appListeners = new Map<string, (...args: readonly unknown[]) => void>();
      const layer = DesktopLifecycle.layer(() => {}).pipe(
        Layer.provideMerge(layerElectronApp(appListeners)),
        Layer.provideMerge(layerElectronTheme),
        Layer.provideMerge(layerElectronWindow(Effect.void, Effect.succeedSome({} as never))),
        Layer.provideMerge(layerDesktopWindow()),
        Layer.provideMerge(
          Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
            platform,
            isDevelopment: false,
            appImagePath: Option.none(),
          } as DesktopEnvironment.DesktopEnvironment["Service"]),
        ),
        Layer.provideMerge(DesktopShutdown.layer),
        Layer.provideMerge(DesktopState.layer),
        Layer.provideMerge(
          DesktopAppSettings.layerTest({
            ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
            keepRunningInBackground,
          }),
        ),
        Layer.provideMerge(layerBackgroundDefault(platform, linuxTrayHost)),
      );
      const second = "second" in scenario ? scenario.second : undefined;
      const duringSave = "duringSave" in scenario ? scenario.duringSave : undefined;
      quitGuard.second = second ?? "cancelled";
      quitGuard.prompt = second ? "none" : confirmed ? "confirmed" : "cancelled";
      quitGuard.sources.length = 0;
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* (yield* DesktopLifecycle.DesktopLifecycle).register(Effect.succeed(false));
          const desktop = yield* DesktopState.DesktopState;
          if (duringSave) yield* Ref.set(desktop.quitting, true);
          yield* Ref.set(desktop.updateOnQuit, (choice) =>
            Effect.sync(() => {
              hooks.push(choice);
              if (duringSave === "unsaved") return "unsaved" as const;
              if (second && !choice) return "confirm" as const;
              return "cancel" as const;
            }),
          );
          appListeners.get("before-quit")?.({ preventDefault: () => {} } as Electron.Event);
          const settled = Promise.withResolvers<void>();
          setImmediate(settled.resolve);
          yield* Effect.promise(() => settled.promise);
        }),
      ).pipe(
        Effect.provide(layer),
        Effect.ensuring(Effect.sync(() => (quitGuard.prompt = "none"))),
      );
      assert.deepEqual(
        quitGuard.sources,
        duringSave ? [duringSave] : second ? [source, "update"] : [source],
      );
      assert.deepEqual(
        hooks,
        second ? (second === "confirmed" ? [false, true] : [false]) : confirmed ? [true] : [],
      );
    }),
  );

  it.effect("tells the pages that Scient quits before their windows are destroyed", () =>
    Effect.gen(function* () {
      const events: string[] = [];
      announced.by = () => events.push("announce");
      const appListeners = new Map<string, (...args: readonly unknown[]) => void>();
      const quitRequested = yield* Deferred.make<void>();
      const layer = DesktopLifecycle.layer(() => {}).pipe(
        Layer.provideMerge(
          layerElectronApp(
            appListeners,
            Deferred.succeed(quitRequested, undefined).pipe(Effect.asVoid),
          ),
        ),
        Layer.provideMerge(layerElectronTheme),
        Layer.provideMerge(layerElectronWindow(Effect.sync(() => void events.push("destroy")))),
        Layer.provideMerge(layerDesktopWindow()),
        Layer.provideMerge(
          Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
            platform: "linux",
            isDevelopment: false,
            appImagePath: Option.none(),
          } as DesktopEnvironment.DesktopEnvironment["Service"]),
        ),
        Layer.provideMerge(DesktopShutdown.layer),
        Layer.provideMerge(DesktopState.layer),
        Layer.provideMerge(DesktopAppSettings.layerTest()),
        Layer.provideMerge(layerBackgroundDefault("linux")),
      );
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* (yield* DesktopLifecycle.DesktopLifecycle).register(Effect.succeed(false));
          appListeners.get("before-quit")?.({ preventDefault: () => {} } as Electron.Event);
          const shutdown = yield* DesktopShutdown.DesktopShutdown;
          yield* shutdown.awaitRequest;
          assert.deepEqual(events, ["announce", "destroy"]);
          yield* shutdown.markComplete;
          yield* Deferred.await(quitRequested);
        }),
      ).pipe(Effect.provide(layer), Effect.ensuring(Effect.sync(() => (announced.by = () => {}))));
    }),
  );

  it.effect.each([false, true])(
    "tells the pages of a relaunch only when nothing can call it off, in development: %s",
    (isDevelopment) =>
      Effect.gen(function* () {
        for (const fails of isDevelopment ? [false] : [false, true]) {
          const events: string[] = [];
          announced.by = () => events.push("announce");
          const done = yield* Deferred.make<void>();
          const finish = Deferred.succeed(done, undefined).pipe(Effect.asVoid);
          const layer = DesktopLifecycle.layer(() => {}).pipe(
            Layer.provideMerge(
              layerElectronApp(
                new Map(),
                Effect.void,
                (code) =>
                  Effect.sync(() => events.push(`exit ${code}`)).pipe(Effect.andThen(finish)),
                () =>
                  Effect.sync(() => events.push("relaunch")).pipe(
                    Effect.andThen(
                      fails ? finish.pipe(Effect.andThen(Effect.die("no"))) : Effect.void,
                    ),
                  ),
              ),
            ),
            Layer.provideMerge(layerElectronTheme),
            Layer.provideMerge(layerElectronWindow()),
            Layer.provideMerge(layerDesktopWindow()),
            Layer.provideMerge(
              Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
                platform: "linux",
                isDevelopment,
              } as DesktopEnvironment.DesktopEnvironment["Service"]),
            ),
            Layer.provideMerge(DesktopShutdown.layer),
            Layer.provideMerge(DesktopState.layer),
            Layer.provideMerge(DesktopAppSettings.layerTest()),
            Layer.provideMerge(layerBackgroundDefault("linux")),
          );
          yield* Effect.gen(function* () {
            const shutdown = yield* DesktopShutdown.DesktopShutdown;
            yield* (yield* DesktopLifecycle.DesktopLifecycle).relaunch("a setting changed");
            yield* shutdown.awaitRequest;
            // Scient's own server is still stopping. What is open may be connected to another one, and save.
            assert.deepEqual(events, []);
            yield* shutdown.markComplete;
            yield* Deferred.await(done);
            yield* Effect.yieldNow;
          }).pipe(Effect.provide(layer));
          assert.deepEqual(
            events,
            isDevelopment
              ? ["announce", "exit 75"]
              : fails
                ? ["relaunch"]
                : ["relaunch", "announce", "exit 0"],
          );
        }
      }).pipe(Effect.ensuring(Effect.sync(() => (announced.by = () => {})))),
  );

  it.effect.each([
    { platform: "linux", atStart: null, changedTo: true, windowless: false },
    { platform: "win32", atStart: null, changedTo: false, windowless: true },
    { platform: "linux", atStart: true, changedTo: false, windowless: true },
  ] satisfies ReadonlyArray<{
    platform: NodeJS.Platform;
    atStart: boolean | null;
    changedTo: boolean;
    windowless: boolean;
  }>)(
    "closing the last window follows the setting this start applied, not a later change: %o",
    ({ platform, atStart, changedTo, windowless }) =>
      Effect.gen(function* () {
        const appListeners = new Map<string, (...args: readonly unknown[]) => void>();
        const quitRequested = yield* Deferred.make<void>();
        const layer = DesktopLifecycle.layer(() => {}).pipe(
          Layer.provideMerge(
            layerElectronApp(
              appListeners,
              Deferred.succeed(quitRequested, undefined).pipe(Effect.asVoid),
            ),
          ),
          Layer.provideMerge(layerElectronTheme),
          Layer.provideMerge(layerElectronWindow()),
          Layer.provideMerge(layerDesktopWindow()),
          Layer.provideMerge(
            Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
              platform,
              isDevelopment: false,
              appImagePath: Option.none(),
            } as DesktopEnvironment.DesktopEnvironment["Service"]),
          ),
          Layer.provideMerge(DesktopShutdown.layer),
          Layer.provideMerge(DesktopState.layer),
          Layer.provideMerge(
            DesktopAppSettings.layerTest({
              ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
              keepRunningInBackground: atStart,
            }),
          ),
          Layer.provideMerge(layerBackgroundDefault(platform)),
        );
        const result = yield* Effect.scoped(
          Effect.gen(function* () {
            yield* (yield* DesktopLifecycle.DesktopLifecycle).register(Effect.succeed(false));
            // The backend launch reads it first; its keychain deferral is fixed from then on.
            yield* Ref.set(
              (yield* DesktopState.DesktopState).closeToTray,
              yield* backgroundRunningInEffect,
            );
            yield* (yield* DesktopAppSettings.DesktopAppSettings).setKeepRunningInBackground(
              changedTo,
            );
            appListeners.get("window-all-closed")?.();
            if (!windowless) yield* Deferred.await(quitRequested);
            else yield* Effect.yieldNow;
            return {
              background: yield* Ref.get((yield* DesktopState.DesktopState).background),
              quit: yield* Deferred.isDone(quitRequested),
            };
          }),
        ).pipe(Effect.provide(layer));
        assert.deepEqual(result, { background: windowless, quit: !windowless });
      }),
  );

  it.effect(
    "quits on the last close when the requested tray is unavailable, except with the Dock",
    () =>
      Effect.gen(function* () {
        for (const platform of ["linux", "win32", "darwin"] as const) {
          const dock = platform === "darwin";
          assert.deepEqual(yield* closeLastWindow(platform, true, !dock, false, false), {
            background: dock,
            quit: !dock,
          });
        }
      }),
  );

  // Nothing stored: what loading an absent settings file yields. Linux keeps running only where a
  // tray area can show the way back.
  it.effect.each([
    { platform: "win32", linuxTrayHost: false, keepsRunning: true },
    { platform: "linux", linuxTrayHost: true, keepsRunning: true },
    { platform: "linux", linuxTrayHost: false, keepsRunning: false },
  ] satisfies ReadonlyArray<{
    platform: NodeJS.Platform;
    linuxTrayHost: boolean;
    keepsRunning: boolean;
  }>)(
    "after the last window closes with no choice made: %o",
    ({ platform, linuxTrayHost, keepsRunning }) =>
      Effect.gen(function* () {
        const { keepRunningInBackground } = DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS;
        assert.deepEqual(
          yield* closeLastWindow(platform, keepRunningInBackground, !keepsRunning, linuxTrayHost),
          { background: keepsRunning, quit: !keepsRunning },
        );
      }),
  );

  it.effect.each([
    { platform: "win32", background: false, primaryReady: true, shows: "main" },
    { platform: "win32", background: false, primaryReady: false, shows: "splash" },
    { platform: "linux", background: false, primaryReady: false, shows: "splash" },
    { platform: "win32", background: true, primaryReady: false, shows: "nothing" },
    { platform: "darwin", background: false, primaryReady: false, shows: "nothing" },
  ] satisfies ReadonlyArray<{
    platform: NodeJS.Platform;
    background: boolean;
    primaryReady: boolean;
    shows: "main" | "splash" | "nothing";
  }>)(
    "a Quit cancelled with no window open shows one at once only where nothing else would: %o",
    ({ platform, background, primaryReady, shows }) =>
      Effect.gen(function* () {
        const appListeners = new Map<string, (...args: readonly unknown[]) => void>();
        const shown = yield* Deferred.make<"main" | "splash">();
        const window = {} as Electron.BrowserWindow;
        let open = Option.none<Electron.BrowserWindow>();
        const showWindow = (kind: "main" | "splash") =>
          Effect.sync(() => {
            open = Option.some(window);
          }).pipe(Effect.andThen(Deferred.succeed(shown, kind)), Effect.asVoid);
        const recorded: Array<Readonly<Record<string, string | number | boolean>>> = [];
        const reported = yield* Deferred.make<void>();
        const layer = DesktopLifecycle.layer(() => {}).pipe(
          Layer.provideMerge(layerElectronApp(appListeners)),
          Layer.provideMerge(layerElectronTheme),
          Layer.provideMerge(
            layerElectronWindow(
              Effect.void,
              Effect.sync(() => open),
            ),
          ),
          Layer.provideMerge(
            layerDesktopWindow({
              // Activation opens the main window only once the primary backend is ready.
              activate: primaryReady ? showWindow("main") : Effect.void,
              showConnectingSplash: showWindow("splash"),
            }),
          ),
          Layer.provideMerge(
            Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
              platform,
              appImagePath: Option.none(),
              isDevelopment: false,
            } as DesktopEnvironment.DesktopEnvironment["Service"]),
          ),
          Layer.provideMerge(DesktopShutdown.layer),
          Layer.provideMerge(DesktopState.layer),
          Layer.provideMerge(DesktopAppSettings.layerTest()),
          Layer.provideMerge(layerBackgroundDefault(platform)),
          Layer.provideMerge(
            layerBackgroundFacts(
              platform,
              recorded,
              Deferred.succeed(reported, undefined).pipe(Effect.asVoid),
            ),
          ),
        );
        quitGuard.prompt = "cancelled";
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* (yield* DesktopLifecycle.DesktopLifecycle).register(Effect.succeed(false));
            yield* Ref.set((yield* DesktopState.DesktopState).background, background);
            appListeners.get("before-quit")?.({ preventDefault: () => {} } as Electron.Event);
            if (shows === "nothing") {
              const settled = Promise.withResolvers<void>();
              setImmediate(settled.resolve);
              yield* Effect.promise(() => settled.promise);
              assert.isFalse(yield* Deferred.isDone(shown));
            } else {
              assert.equal(yield* Deferred.await(shown), shows);
            }
            // The splash is the fallback analytics counts; nothing else here is reported.
            if (shows === "splash") {
              yield* Deferred.await(reported);
              assert.deepEqual(recorded, [
                { kind: "splash-fallback", platform: platform === "win32" ? "windows" : platform },
              ]);
            } else {
              assert.deepEqual(recorded, []);
            }
          }),
        ).pipe(
          Effect.provide(layer),
          Effect.ensuring(Effect.sync(() => (quitGuard.prompt = "none"))),
        );
      }),
  );
});
