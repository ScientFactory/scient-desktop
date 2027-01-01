import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { DesktopSnapShotId } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import type * as Electron from "electron";
import { vi } from "vite-plus/test";

vi.mock("electron", async (importOriginal) => ({
  ...(await importOriginal<typeof import("electron")>()),
  screen: {
    getAllDisplays: vi.fn(() => [
      {
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        workArea: { x: 0, y: 0, width: 1920, height: 1040 },
      },
    ]),
    getPrimaryDisplay: vi.fn(() => ({
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      workArea: { x: 0, y: 0, width: 1920, height: 1040 },
    })),
    getCursorScreenPoint: vi.fn(() => ({ x: 300, y: 100 })),
  },
}));

import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopPrimaryPaste from "../app/DesktopPrimaryPaste.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronMenu from "../electron/ElectronMenu.ts";
import * as ElectronPowerMonitor from "../electron/ElectronPowerMonitor.ts";
import { getDesktopOrigin } from "../electron/ElectronProtocol.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronTheme from "../electron/ElectronTheme.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as PreviewManager from "../preview/Manager.ts";
import * as PreviewPasskeys from "../preview/Passkeys.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DesktopRendererHistory from "../telemetry/DesktopRendererHistory.ts";
import * as DesktopWslEnvironment from "../wsl/DesktopWslEnvironment.ts";
import * as DesktopUpdateFacts from "../scient/updateOutcomes/DesktopUpdateFacts.ts";
import { ActivationWindow } from "../scient/multiWindow/appWindows.ts";
import * as DesktopWindow from "./DesktopWindow.ts";
import { QUIT_SHORTCUT_CHANNEL, SNAP_SHOT_EVENT_CHANNEL } from "../ipc/channels.ts";
import { previewOwners } from "../scient/multiWindow/previewHostWindows.ts";

// The text a startup splash data URL shows.
function splashLabel(url: string): string | undefined {
  return /<div class="label">(.*?)<\/div>/.exec(decodeURIComponent(url))?.[1];
}

const MAIN_BOUNDS = { x: 100, y: 80, width: 1280, height: 840 };

type SendHeadersListener = (
  details: {
    url: string;
    webContentsId: number;
    frame: { parent: null };
    requestHeaders: Record<string, string>;
  },
  callback: (response: { requestHeaders?: Record<string, string> }) => void,
) => void;

// Electron keeps one onBeforeSendHeaders listener per session; a new one replaces it.
function makeFakeSession() {
  let listener: SendHeadersListener | null = null;
  const session = {
    setPermissionRequestHandler: vi.fn(),
    webRequest: {
      onBeforeSendHeaders: vi.fn((...args: readonly unknown[]) => {
        listener = (args.at(-1) as SendHeadersListener | null) ?? null;
      }),
    },
  };
  const remoteRequestFrom = (webContentsId: number) => {
    if (listener === null) return "no listener";
    let sent: Record<string, string> | undefined;
    listener(
      {
        url: "https://remote.example.com/api/auth/bootstrap",
        webContentsId,
        frame: { parent: null },
        requestHeaders: { Origin: getDesktopOrigin(true), "Sec-Fetch-Site": "cross-site" },
      },
      (response) => {
        sent = response.requestHeaders;
      },
    );
    return sent === undefined ? "origin sent" : "origin stripped";
  };
  return { session, remoteRequestFrom };
}

function makeFakeWindow(id: number, session: ReturnType<typeof makeFakeSession>["session"]) {
  const webContents = {
    id,
    session,
    getURL: vi.fn(() => ""),
    getZoomFactor: vi.fn(() => 1),
    getZoomLevel: vi.fn(() => 0),
    setZoomLevel: vi.fn(),
    setIgnoreMenuShortcuts: vi.fn(),
    isDestroyed: vi.fn(() => false),
    isLoadingMainFrame: vi.fn(() => false),
    mainFrame: { isDestroyed: () => false, visibilityState: "visible" },
    on: vi.fn(),
    once: vi.fn(),
    openDevTools: vi.fn(),
    send: vi.fn(),
    setBackgroundThrottling: vi.fn(),
    setWindowOpenHandler: vi.fn(),
  };
  const window = {
    close: vi.fn(),
    getBounds: vi.fn(() => MAIN_BOUNDS),
    getNormalBounds: vi.fn(() => MAIN_BOUNDS),
    isDestroyed: vi.fn(() => false),
    isFocused: vi.fn(() => false),
    isFullScreen: vi.fn(() => false),
    isMaximized: vi.fn(() => false),
    isMinimized: vi.fn(() => false),
    isNormal: vi.fn(() => true),
    loadURL: vi.fn((_url: string) => Promise.resolve()),
    maximize: vi.fn(),
    on: vi.fn(),
    once: vi.fn(),
    setAutoHideCursor: vi.fn(),
    setTitle: vi.fn(),
    setWindowButtonPosition: vi.fn(),
    show: vi.fn(),
    showInactive: vi.fn(),
    webContents,
  };
  const listener = (event: string) => {
    const call = [...window.on.mock.calls, ...window.once.mock.calls].find(
      ([name]) => name === event,
    );
    if (call === undefined) throw new Error(`no ${event} listener`);
    return call[1] as () => void;
  };
  const contentsListener = (event: string) => {
    const call = webContents.on.mock.calls.find(([name]) => name === event);
    if (call === undefined) throw new Error(`no ${event} listener`);
    return call[1] as (...args: never[]) => void;
  };
  /** Every listener for `event`, in registration order, as Electron calls them. */
  const emitContents = (event: string, ...args: readonly unknown[]) => {
    for (const [name, listener] of webContents.on.mock.calls as [string, unknown][]) {
      if (name === event) (listener as (...args: readonly unknown[]) => void)(...args);
    }
  };
  return {
    window: window as unknown as Electron.BrowserWindow,
    loadURL: window.loadURL,
    getBounds: window.getBounds,
    maximize: window.maximize,
    showInactive: window.showInactive,
    setBackgroundThrottling: webContents.setBackgroundThrottling,
    openDevTools: webContents.openDevTools,
    listener,
    contentsListener,
    emitContents,
    firstFocus: () => {
      const call = window.once.mock.calls.find(([name]) => name === "focus");
      if (!call) throw new Error("no focus listener");
      (call[1] as () => void)();
    },
  };
}

const layerDesktopEnvironment = (quietPlatform?: NodeJS.Platform, platform?: NodeJS.Platform) =>
  DesktopEnvironment.layer({
    dirname: "/repo/apps/desktop/dist-electron",
    homeDirectory: "/Users/alice",
    platform: quietPlatform ?? platform ?? "darwin",
    processArch: "arm64",
    appVersion: "1.2.3",
    appPath: "/repo",
    isPackaged: false,
    resourcesPath: "/repo/resources",
    runningUnderArm64Translation: false,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(
        NodeServices.layer,
        DesktopConfig.layerTest({
          SCIENT_DEV_QUIET_LAUNCH: quietPlatform ? "1" : undefined,
          T3CODE_PORT: "3773",
          VITE_DEV_SERVER_URL: "http://127.0.0.1:5733",
        }),
      ),
    ),
  );

const makeHarness = Effect.fnUntraced(function* (
  settings: DesktopAppSettings.DesktopSettings = DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
  quietPlatform?: NodeJS.Platform,
  // A launch that isn't quiet, on this platform, with WSL available or not (as main.ts provides).
  host: { readonly platform?: NodeJS.Platform; readonly wslAvailable?: boolean } = {},
) {
  const session = makeFakeSession();
  const fakes = [
    makeFakeWindow(1, session.session),
    makeFakeWindow(2, session.session),
    makeFakeWindow(3, session.session),
  ] as const;
  const createdOptions = yield* Ref.make<Electron.BrowserWindowConstructorOptions[]>([]);
  const mainWindow = yield* Ref.make(Option.none<Electron.BrowserWindow>());
  const revealed = yield* Ref.make<Electron.BrowserWindow[]>([]);

  const electronWindow = {
    create: (options) =>
      Ref.modify(createdOptions, (created) => {
        const fake = fakes[created.length];
        if (fake === undefined) throw new Error("unexpected extra window");
        return [fake.window, [...created, options]];
      }),
    main: Ref.get(mainWindow),
    appWindows: Ref.get(mainWindow).pipe(Effect.map(Option.toArray)),
    currentMainOrFirst: Ref.get(mainWindow),
    focusedMainOrFirst: Ref.get(mainWindow),
    setMain: (window) => Ref.set(mainWindow, Option.some(window)),
    clearMain: () => Ref.set(mainWindow, Option.none()),
    prepareReveal: () => Effect.succeed(false),
    reveal: (window) => Ref.update(revealed, (windows) => [...windows, window]),
    sendAll: () => Effect.void,
    destroyAll: Effect.void,
    syncAllAppearance: () => Effect.void,
  } satisfies ElectronWindow.ElectronWindow["Service"];

  const appListeners = new Map<string, () => void>();
  const settingsLayer = DesktopAppSettings.layerTest(settings);
  const layer = DesktopWindow.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(DesktopAssets.DesktopAssets, {
          iconPaths: Effect.succeed({
            ico: Option.none<string>(),
            icns: Option.none<string>(),
            png: Option.none<string>(),
          }),
          resolveResourcePath: () => Effect.succeedNone,
        }),
        Layer.succeed(DesktopRendererHistory.DesktopRendererHistory, {
          register: () => Effect.void,
          recordMetrics: () => Effect.void,
          mainRendererGone: Stream.empty,
          shutdown: Effect.void,
        }),
        layerDesktopEnvironment(quietPlatform, host.platform),
        DesktopWslEnvironment.layerTest({ isAvailable: host.wslAvailable ?? false }),
        settingsLayer,
        Layer.mock(DesktopClientSettings.DesktopClientSettings)({ get: Effect.succeedNone }),
        DesktopState.layer,
        Layer.mock(ElectronApp.ElectronApp)({
          quit: Effect.void,
          on: (name, listener) =>
            Effect.sync(() => {
              appListeners.set(name, listener as () => void);
            }),
        }),
        Layer.mock(ElectronMenu.ElectronMenu)({}),
        Layer.mock(ElectronPowerMonitor.ElectronPowerMonitor)({ onSimpleEvent: () => Effect.void }),
        Layer.mock(ElectronShell.ElectronShell)({}),
        Layer.mock(ElectronTheme.ElectronTheme)({ shouldUseDarkColors: Effect.succeed(false) }),
        Layer.succeed(ElectronWindow.ElectronWindow, electronWindow),
        Layer.succeed(DesktopPrimaryPaste.DesktopPrimaryPaste, { enabled: true }),
        Layer.mock(PreviewPasskeys.PreviewPasskeys)({
          bridgeEnabled: false,
          installSessionHandlers: () => {},
          attachGuest: () => () => {},
        }),
        Layer.mock(PreviewManager.PreviewManager)({
          getBrowserSession: () => Effect.succeed({} as Electron.Session),
          setMainWindow: () => Effect.void,
          reapplyZoom: () => Effect.void,
          prepareWebview: () => Effect.void,
          isBrowserPartition: (partition) => partition.startsWith("persist:scient-next-preview-"),
        }),
      ),
    ),
    Layer.merge(Layer.mergeAll(DesktopState.layer, settingsLayer)),
  );

  return { fakes, session, createdOptions, mainWindow, revealed, layer, appListeners } as const;
});

describe("macOS window buttons", () => {
  it.effect("a loaded window whose buttons are mirrored moves them into view, reported once", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness(undefined, undefined, { platform: "darwin" });
      const [main] = harness.fakes;
      const facts: Array<readonly [string, unknown]> = [];
      const layerFacts = Layer.mock(DesktopUpdateFacts.DesktopUpdateFacts, {
        record: (name, properties) => Effect.sync(() => void facts.push([name, properties])),
      });
      yield* Effect.gen(function* () {
        const windows = yield* DesktopWindow.DesktopWindow;
        yield* windows.handleBackendReady(new URL("http://127.0.0.1:3773"));
        const { setWindowButtonPosition, webContents } = vi.mocked(main.window);
        vi.mocked(webContents.getURL).mockReturnValue(main.loadURL.mock.lastCall![0]);
        // The room Electron reserves for mirrored buttons 23 points apart.
        const measured = Promise.resolve(0);
        Object.assign(webContents, { mainFrame: { executeJavaScript: () => measured } });
        // Two loads measure at once; both find the buttons mirrored.
        main.emitContents("did-finish-load");
        main.emitContents("did-finish-load");
        assert.equal(vi.mocked(setWindowButtonPosition).mock.lastCall?.[0]?.x, 16);
        yield* Effect.promise(() =>
          vi.waitFor(() => {
            const moved = vi.mocked(setWindowButtonPosition).mock.calls;
            assert.deepEqual(
              moved.slice(-2).map(([position]) => position?.x),
              [62, 62],
            );
            assert.deepEqual(facts, [["app.window.buttons_corrected", {}]]);
          }),
        );
      }).pipe(Effect.provide(harness.layer.pipe(Layer.provide(layerFacts))));
    }),
  );
});

describe("candidate startup", () => {
  it.effect.each(["darwin", "win32", "linux"] as const)(
    "leaves focus alone on %s until the window is requested",
    (platform) =>
      Effect.gen(function* () {
        const harness = yield* makeHarness(
          {
            ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
            mainWindowMaximized: true,
          },
          platform,
        );
        const [main] = harness.fakes;
        yield* Effect.gen(function* () {
          const windows = yield* DesktopWindow.DesktopWindow;
          yield* windows.showConnectingSplash;
          yield* windows.handleBackendReady(new URL("http://127.0.0.1:3773"));
          assert.equal((yield* Ref.get(harness.createdOptions)).length, 1);
          assert.equal(main.loadURL.mock.calls.length, 1);
          main.listener("ready-to-show")();
          yield* windows.flushMainWindowBounds;
          assert.deepEqual(yield* Ref.get(harness.revealed), []);
          assert.equal(main.maximize.mock.calls.length, 0);
          assert.equal(main.openDevTools.mock.calls.length, 0);
          assert.equal(main.showInactive.mock.calls.length, platform === "darwin" ? 0 : 1);
          assert.isTrue(
            (yield* (yield* DesktopAppSettings.DesktopAppSettings).get).mainWindowMaximized,
          );
          yield* windows.activate;
          assert.deepEqual(main.setBackgroundThrottling.mock.lastCall, [false]);
          main.firstFocus();
          assert.deepEqual(main.setBackgroundThrottling.mock.lastCall, [true]);
          assert.equal(main.maximize.mock.calls.length, 1);
          assert.deepEqual(yield* Ref.get(harness.revealed), [main.window]);
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect("reveals the hidden candidate on Command-Tab only once", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness(undefined, "darwin");
      const [main] = harness.fakes;
      yield* Effect.gen(function* () {
        const windows = yield* DesktopWindow.DesktopWindow;
        yield* windows.handleBackendReady(new URL("http://127.0.0.1:3773"));
        main.listener("ready-to-show")();
        const activate = harness.appListeners.get("did-become-active");
        assert.isDefined(activate);
        activate();
        yield* TestClock.adjust(1);
        activate();
        yield* TestClock.adjust(1);
        assert.deepEqual(yield* Ref.get(harness.revealed), [main.window]);
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("says Starting Scient, not WSL, for a Dock click before the backend is ready", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness(undefined, "darwin");
      const [splash] = harness.fakes;
      yield* Effect.gen(function* () {
        const windows = yield* DesktopWindow.DesktopWindow;
        yield* windows.activate;
        assert.equal((yield* Ref.get(harness.createdOptions)).length, 1);
        yield* TestClock.adjust(1);
        const labels = splash.loadURL.mock.calls.map(([url]) => splashLabel(url));
        assert.deepEqual(labels, ["Starting Scient…"]);
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("stops naming WSL once the primary falls back to Windows", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness(
        {
          ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
          wslBackendEnabled: true,
          wslOnly: true,
        },
        undefined,
        { platform: "win32", wslAvailable: true },
      );
      const [splash] = harness.fakes;
      yield* Effect.gen(function* () {
        const windows = yield* DesktopWindow.DesktopWindow;
        yield* windows.showConnectingSplash;
        yield* TestClock.adjust(1);
        assert.deepEqual(
          splash.loadURL.mock.calls.map(([url]) => splashLabel(url)),
          ["Connecting to WSL…"],
        );
        // What the backend pool applies when the WSL preflight fails before the backend is ready.
        yield* (yield* DesktopAppSettings.DesktopAppSettings).applyWslWindowsFallbackInMemory;
        yield* TestClock.adjust("1 second");
        assert.deepEqual(
          splash.loadURL.mock.calls.map(([url]) => splashLabel(url)),
          ["Connecting to WSL…", "Starting Scient…"],
        );
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("honors a Dock click before the candidate paints", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness(undefined, "darwin");
      const [main] = harness.fakes;
      yield* Effect.gen(function* () {
        const windows = yield* DesktopWindow.DesktopWindow;
        yield* windows.handleBackendReady(new URL("http://127.0.0.1:3773"));
        yield* windows.activate;
        assert.deepEqual(yield* Ref.get(harness.revealed), []);
        main.listener("ready-to-show")();
        assert.deepEqual(yield* Ref.get(harness.revealed), [main.window]);
      }).pipe(Effect.provide(harness.layer));
    }),
  );
});

describe("DesktopWindow.openNewWindow", () => {
  it.effect("opens the route in a new main window cascaded from the current main window", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const [main, added] = harness.fakes;

      yield* Effect.gen(function* () {
        const windows = yield* DesktopWindow.DesktopWindow;
        yield* windows.handleBackendReady(new URL("http://127.0.0.1:3773"));
        assert.strictEqual(Option.getOrThrow(yield* Ref.get(harness.mainWindow)), main.window);

        assert.isTrue(yield* windows.openNewWindow("/settings/general"));
        assert.deepEqual(main.openDevTools.mock.calls, [[{ mode: "detach" }]]);
        assert.equal(added.openDevTools.mock.calls.length, 0);

        const created = yield* Ref.get(harness.createdOptions);
        assert.equal(created.length, 2);
        assert.deepInclude(created[1], { x: 128, y: 108, width: 1280, height: 840 });
        const mainUrl = main.loadURL.mock.calls[0]?.[0];
        assert.isString(mainUrl);
        assert.deepEqual(
          added.loadURL.mock.calls.map(([url]) => url),
          [new URL("#/settings/general", mainUrl).href],
        );
        assert.strictEqual(Option.getOrThrow(yield* Ref.get(harness.mainWindow)), added.window);
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("pop-out input follows its opener after another app window gets focus", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness(undefined, undefined, { platform: "linux" });
      const [first, other, popout] = harness.fakes;
      yield* Effect.gen(function* () {
        const windows = yield* DesktopWindow.DesktopWindow;
        yield* windows.handleBackendReady(new URL("http://127.0.0.1:3773"));
        first.emitContents("did-create-window", popout.window, { frameName: "t3-thread-popout:1" });
        assert.isTrue(yield* windows.openNewWindow());
        const preventDefault = vi.fn();
        popout.emitContents(
          "before-input-event",
          { preventDefault },
          {
            type: "keyDown",
            key: "w",
            control: true,
            isAutoRepeat: true,
          },
        );
        assert.equal(preventDefault.mock.calls.length, 1);
        assert.deepEqual(
          vi.mocked(popout.window.webContents.setIgnoreMenuShortcuts).mock.lastCall,
          [true],
        );
        popout.emitContents("zoom-changed", {}, "in");
        yield* Effect.yieldNow;
        assert.deepEqual(vi.mocked(first.window.webContents.setZoomLevel).mock.lastCall, [0.5]);
        assert.equal(vi.mocked(other.window.webContents.setZoomLevel).mock.calls.length, 0);
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("a refocused pop-out sends the capture to its own renderer", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const [first, other, popout] = harness.fakes;
      yield* Effect.gen(function* () {
        const windows = yield* DesktopWindow.DesktopWindow;
        yield* windows.handleBackendReady(new URL("http://127.0.0.1:3773"));
        first.emitContents("did-create-window", popout.window, { frameName: "t3-thread-popout:1" });
        assert.isTrue(yield* windows.openNewWindow());
        other.listener("focus")();
        popout.listener("focus")();
        yield* Effect.yieldNow;
        const event = {
          type: "started",
          id: DesktopSnapShotId.make("11111111-1111-4111-8111-111111111111"),
        } as const;
        yield* windows.dispatchSnapShotEvent(event);
        assert.deepEqual(vi.mocked(first.window.webContents.send).mock.lastCall, [
          SNAP_SHOT_EVENT_CHANNEL,
          event,
        ]);
        assert.isFalse(
          vi
            .mocked(other.window.webContents.send)
            .mock.calls.some(([channel]) => channel === SNAP_SHOT_EVENT_CHANNEL),
        );
        assert.strictEqual((yield* Ref.get(harness.revealed)).at(-1), popout.window);
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("notification activation waits for the requesting window's first paint", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const [first, other] = harness.fakes;
      yield* Effect.gen(function* () {
        const windows = yield* DesktopWindow.DesktopWindow;
        yield* windows.handleBackendReady(new URL("http://127.0.0.1:3773"));
        assert.isTrue(yield* windows.openNewWindow());
        other.listener("ready-to-show")();
        yield* Ref.set(harness.revealed, []);
        yield* windows.activate.pipe(Effect.provideService(ActivationWindow, first.window));
        assert.deepEqual(yield* Ref.get(harness.revealed), []);
        first.listener("ready-to-show")();
        assert.deepEqual(yield* Ref.get(harness.revealed), [first.window]);
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("an additional window neither maximizes nor saves bounds until the user moves it", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
        mainWindowBounds: MAIN_BOUNDS,
        mainWindowMaximized: true,
      });
      const [main, added] = harness.fakes;
      added.getBounds.mockReturnValue({ ...MAIN_BOUNDS, x: 128, y: 108 });

      yield* Effect.gen(function* () {
        const windows = yield* DesktopWindow.DesktopWindow;
        const settings = yield* DesktopAppSettings.DesktopAppSettings;
        yield* windows.handleBackendReady(new URL("http://127.0.0.1:3773"));
        assert.isTrue(yield* windows.openNewWindow());
        main.listener("ready-to-show")();
        added.listener("ready-to-show")();
        assert.equal(main.maximize.mock.calls.length, 1);
        assert.equal(added.maximize.mock.calls.length, 0);

        added.listener("resize")();
        yield* TestClock.adjust(500);
        yield* Effect.promise(() => Promise.resolve());
        assert.deepInclude(yield* settings.get, {
          mainWindowBounds: MAIN_BOUNDS,
          mainWindowMaximized: true,
        });

        added.getBounds.mockReturnValue({ ...MAIN_BOUNDS, x: 400, y: 300 });
        added.listener("move")();
        yield* TestClock.adjust(500);
        yield* Effect.promise(() => Promise.resolve());
        assert.deepInclude(yield* settings.get, {
          mainWindowBounds: { ...MAIN_BOUNDS, x: 400, y: 300 },
          mainWindowMaximized: false,
        });
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("opens nothing and leaves the splash hidden once quitting has started", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();

      yield* Effect.gen(function* () {
        const windows = yield* DesktopWindow.DesktopWindow;
        const state = yield* DesktopState.DesktopState;
        yield* windows.showConnectingSplash;
        yield* Ref.set(state.quitting, true);

        assert.isFalse(yield* windows.openNewWindow("/settings/general"));

        assert.equal((yield* Ref.get(harness.createdOptions)).length, 1);
        assert.deepEqual(yield* Ref.get(harness.revealed), []);
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("strips the desktop origin for every open app window until the last one closes", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const [main, added] = harness.fakes;

      yield* Effect.gen(function* () {
        const windows = yield* DesktopWindow.DesktopWindow;
        yield* windows.handleBackendReady(new URL("http://127.0.0.1:3773"));
        assert.isTrue(yield* windows.openNewWindow());
        assert.equal(harness.session.remoteRequestFrom(1), "origin stripped");
        assert.equal(harness.session.remoteRequestFrom(2), "origin stripped");
        assert.equal(harness.session.remoteRequestFrom(3), "origin sent");

        added.listener("closed")();
        assert.equal(harness.session.remoteRequestFrom(1), "origin stripped");

        main.listener("closed")();
        assert.equal(harness.session.remoteRequestFrom(1), "no listener");
        yield* Effect.promise(() => Promise.resolve());

        // Reopening after the last window closed (the macOS Dock) installs the policy again.
        assert.isTrue(yield* windows.openNewWindow());
        assert.equal(harness.session.remoteRequestFrom(3), "origin stripped");
      }).pipe(Effect.provide(harness.layer));
    }),
  );
});

describe("DesktopWindow browser tabs", () => {
  it.effect("gives a tab Chromium's password eye and no Blink feature its element asked for", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();

      yield* Effect.gen(function* () {
        const windows = yield* DesktopWindow.DesktopWindow;
        yield* windows.handleBackendReady(new URL("http://127.0.0.1:3773"));
        const attach = harness.fakes[0].contentsListener("will-attach-webview") as (
          event: { preventDefault: () => void },
          webPreferences: Electron.WebPreferences,
          params: Record<string, string>,
        ) => void;
        const webPreferences: Electron.WebPreferences = { enableBlinkFeatures: "WebBluetooth" };
        attach({ preventDefault: () => {} }, webPreferences, {
          partition: "persist:scient-next-preview-test",
        });
        assert.equal(webPreferences.enableBlinkFeatures, "PasswordReveal");
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("sends a moved tab's quit shortcut to the window that now shows it", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const [main, added] = harness.fakes;

      yield* Effect.gen(function* () {
        const windows = yield* DesktopWindow.DesktopWindow;
        yield* windows.handleBackendReady(new URL("http://127.0.0.1:3773"));
        assert.isTrue(yield* windows.openNewWindow());

        // A Browser page attaches in the frame its first window hosts (nativePreview.ts).
        const frame = {} as Electron.WebContents;
        previewOwners.set(frame, main.window);
        const guestListeners = new Map<string, (...args: never[]) => void>();
        const guest = {
          focusedFrame: {},
          hostWebContents: frame,
          isFocused: () => true,
          on: (name: string, listener: (...args: never[]) => void) => {
            guestListeners.set(name, listener);
          },
        };
        main.emitContents("did-attach-webview", {}, guest);
        const guestBeforeInput = guestListeners.get("before-input-event") as
          | ((event: { preventDefault: () => void }, input: Record<string, unknown>) => void)
          | undefined;
        assert.isDefined(guestBeforeInput);

        // The tab moves to the other window, then its first window closes.
        previewOwners.set(frame, added.window);
        vi.mocked(main.window.isDestroyed).mockReturnValue(true);
        main.listener("closed")();

        const event = { preventDefault: vi.fn() };
        guestBeforeInput!(event, {
          type: "keyDown",
          key: "q",
          code: "KeyQ",
          meta: true,
          control: false,
          alt: false,
          shift: false,
          isAutoRepeat: false,
        });
        yield* Effect.promise(() => Promise.resolve());
        yield* Effect.promise(() => Promise.resolve());

        assert.equal(event.preventDefault.mock.calls.length, 1);
        assert.deepEqual(
          vi
            .mocked(added.window.webContents.send)
            .mock.calls.filter(([channel]) => channel === QUIT_SHORTCUT_CHANNEL),
          [[QUIT_SHORTCUT_CHANNEL, { state: "down", mode: "hold" }]],
        );
        assert.deepEqual(
          vi
            .mocked(main.window.webContents.send)
            .mock.calls.filter(([channel]) => channel === QUIT_SHORTCUT_CHANNEL),
          [],
        );
      }).pipe(Effect.provide(harness.layer));
    }),
  );
});
