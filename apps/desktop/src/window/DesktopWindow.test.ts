import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import { DesktopSnapShotId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
// SCIENT-FORK:START scient-window-fix-guards
import * as References from "effect/References";
// SCIENT-FORK:END scient-window-fix-guards
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import * as Electron from "electron";
import { vi } from "vite-plus/test";

vi.mock("electron", async (importOriginal) => ({
  ...(await importOriginal<typeof import("electron")>()),
  session: {
    fromPartition: vi.fn(() => ({
      getUserAgent: vi.fn(() => "Mozilla/5.0 Electron/41.5.0 t3code/1.2.3"),
      setPermissionRequestHandler: vi.fn(),
      setUserAgent: vi.fn(),
    })),
  },
  screen: {
    getAllDisplays: vi.fn(() => [
      {
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        // SCIENT-FORK:START scient-window
        workArea: { x: 0, y: 0, width: 1920, height: 1040 },
      },
    ]),
    getPrimaryDisplay: vi.fn(() => ({
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      workArea: { x: 0, y: 0, width: 1920, height: 1040 },
    })),
    // SCIENT-FORK:END scient-window
  },
}));

import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopPrimaryPaste from "../app/DesktopPrimaryPaste.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as DesktopRendererHistory from "../telemetry/DesktopRendererHistory.ts";
import * as ElectronMenu from "../electron/ElectronMenu.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronTheme from "../electron/ElectronTheme.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
// SCIENT-FORK:START scient-window
import { MENU_ACTION_CHANNEL, SNAP_SHOT_EVENT_CHANNEL } from "../ipc/channels.ts";
// SCIENT-FORK:START scient-window-fix-guards
import { WINDOW_FULLSCREEN_STATE_CHANNEL } from "../ipc/channels.ts";
// SCIENT-FORK:END scient-window-fix-guards
import * as DesktopServerExposure from "../backend/DesktopServerExposure.ts";
import * as DesktopWindow from "./DesktopWindow.ts";
import {
  PASSKEY_BRIDGE_ARGUMENT,
  PRIMARY_PASTE_DISABLED_ARGUMENT,
} from "../preview/GuestProtocol.ts";
import * as PreviewManager from "../preview/Manager.ts";
import { DesktopTelemetryPublisher } from "../telemetry/DesktopTelemetryPublisher.ts";
// SCIENT-FORK:END scient-window
import * as PreviewPasskeys from "../preview/Passkeys.ts";
// SCIENT-FORK:START — background-running analytics.
import * as DesktopBackgroundFacts from "../scient/backgroundRunning/DesktopBackgroundFacts.ts";
import { isAwaitingFirstReveal } from "../scient/backgroundRunning/firstReveal.ts";
// SCIENT-FORK:END

const environmentInput = {
  dirname: "/repo/apps/desktop/dist-electron",
  homeDirectory: "/Users/alice",
  platform: "darwin",
  processArch: "arm64",
  appVersion: "1.2.3",
  appPath: "/repo",
  isPackaged: false,
  resourcesPath: "/repo/resources",
  runningUnderArm64Translation: false,
} satisfies DesktopEnvironment.MakeDesktopEnvironmentInput;

function makeFakeBrowserWindow() {
  const windowListeners = new Map<string, (...args: readonly unknown[]) => void>();
  const webContentsListeners = new Map<string, (...args: readonly unknown[]) => void>();
  let zoomLevel = 0;
  const webContents = {
    id: 1,
    session: {
      setPermissionRequestHandler: vi.fn(),
      availableSpellCheckerLanguages: ["en-GB", "en-US"],
      getSpellCheckerLanguages: vi.fn(() => ["en-US"]),
      setSpellCheckerLanguages: vi.fn(),
      webRequest: {
        onBeforeSendHeaders: vi.fn(),
      },
    },
    copyImageAt: vi.fn(),
    focus: vi.fn(),
    isDestroyed: vi.fn(() => false),
    // SCIENT-FORK:START scient-window
    getURL: vi.fn(() => "scient-next-dev://app/"),
    // SCIENT-FORK:END scient-window
    getZoomLevel: vi.fn(() => zoomLevel),
    getZoomFactor: vi.fn(() => 1.2 ** zoomLevel),
    setZoomLevel: vi.fn((level: number) => {
      zoomLevel = level;
    }),
    isLoadingMainFrame: vi.fn(() => false),
    navigationHistory: {
      canGoBack: vi.fn(() => true),
      canGoForward: vi.fn(() => true),
      goBack: vi.fn(),
      goForward: vi.fn(),
    },
    on: vi.fn((eventName: string, listener: (...args: readonly unknown[]) => void) => {
      webContentsListeners.set(eventName, listener);
    }),
    once: vi.fn<(eventName: string, listener: (...args: readonly unknown[]) => void) => void>(),
    openDevTools: vi.fn(),
    reload: vi.fn(),
    reloadIgnoringCache: vi.fn(),
    replaceMisspelling: vi.fn(),
    send: vi.fn(),
    setBackgroundThrottling: vi.fn(),
    setIgnoreMenuShortcuts: vi.fn(),
    setWindowOpenHandler: vi.fn(),
    toggleDevTools: vi.fn(),
  };

  const window = {
    close: vi.fn(),
    focus: vi.fn(),
    // SCIENT-FORK:START scient-window
    getBounds: vi.fn(() => ({ x: 0, y: 0, width: 1280, height: 840 })),
    getNormalBounds: vi.fn(() => ({ x: 0, y: 0, width: 1280, height: 840 })),
    // SCIENT-FORK:END scient-window
    isDestroyed: vi.fn(() => false),
    isFullScreen: vi.fn(() => false),
    isMaximized: vi.fn(() => false),
    isMinimized: vi.fn(() => false),
    isVisible: vi.fn(() => true),
    loadURL: vi.fn<(url: string) => Promise<void>>(() => Promise.resolve()),
    maximize: vi.fn(),
    on: vi.fn((eventName: string, listener: (...args: readonly unknown[]) => void) => {
      windowListeners.set(eventName, listener);
    }),
    once: vi.fn((eventName: string, listener: (...args: readonly unknown[]) => void) => {
      windowListeners.set(eventName, listener);
    }),
    restore: vi.fn(),
    setBackgroundColor: vi.fn(),
    setAutoHideCursor: vi.fn(),
    setFullScreen: vi.fn(),
    setOpacity: vi.fn(),
    setTitle: vi.fn(),
    setTitleBarOverlay: vi.fn(),
    setWindowButtonPosition: vi.fn(),
    show: vi.fn(),
    webContents,
  };

  return {
    window: window as unknown as Electron.BrowserWindow,
    getBounds: window.getBounds,
    getNormalBounds: window.getNormalBounds,
    isDestroyed: window.isDestroyed,
    isFullScreen: window.isFullScreen,
    isMaximized: window.isMaximized,
    isMinimized: window.isMinimized,
    loadURL: window.loadURL,
    maximize: window.maximize,
    openDevTools: webContents.openDevTools,
    reload: webContents.reload,
    reloadIgnoringCache: webContents.reloadIgnoringCache,
    toggleDevTools: webContents.toggleDevTools,
    navigationHistory: webContents.navigationHistory,
    setIgnoreMenuShortcuts: webContents.setIgnoreMenuShortcuts,
    send: webContents.send,
    setZoomLevel: webContents.setZoomLevel,
    setWindowButtonPosition: window.setWindowButtonPosition,
    setBackgroundThrottling: webContents.setBackgroundThrottling,
    setAutoHideCursor: window.setAutoHideCursor,
    setFullScreen: window.setFullScreen,
    setOpacity: window.setOpacity,
    webContentsListeners,
    webContentsOnce: webContents.once,
    windowListeners,
  };
}

const layerDesktopClientSettings = Layer.mock(DesktopClientSettings.DesktopClientSettings)({
  get: Effect.succeedNone,
});

const layerElectronApp = Layer.mock(ElectronApp.ElectronApp)({
  quit: Effect.void,
});

const layerDesktopAssets = Layer.succeed(DesktopAssets.DesktopAssets, {
  iconPaths: Effect.succeed({
    ico: Option.none<string>(),
    icns: Option.none<string>(),
    png: Option.none<string>(),
  }),
  resolveResourcePath: () => Effect.succeed(Option.none<string>()),
} satisfies DesktopAssets.DesktopAssets["Service"]);

const layerDesktopServerExposure = Layer.succeed(DesktopServerExposure.DesktopServerExposure, {
  getState: Effect.die("unexpected getState"),
  backendConfig: Effect.succeed({
    port: 3773,
    bindHost: "127.0.0.1",
    httpBaseUrl: new URL("http://127.0.0.1:3773"),
    tailscaleServeEnabled: false,
    tailscaleServePort: 443,
  }),
  configureFromSettings: () => Effect.die("unexpected configureFromSettings"),
  setMode: () => Effect.die("unexpected setMode"),
  setTailscaleServeEnabled: () => Effect.die("unexpected setTailscaleServeEnabled"),
  getAdvertisedEndpoints: Effect.die("unexpected getAdvertisedEndpoints"),
} satisfies DesktopServerExposure.DesktopServerExposure["Service"]);

const layerElectronMenu = Layer.succeed(ElectronMenu.ElectronMenu, {
  pasteAndMatchStyle: Effect.void,
  setApplicationMenu: () => Effect.void,
  popupTemplate: () => Effect.void,
  showContextMenu: () => Effect.succeedNone,
  // SCIENT-FORK:START — the Dock menu opens another app window.
  setDockMenu: () => Effect.void,
  // SCIENT-FORK:END
} satisfies ElectronMenu.ElectronMenu["Service"]);

const layerElectronTheme = Layer.succeed(ElectronTheme.ElectronTheme, {
  shouldUseDarkColors: Effect.succeed(false),
  setSource: () => Effect.void,
  onUpdated: () => Effect.void,
} satisfies ElectronTheme.ElectronTheme["Service"]);

const layerDesktopEnvironmentFor = (platform: NodeJS.Platform) =>
  DesktopEnvironment.layer({ ...environmentInput, platform }).pipe(
    Layer.provide(
      Layer.mergeAll(
        NodeServices.layer,
        DesktopConfig.layerTest({
          T3CODE_PORT: "3773",
          VITE_DEV_SERVER_URL: "http://127.0.0.1:5733",
        }),
      ),
    ),
  );

const layerDesktopEnvironment = layerDesktopEnvironmentFor(environmentInput.platform);

const desktopWindowBoundsEquivalence = Schema.toEquivalence(
  DesktopAppSettings.DesktopWindowBoundsSchema,
);

function layerTest(input: {
  readonly window: Electron.BrowserWindow;
  readonly createCount: Ref.Ref<number>;
  readonly mainWindow: Ref.Ref<Option.Option<Electron.BrowserWindow>>;
  readonly createdWindowOptions?: Electron.BrowserWindowConstructorOptions[];
  readonly desktopSettings?: DesktopAppSettings.DesktopSettings;
  readonly mainWindowBoundsUpdates?: DesktopAppSettings.DesktopWindowBounds[];
  // SCIENT-FORK:START scient-window
  readonly mainWindowSizeIncreaseUpdates?: (DesktopAppSettings.DesktopWindowBounds | null)[];
  readonly mainWindowNearFullSizeUpdates?: (DesktopAppSettings.DesktopWindowBounds | null)[];
  // SCIENT-FORK:END scient-window
  readonly mainWindowMaximizedUpdates?: boolean[];
  readonly beforeMainWindowBoundsUpdate?: (
    bounds: DesktopAppSettings.DesktopWindowBounds,
  ) => Effect.Effect<void>;
  readonly setPreviewMainWindow?: (window: Electron.BrowserWindow) => Effect.Effect<void>;
  readonly destroyAll?: Effect.Effect<void>;
  readonly onWindowCreate?: Effect.Effect<void>;
  readonly openedExternalUrls?: unknown[];
  readonly onCopyText?: (text: string) => Effect.Effect<void>;
  readonly onPopupTemplate?: (input: ElectronMenu.ElectronMenuTemplateInput) => Effect.Effect<void>;
  readonly previewZoomReapplies?: number[];
  // SCIENT-FORK:START scient-window
  readonly healthReports?: unknown[];
  // SCIENT-FORK:END scient-window
  readonly onReveal?: (window: Electron.BrowserWindow) => void;
  readonly focusedWindow?: Electron.BrowserWindow;
  readonly fallbackWindow?: Electron.BrowserWindow;
  readonly platform?: NodeJS.Platform;
  readonly appearanceWindows?: ReadonlyArray<{
    readonly window: Electron.BrowserWindow;
    readonly titleBarOverlay: boolean;
  }>;
  readonly primaryPasteEnabled?: boolean;
  readonly previewPasskeyBridgeEnabled?: boolean;
}) {
  let desktopSettings = input.desktopSettings ?? DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS;
  const layerDesktopAppSettings = Layer.succeed(DesktopAppSettings.DesktopAppSettings, {
    get: Effect.sync(() => desktopSettings),
    load: Effect.sync(() => desktopSettings),
    setMainWindowBounds: (bounds, isMaximized) =>
      Effect.gen(function* () {
        if (input.beforeMainWindowBoundsUpdate) {
          yield* input.beforeMainWindowBoundsUpdate(bounds);
        }
        const changed =
          desktopSettings.mainWindowBounds === null ||
          !desktopWindowBoundsEquivalence(desktopSettings.mainWindowBounds, bounds) ||
          desktopSettings.mainWindowMaximized !== isMaximized;
        if (changed) {
          desktopSettings = {
            ...desktopSettings,
            mainWindowBounds: bounds,
            mainWindowMaximized: isMaximized,
          };
          input.mainWindowBoundsUpdates?.push(bounds);
          input.mainWindowMaximizedUpdates?.push(isMaximized);
        }
        return { settings: desktopSettings, changed };
      }),
    // SCIENT-FORK:START scient-window
    applyMainWindowSizeIncrease: (bounds) =>
      Effect.sync(() => {
        const changed = !desktopSettings.mainWindowSizeIncreaseApplied;
        if (changed) {
          desktopSettings = {
            ...desktopSettings,
            mainWindowBounds: bounds,
            mainWindowMaximized: bounds !== null && desktopSettings.mainWindowMaximized,
            mainWindowSizeIncreaseApplied: true,
          };
          input.mainWindowSizeIncreaseUpdates?.push(bounds);
        }
        return { settings: desktopSettings, changed };
      }),
    applyMainWindowNearFullSize: (bounds) =>
      Effect.sync(() => {
        const changed = !desktopSettings.mainWindowNearFullSizeApplied;
        if (changed) {
          desktopSettings = {
            ...desktopSettings,
            mainWindowBounds: bounds,
            mainWindowMaximized: bounds !== null && desktopSettings.mainWindowMaximized,
            mainWindowNearFullSizeApplied: true,
          };
          input.mainWindowNearFullSizeUpdates?.push(bounds);
        }
        return { settings: desktopSettings, changed };
      }),
    setServerExposureMode: () => Effect.die("unexpected server exposure update"),
    setTailscaleServe: () => Effect.die("unexpected Tailscale Serve update"),
    setUpdateChannel: () => Effect.die("unexpected update channel change"),
    setWslBackendEnabled: () => Effect.die("unexpected WSL backend toggle"),
    setWslDistro: () => Effect.die("unexpected WSL distro change"),
    // SCIENT-FORK:END scient-window
    setWslOnly: () => Effect.die("unexpected WSL-only toggle"),
    setLocalEnvironmentEnabled: () => Effect.die("unexpected local environment toggle"),
    // SCIENT-FORK: Scient background running.
    setKeepRunningInBackground: () => Effect.die("unexpected background running toggle"),
    applyWslWindowsFallback: Effect.die("unexpected WSL Windows fallback"),
    applyWslWindowsFallbackInMemory: Effect.die("unexpected WSL Windows fallback"),
  } satisfies DesktopAppSettings.DesktopAppSettings["Service"]);

  const layerElectronWindow = Layer.succeed(ElectronWindow.ElectronWindow, {
    create: (options) =>
      Effect.sync(() => {
        input.createdWindowOptions?.push(options);
      }).pipe(
        Effect.andThen(Ref.update(input.createCount, (count) => count + 1)),
        Effect.andThen(input.onWindowCreate ?? Effect.void),
        Effect.as(input.window),
      ),
    main: Ref.get(input.mainWindow),
    // SCIENT-FORK:START — several app windows share one desktop process.
    appWindows: Ref.get(input.mainWindow).pipe(Effect.map(Option.toArray)),
    // SCIENT-FORK:END
    currentMainOrFirst: Ref.get(input.mainWindow).pipe(
      Effect.map(Option.orElse(() => Option.fromNullishOr(input.fallbackWindow ?? null))),
    ),
    focusedMainOrFirst:
      input.focusedWindow === undefined
        ? Ref.get(input.mainWindow)
        : Effect.succeedSome(input.focusedWindow),
    setMain: (window) => Ref.set(input.mainWindow, Option.some(window)),
    clearMain: () => Ref.set(input.mainWindow, Option.none()),
    prepareReveal: () => Effect.succeed(false),
    reveal: (window) => Effect.sync(() => input.onReveal?.(window)),
    sendAll: () => Effect.void,
    destroyAll: input.destroyAll ?? Effect.void,
    syncAllAppearance: (sync) =>
      input.appearanceWindows === undefined
        ? sync(input.window, { titleBarOverlay: true })
        : Effect.forEach(
            input.appearanceWindows,
            ({ window, titleBarOverlay }) => sync(window, { titleBarOverlay }),
            { discard: true },
          ),
  } satisfies ElectronWindow.ElectronWindow["Service"]);

  return DesktopWindow.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerDesktopAssets,
        Layer.succeed(DesktopRendererHistory.DesktopRendererHistory, {
          register: () => Effect.void,
          recordMetrics: () => Effect.void,
          shutdown: Effect.void,
        }),
        // SCIENT-FORK:START scient-window
        Layer.mock(DesktopTelemetryPublisher)({
          publishHealth: (report) =>
            Effect.sync(() => {
              input.healthReports?.push(report);
            }),
        }),
        // SCIENT-FORK:END scient-window
        input.platform === undefined
          ? layerDesktopEnvironment
          : layerDesktopEnvironmentFor(input.platform),
        layerDesktopAppSettings,
        layerDesktopClientSettings,
        layerDesktopServerExposure,
        DesktopState.layer,
        layerElectronApp,
        Layer.succeed(ElectronMenu.ElectronMenu, {
          pasteAndMatchStyle: Effect.void,
          setApplicationMenu: () => Effect.void,
          showContextMenu: () => Effect.succeedNone,
          popupTemplate: input.onPopupTemplate ?? (() => Effect.void),
          // SCIENT-FORK:START — the Dock menu opens another app window.
          setDockMenu: () => Effect.void,
          // SCIENT-FORK:END
        }),
        Layer.succeed(ElectronShell.ElectronShell, {
          openExternal: (url) =>
            Effect.sync(() => {
              input.openedExternalUrls?.push(url);
              return true;
            }),
          openSystemSettings: () => Effect.succeed(true),
          copyText: input.onCopyText ?? (() => Effect.void),
          // SCIENT-FORK:START scient-window
          copyPng: () => Effect.succeed(true),
          // SCIENT-FORK:END scient-window
        } satisfies ElectronShell.ElectronShell["Service"]),
        layerElectronTheme,
        layerElectronWindow,
        Layer.succeed(DesktopPrimaryPaste.DesktopPrimaryPaste, {
          enabled: input.primaryPasteEnabled ?? true,
        }),
        Layer.mock(PreviewPasskeys.PreviewPasskeys)({
          bridgeEnabled: input.previewPasskeyBridgeEnabled ?? false,
          installSessionHandlers: () => {},
          attachGuest: () => () => {},
        }),
        Layer.mock(PreviewManager.PreviewManager)({
          getBrowserSession: () => Effect.succeed({} as Electron.Session),
          setMainWindow: input.setPreviewMainWindow ?? (() => Effect.void),
          prepareWebview: () => Effect.void,
          // SCIENT-FORK:START scient-window
          isBrowserPartition: (partition) => partition.startsWith("persist:scient-next-preview-"),
          getBrowserPartition: () => Effect.succeed("persist:scient-next-preview-test"),
          // SCIENT-FORK:END scient-window
          reapplyZoom: () =>
            Effect.sync(() => {
              input.previewZoomReapplies?.push(input.window.webContents.getZoomLevel());
            }),
        }),
      ),
    ),
    Layer.merge(DesktopState.layer),
  );
}

const makeSplashScenario = (createOutcomes: readonly (Electron.BrowserWindow | null)[]) =>
  Effect.gen(function* () {
    const createdWindows = yield* Ref.make<Electron.BrowserWindow[]>([]);
    const createCalls = yield* Ref.make(0);
    const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
    const revealedWindows = yield* Ref.make<Electron.BrowserWindow[]>([]);
    const fallbackWindow = createOutcomes.find(
      (window): window is Electron.BrowserWindow => window !== null,
    );

    const currentMainOrFirst = Effect.gen(function* () {
      const registered = yield* Ref.get(mainWindow);
      if (Option.isSome(registered)) {
        return registered;
      }
      const created = yield* Ref.get(createdWindows);
      return Option.fromNullishOr(created[0] ?? null);
    });

    const electronWindowShape = {
      create: () =>
        Effect.gen(function* () {
          const index = yield* Ref.getAndUpdate(createCalls, (count) => count + 1);
          const outcome = createOutcomes[index] ?? null;
          if (outcome === null) {
            return yield* new ElectronWindow.ElectronWindowCreateError({
              options: {
                title: null,
                width: null,
                height: null,
                minWidth: null,
                minHeight: null,
                show: null,
                modal: null,
                frame: null,
                transparent: null,
                backgroundColor: null,
                webPreferences: {
                  preload: null,
                  partition: null,
                  backgroundThrottling: null,
                  sandbox: null,
                  contextIsolation: null,
                  nodeIntegration: null,
                  webviewTag: null,
                },
              },
              cause: new Error("simulated window-open failure"),
            });
          }
          yield* Ref.update(createdWindows, (windows) => [...windows, outcome]);
          return outcome;
        }),
      main: Ref.get(mainWindow),
      // SCIENT-FORK:START — several app windows share one desktop process.
      appWindows: Ref.get(mainWindow).pipe(Effect.map(Option.toArray)),
      // SCIENT-FORK:END
      currentMainOrFirst,
      focusedMainOrFirst: currentMainOrFirst,
      setMain: (window) => Ref.set(mainWindow, Option.some(window)),
      clearMain: () => Ref.set(mainWindow, Option.none()),
      prepareReveal: () => Effect.succeed(false),
      reveal: (window) => Ref.update(revealedWindows, (windows) => [...windows, window]),
      sendAll: () => Effect.void,
      destroyAll: Effect.void,
      syncAllAppearance: (sync) =>
        fallbackWindow ? sync(fallbackWindow, { titleBarOverlay: true }) : Effect.void,
    } satisfies ElectronWindow.ElectronWindow["Service"];

    const layer = DesktopWindow.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          layerDesktopAssets,
          Layer.succeed(DesktopRendererHistory.DesktopRendererHistory, {
            register: () => Effect.void,
            recordMetrics: () => Effect.void,
            shutdown: Effect.void,
          }),
          layerDesktopEnvironment,
          DesktopAppSettings.layerTest(),
          layerDesktopClientSettings,
          layerDesktopServerExposure,
          DesktopState.layer,
          layerElectronApp,
          layerElectronMenu,
          Layer.succeed(ElectronShell.ElectronShell, {
            openExternal: () => Effect.succeed(true),
            openSystemSettings: () => Effect.succeed(true),
            copyText: () => Effect.void,
            // SCIENT-FORK:START scient-window
            copyPng: () => Effect.succeed(true),
            // SCIENT-FORK:END scient-window
          } satisfies ElectronShell.ElectronShell["Service"]),
          layerElectronTheme,
          Layer.succeed(ElectronWindow.ElectronWindow, electronWindowShape),
          Layer.succeed(DesktopPrimaryPaste.DesktopPrimaryPaste, { enabled: true }),
          Layer.mock(PreviewPasskeys.PreviewPasskeys)({
            bridgeEnabled: false,
            installSessionHandlers: () => {},
            attachGuest: () => () => {},
          }),
          Layer.mock(PreviewManager.PreviewManager)({
            getBrowserSession: () => Effect.succeed({} as Electron.Session),
            setMainWindow: () => Effect.void,
            // SCIENT-FORK:START scient-window
            isBrowserPartition: (partition) => partition.startsWith("persist:scient-next-preview-"),
            getBrowserPartition: () => Effect.succeed("persist:scient-next-preview-test"),
            // SCIENT-FORK:END scient-window
          }),
        ),
      ),
      Layer.merge(DesktopState.layer),
    );

    return { layer, createCalls, mainWindow, revealedWindows } as const;
  });

const captureOne = DesktopSnapShotId.make("11111111-1111-4111-8111-111111111111");
const captureTwo = DesktopSnapShotId.make("22222222-2222-4222-8222-222222222222");

describe("DesktopWindow", () => {
  it("restores bounds only when the window fits within a connected display", () => {
    const persistedBounds = { x: 2040, y: 80, width: 1320, height: 880 };
    const displays = [
      { x: 0, y: 0, width: 1920, height: 1080 },
      { x: 1920, y: 0, width: 2560, height: 1440 },
    ];

    assert.deepEqual(
      DesktopWindow.resolveInitialMainWindowBounds(persistedBounds, displays),
      persistedBounds,
    );
    assert.deepEqual(
      DesktopWindow.resolveInitialMainWindowBounds(persistedBounds, [displays[0]!]),
      DesktopAppSettings.DEFAULT_MAIN_WINDOW_SIZE,
    );
  });

  // SCIENT-FORK:START scient-window
  it("opens eight points inside the usable screen without changing the native minimum", () => {
    assert.deepEqual(
      DesktopWindow.resolveInitialMainWindowBounds(null, [], {
        x: 0,
        y: 24,
        width: 1180,
        height: 760,
      }),
      { width: 1164, height: 744 },
    );
    assert.deepEqual(
      DesktopWindow.resolveInitialMainWindowBounds(null, [], {
        x: 0,
        y: 25,
        width: 1728,
        height: 1005,
      }),
      { width: 1712, height: 989 },
    );
    assert.deepEqual(
      DesktopWindow.resolveInitialMainWindowBounds(null, [], {
        x: 0,
        y: 0,
        // Smaller than the native minimum of 400x360.
        width: 380,
        height: 340,
      }),
      DesktopAppSettings.MIN_MAIN_WINDOW_SIZE,
    );
  });

  it("enlarges old defaults and near-full windows once while preserving custom sizes", () => {
    const display = {
      bounds: { x: 0, y: 0, width: 1728, height: 1117 },
      workArea: { x: 0, y: 25, width: 1728, height: 1005 },
    };
    const nearFull = { x: 15, y: 39, width: 1698, height: 977 };
    const target = { x: 8, y: 33, width: 1712, height: 989 };
    assert.deepEqual(
      DesktopWindow.resolveOneTimeNearFullMainWindowBounds(nearFull, false, [display]),
      target,
    );
    assert.deepEqual(
      DesktopWindow.resolveOneTimeNearFullMainWindowBounds(
        { x: 100, y: 100, width: 1280, height: 840 },
        false,
        [display],
      ),
      target,
    );
    const custom = { x: 200, y: 100, width: 1400, height: 850 };
    assert.strictEqual(
      DesktopWindow.resolveOneTimeNearFullMainWindowBounds(custom, false, [display]),
      custom,
    );
    assert.strictEqual(
      DesktopWindow.resolveOneTimeNearFullMainWindowBounds(nearFull, true, [display]),
      nearFull,
    );
    const external = {
      bounds: { x: 1728, y: 0, width: 2560, height: 1440 },
      workArea: { x: 1728, y: 25, width: 2560, height: 1350 },
    };
    assert.deepEqual(
      DesktopWindow.resolveOneTimeNearFullMainWindowBounds(
        { x: 1900, y: 100, width: 1280, height: 840 },
        false,
        [display, external],
      ),
      { x: 1736, y: 33, width: 2544, height: 1334 },
    );
  });

  it("increases legacy bounds once on the same display without shrinking larger dimensions", () => {
    const primary = {
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      workArea: { x: 0, y: 24, width: 1920, height: 1016 },
    };
    const secondary = {
      bounds: { x: 1920, y: 0, width: 1600, height: 900 },
      workArea: { x: 1920, y: 0, width: 1600, height: 860 },
    };
    assert.deepEqual(
      DesktopWindow.resolveOneTimeMainWindowSizeIncrease(
        { x: 2250, y: 150, width: 1050, height: 690 },
        [primary, secondary],
        primary,
      ),
      { x: 2240, y: 20, width: 1280, height: 840 },
    );
    assert.deepEqual(
      DesktopWindow.resolveOneTimeMainWindowSizeIncrease(
        { x: 300, y: 100, width: 1500, height: 700 },
        [primary],
        primary,
      ),
      { x: 300, y: 100, width: 1500, height: 840 },
    );
    const alreadyLarge = { x: 50, y: 8, width: 1500, height: 900 };
    assert.strictEqual(
      DesktopWindow.resolveOneTimeMainWindowSizeIncrease(alreadyLarge, [primary], primary),
      alreadyLarge,
    );
    assert.deepEqual(
      DesktopWindow.resolveOneTimeMainWindowSizeIncrease(
        { x: 3000, y: 100, width: 1000, height: 700 },
        [primary],
        primary,
      ),
      { x: 320, y: 112, width: 1280, height: 840 },
    );
    assert.isNull(DesktopWindow.resolveOneTimeMainWindowSizeIncrease(null, [primary], primary));
  });

  it("caps the one-time increase on small screens and relocates disconnected windows", () => {
    const primary = {
      bounds: { x: 0, y: 0, width: 1180, height: 800 },
      workArea: { x: 0, y: 20, width: 1180, height: 760 },
    };
    assert.deepEqual(
      DesktopWindow.resolveOneTimeMainWindowSizeIncrease(
        { x: 100, y: 90, width: 980, height: 680 },
        [primary],
        primary,
      ),
      { x: 0, y: 20, width: 1180, height: 760 },
    );
    assert.deepEqual(
      DesktopWindow.resolveOneTimeMainWindowSizeIncrease(
        { x: 2200, y: 90, width: 1000, height: 700 },
        [primary],
        primary,
      ),
      { x: 0, y: 20, width: 1180, height: 760 },
    );
  });

  it.effect(
    "reports bounded renderer failures without reporting clean exits or private details",
    () =>
      Effect.gen(function* () {
        const fakeWindow = makeFakeBrowserWindow();
        const healthReports: unknown[] = [];
        const layer = layerTest({
          window: fakeWindow.window,
          healthReports,
          createCount: yield* Ref.make(0),
          mainWindow: yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none()),
        });
        yield* Effect.gen(function* () {
          const window = yield* DesktopWindow.DesktopWindow;
          yield* window.handleBackendReady(new URL("http://127.0.0.1:3773"));
          const gone = fakeWindow.webContentsListeners.get("render-process-gone")!;
          gone({}, { reason: "clean-exit", exitCode: 0 });
          gone({}, { reason: "oom", exitCode: 137, detail: "/private/file" });
          yield* Effect.yieldNow;
          assert.deepEqual(healthReports, [
            {
              version: 1,
              type: "scientAppHealth",
              component: "renderer",
              failureClass: "resource-exhaustion",
              exitReason: "oom",
              exitCode: 137,
            },
          ]);
        }).pipe(Effect.provide(layer));
      }),
  );
  // SCIENT-FORK:END scient-window

  it("restores a window saved 1px past a display edge, and nothing further out", () => {
    const displays = [
      { x: 0, y: 0, width: 1920, height: 1280 },
      { x: 1920, y: 0, width: 1280, height: 1920 },
    ];
    const snappedBounds = { x: 1921, y: 30, width: 1280, height: 945 };

    assert.strictEqual(
      DesktopWindow.resolveInitialMainWindowBounds(snappedBounds, displays),
      snappedBounds,
    );
    for (const bounds of [
      { x: 1922, y: 30, width: 1280, height: 945 },
      { x: 1918, y: 30, width: 1280, height: 945 },
      { x: 1921, y: -2, width: 1279, height: 945 },
      { x: 1920, y: 976, width: 1280, height: 946 },
    ]) {
      assert.deepEqual(
        DesktopWindow.resolveInitialMainWindowBounds(bounds, displays),
        DesktopAppSettings.DEFAULT_MAIN_WINDOW_SIZE,
      );
    }
  });

  it("rejects renderer navigations whose origin only serializes as null", () => {
    for (const applicationUrl of ["t3code://app/", "t3code-dev://app/"]) {
      assert.isTrue(
        DesktopWindow.isSameOriginRendererNavigation({
          applicationUrl,
          navigationUrl: `${applicationUrl}threads?id=1#latest`,
        }),
        applicationUrl,
      );
    }
    for (const navigationUrl of [
      "t3code://other/",
      "t3code://app.example/",
      "t3code://app:8080/",
      "t3code://user@other/",
      "t3code:app",
      "t3code-dev://app/",
      "file:///etc/passwd",
      "data:text/html,<p>hi</p>",
      "javascript:alert(1)",
      "about:blank",
      "blob:t3code://app/0b5e2c4a",
    ]) {
      assert.isFalse(
        DesktopWindow.isSameOriginRendererNavigation({
          applicationUrl: "t3code://app/",
          navigationUrl,
        }),
        navigationUrl,
      );
    }
    assert.isFalse(
      DesktopWindow.isSameOriginRendererNavigation({
        applicationUrl: "data:text/html,app",
        navigationUrl: "data:text/html,other",
      }),
    );
  });

  it.effect(
    "opens and reopens the window without backend readiness when local execution is disabled",
    () =>
      Effect.gen(function* () {
        const fakeWindow = makeFakeBrowserWindow();
        const createCount = yield* Ref.make(0);
        const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
        const layer = layerTest({
          window: fakeWindow.window,
          createCount,
          mainWindow,
          createdWindowOptions: [],
          desktopSettings: {
            ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
            localEnvironmentEnabled: false,
          },
        });
        yield* Effect.gen(function* () {
          const desktopWindow = yield* DesktopWindow.DesktopWindow;
          yield* desktopWindow.createMainIfBackendReady;
          assert.equal(yield* Ref.get(createCount), 1);
          yield* Ref.set(mainWindow, Option.none());
          yield* desktopWindow.activate;
          assert.equal(yield* Ref.get(createCount), 2);
          yield* Ref.set(mainWindow, Option.none());
          yield* desktopWindow.dispatchMenuAction("new-thread");
          assert.equal(yield* Ref.get(createCount), 3);
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect.each(["before", "after"] as const)(
    "keeps a closed startup window closed until activation %s backend readiness",
    (activation) =>
      Effect.gen(function* () {
        const fake = makeFakeBrowserWindow();
        const createCount = yield* Ref.make(0);
        const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
        yield* Effect.gen(function* () {
          const windows = yield* DesktopWindow.DesktopWindow;
          yield* windows.ensureMain;
          fake.windowListeners.get("ready-to-show")?.();
          fake.isDestroyed.mockReturnValue(true);
          fake.windowListeners.get("closed")?.();
          assert.isTrue(Option.isNone(yield* Ref.get(mainWindow)));
          if (activation === "after") {
            yield* windows.handleBackendReady(new URL("http://127.0.0.1:3773"));
            assert.equal(yield* Ref.get(createCount), 1);
          }
          fake.isDestroyed.mockReturnValue(false);
          yield* windows.activate;
          assert.equal(yield* Ref.get(createCount), 2);
          yield* windows.handleBackendReady(new URL("http://127.0.0.1:3773"));
          assert.equal(yield* Ref.get(createCount), 2);
        }).pipe(Effect.provide(layerTest({ window: fake.window, createCount, mainWindow })));
      }),
  );

  // SCIENT-FORK:START — running in the background opens no window on its own.
  type FakeBrowserWindow = ReturnType<typeof makeFakeBrowserWindow>;

  /** The app left running after its last window closed, ready to be asked for a window. */
  const windowless = Effect.fn("test.windowless")(function* (fake: FakeBrowserWindow) {
    const windows = yield* DesktopWindow.DesktopWindow;
    const state = yield* DesktopState.DesktopState;
    yield* windows.handleBackendReady(new URL("http://127.0.0.1:3773"));
    fake.isDestroyed.mockReturnValue(true);
    fake.windowListeners.get("closed")?.();
    yield* Ref.set(state.background, true);
    fake.isDestroyed.mockReturnValue(false);
    return { windows, state };
  });

  /** Fires the window's first paint and waits for its reveal. */
  const paint = (fake: FakeBrowserWindow, revealed: { promise: Promise<void> }) =>
    Effect.sync(() => fake.windowListeners.get("ready-to-show")?.()).pipe(
      Effect.andThen(Effect.promise(() => revealed.promise)),
    );

  it.effect(
    "opens no window on a backend restart while in the background, and ends it once one shows",
    () =>
      Effect.gen(function* () {
        const fake = makeFakeBrowserWindow();
        const createCount = yield* Ref.make(0);
        const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
        const revealed = Promise.withResolvers<void>();
        yield* Effect.gen(function* () {
          const { windows, state } = yield* windowless(fake);
          yield* windows.handleBackendNotReady;
          yield* windows.handleBackendReady(new URL("http://127.0.0.1:3773"));
          assert.equal(yield* Ref.get(createCount), 1);
          yield* windows.activate;
          assert.equal(yield* Ref.get(createCount), 2);
          // Created but not yet shown: launching Scient again must still be able to retry.
          assert.isTrue(yield* Ref.get(state.background));
          yield* paint(fake, revealed);
          assert.isFalse(yield* Ref.get(state.background));
        }).pipe(
          Effect.provide(
            layerTest({
              window: fake.window,
              createCount,
              mainWindow,
              onReveal: () => revealed.resolve(),
            }),
          ),
        );
      }),
  );

  it.effect("an activation while the backend is down opens the main window once it is ready", () =>
    Effect.gen(function* () {
      const fake = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      yield* Effect.gen(function* () {
        const { windows } = yield* windowless(fake);
        yield* windows.handleBackendNotReady;
        yield* windows.activate;
        assert.equal(yield* Ref.get(createCount), 1);
        yield* windows.handleBackendReady(new URL("http://127.0.0.1:3773"));
        assert.equal(yield* Ref.get(createCount), 2);
      }).pipe(Effect.provide(layerTest({ window: fake.window, createCount, mainWindow })));
    }),
  );

  /** Background facts recorded in memory, as the Windows desktop would journal them. */
  const backgroundFacts = Effect.gen(function* () {
    const recorded: Array<Readonly<Record<string, string | number | boolean>>> = [];
    const facts = yield* DesktopBackgroundFacts.make({
      platform: "win32",
      record: (_name, properties) => Effect.sync(() => void recorded.push(properties)),
    });
    return { facts, recorded };
  });

  it.effect(
    "reports a backend restart while windowless, and a return only once a window shows",
    () =>
      Effect.gen(function* () {
        const fake = makeFakeBrowserWindow();
        const createCount = yield* Ref.make(0);
        const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
        const revealed = Promise.withResolvers<void>();
        const { facts, recorded } = yield* backgroundFacts;
        yield* Effect.gen(function* () {
          const { windows } = yield* windowless(fake);
          yield* facts.windowlessStarted;
          yield* windows.handleBackendNotReady;
          yield* windows.handleBackendReady(new URL("http://127.0.0.1:3773"));
          yield* TestClock.adjust("2 hours");
          yield* windows.activate.pipe(
            Effect.provideService(DesktopBackgroundFacts.CurrentReturnVia, "tray"),
          );
          assert.equal(yield* Ref.get(createCount), 2);
          // Created hidden: nothing has come back yet.
          assert.deepEqual(recorded, [{ kind: "backend-restarted", platform: "windows" }]);
          yield* paint(fake, revealed);
        }).pipe(
          Effect.provide(
            layerTest({
              window: fake.window,
              createCount,
              mainWindow,
              onReveal: () => revealed.resolve(),
            }),
          ),
          Effect.provideService(DesktopBackgroundFacts.DesktopBackgroundFacts, facts),
        );
        assert.deepEqual(recorded, [
          { kind: "backend-restarted", platform: "windows" },
          { kind: "window-returned", platform: "windows", via: "tray", windowlessBucket: "1-6h" },
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect("an activation while the backend is down reports its way once the window shows", () =>
    Effect.gen(function* () {
      const fake = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const revealed = Promise.withResolvers<void>();
      const { facts, recorded } = yield* backgroundFacts;
      yield* Effect.gen(function* () {
        const { windows } = yield* windowless(fake);
        yield* facts.windowlessStarted;
        yield* windows.handleBackendNotReady;
        yield* windows.activate.pipe(
          Effect.provideService(DesktopBackgroundFacts.CurrentReturnVia, "second-launch"),
        );
        yield* windows.handleBackendReady(new URL("http://127.0.0.1:3773"));
        assert.deepEqual(recorded, []);
        yield* paint(fake, revealed);
      }).pipe(
        Effect.provide(
          layerTest({
            window: fake.window,
            createCount,
            mainWindow,
            onReveal: () => revealed.resolve(),
          }),
        ),
        Effect.provideService(DesktopBackgroundFacts.DesktopBackgroundFacts, facts),
      );
      assert.deepEqual(recorded, [
        {
          kind: "window-returned",
          platform: "windows",
          via: "second-launch",
          windowlessBucket: "under-1m",
        },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("a failed reopen is an attempt; Scient stays windowless and a retry can succeed", () =>
    Effect.gen(function* () {
      const fake = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const failCreate = yield* Ref.make(false);
      const revealed = Promise.withResolvers<void>();
      const { facts, recorded } = yield* backgroundFacts;
      yield* Effect.gen(function* () {
        const { windows, state } = yield* windowless(fake);
        yield* facts.windowlessStarted;
        yield* Ref.set(failCreate, true);
        yield* Effect.exit(
          windows.activate.pipe(
            Effect.provideService(DesktopBackgroundFacts.CurrentReturnVia, "dock"),
          ),
        );
        assert.isTrue(yield* Ref.get(state.background));
        yield* Ref.set(failCreate, false);
        yield* TestClock.adjust("20 minutes");
        yield* windows.activate.pipe(
          Effect.provideService(DesktopBackgroundFacts.CurrentReturnVia, "second-launch"),
        );
        yield* paint(fake, revealed);
      }).pipe(
        Effect.provide(
          layerTest({
            window: fake.window,
            createCount,
            mainWindow,
            onReveal: () => revealed.resolve(),
            onWindowCreate: Ref.get(failCreate).pipe(
              Effect.flatMap((fail) => (fail ? Effect.die("no window") : Effect.void)),
            ),
          }),
        ),
        Effect.provideService(DesktopBackgroundFacts.DesktopBackgroundFacts, facts),
      );
      assert.deepEqual(recorded, [
        {
          kind: "window-not-shown",
          platform: "windows",
          via: "dock",
          windowlessBucket: "under-1m",
        },
        {
          kind: "window-returned",
          platform: "windows",
          via: "second-launch",
          windowlessBucket: "10-60m",
        },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "a page that fails to load is a failed attempt, and the next request loads it again",
    () =>
      Effect.gen(function* () {
        const fake = makeFakeBrowserWindow();
        const createCount = yield* Ref.make(0);
        const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
        const revealed = Promise.withResolvers<void>();
        const { facts, recorded } = yield* backgroundFacts;
        yield* Effect.gen(function* () {
          const { windows } = yield* windowless(fake);
          yield* facts.windowlessStarted;
          yield* windows.activate.pipe(
            Effect.provideService(DesktopBackgroundFacts.CurrentReturnVia, "tray"),
          );
          // The older second-instance reveal leaves it to the readiness-aware path.
          assert.isTrue(isAwaitingFirstReveal(fake.window));
          fake.webContentsListeners.get("did-fail-load")?.({}, -105, "NAME_NOT_RESOLVED", "", true);
          yield* Effect.yieldNow;
          const loads = fake.loadURL.mock.calls.length;
          yield* windows.activate.pipe(
            Effect.provideService(DesktopBackgroundFacts.CurrentReturnVia, "second-launch"),
          );
          assert.equal(fake.loadURL.mock.calls.length, loads + 1);
          yield* paint(fake, revealed);
          assert.isFalse(isAwaitingFirstReveal(fake.window));
        }).pipe(
          Effect.provide(
            layerTest({
              window: fake.window,
              createCount,
              mainWindow,
              onReveal: () => revealed.resolve(),
            }),
          ),
          Effect.provideService(DesktopBackgroundFacts.DesktopBackgroundFacts, facts),
        );
        assert.deepEqual(recorded, [
          {
            kind: "window-not-shown",
            platform: "windows",
            via: "tray",
            windowlessBucket: "under-1m",
          },
          {
            kind: "window-returned",
            platform: "windows",
            via: "second-launch",
            windowlessBucket: "under-1m",
          },
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect("a window opened while windowless is marked before its awaited setup", () =>
    Effect.gen(function* () {
      const fake = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const markedDuringSetup: boolean[] = [];
      yield* Effect.gen(function* () {
        const { windows } = yield* windowless(fake);
        markedDuringSetup.length = 0;
        yield* windows.activate;
      }).pipe(
        Effect.provide(
          layerTest({
            window: fake.window,
            createCount,
            mainWindow,
            // Preview setup can wait on an earlier window's cleanup while the window exists.
            setPreviewMainWindow: (window) =>
              Effect.sync(() => void markedDuringSetup.push(isAwaitingFirstReveal(window))),
          }),
        ),
      );
      assert.deepEqual(markedDuringSetup, [true]);
    }),
  );

  it.effect("a window that recovered from a failed load is never reloaded by activation", () =>
    Effect.gen(function* () {
      const fake = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const revealed = Promise.withResolvers<void>();
      yield* Effect.gen(function* () {
        const { windows } = yield* windowless(fake);
        yield* windows.activate;
        fake.webContentsListeners.get("did-fail-load")?.({}, -105, "NAME_NOT_RESOLVED", "", true);
        // Crash recovery or a later load finished the page before anyone asked again.
        fake.webContentsListeners.get("did-finish-load")?.();
        const loads = fake.loadURL.mock.calls.length;
        yield* windows.activate;
        assert.equal(fake.loadURL.mock.calls.length, loads);
        yield* paint(fake, revealed);
        yield* windows.activate;
        assert.equal(fake.loadURL.mock.calls.length, loads);
      }).pipe(
        Effect.provide(
          layerTest({
            window: fake.window,
            createCount,
            mainWindow,
            onReveal: () => revealed.resolve(),
          }),
        ),
      );
    }),
  );
  // SCIENT-FORK:END

  it.effect.each(["renderer", "backend"] as const)(
    "reveals the painted boot shell when %s becomes ready first",
    (first) =>
      Effect.gen(function* () {
        const fake = makeFakeBrowserWindow();
        const createCount = yield* Ref.make(0);
        const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
        const reveal = vi.fn();
        const painted = Promise.withResolvers<void>();
        yield* Effect.gen(function* () {
          const windows = yield* DesktopWindow.DesktopWindow;
          yield* windows.ensureMain;
          assert.equal(fake.loadURL.mock.calls.length, 1);
          yield* windows.activate;
          yield* windows.revealOrCreateMain;
          yield* windows.dispatchMenuAction("open-settings");
          assert.equal(reveal.mock.calls.length, 0);
          if (first === "backend") {
            yield* windows.handleBackendReady(new URL("http://127.0.0.1:3773"));
            assert.equal(reveal.mock.calls.length, 0);
          }
          fake.windowListeners.get("ready-to-show")?.();
          yield* Effect.promise(() => painted.promise);
          assert.equal(reveal.mock.calls.length, 1);
          yield* windows.handleBackendReady(new URL("http://127.0.0.1:3773"));
          assert.equal(yield* Ref.get(createCount), 1);
          assert.equal(reveal.mock.calls.length, 1);
          yield* windows.handleBackendNotReady;
          yield* windows.activate;
          assert.equal(reveal.mock.calls.length, 2);
        }).pipe(
          Effect.provide(
            layerTest({
              window: fake.window,
              createCount,
              mainWindow,
              onReveal: () => {
                reveal();
                painted.resolve();
              },
            }),
          ),
        );
      }),
  );

  it.effect("leaves Cmd+W to the renderer and blocks repeated presses", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const layer = layerTest({
        window: fakeWindow.window,
        createCount,
        mainWindow,
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        const beforeInput = fakeWindow.webContentsListeners.get("before-input-event");
        if (!beforeInput) {
          return yield* Effect.die("before-input-event listener was not registered");
        }

        let prevented = false;
        const event = { preventDefault: () => (prevented = true) };
        const input = {
          type: "keyDown",
          isAutoRepeat: true,
          key: "W",
          meta: true,
          control: false,
          alt: false,
          shift: false,
        };
        beforeInput(event, input);
        assert.isTrue(prevented);

        prevented = false;
        beforeInput(event, { ...input, isAutoRepeat: false });
        assert.isFalse(prevented);

        prevented = false;
        beforeInput(event, { ...input, meta: false });
        assert.isFalse(prevented);

        assert.deepEqual(
          fakeWindow.setIgnoreMenuShortcuts.mock.calls.map(([ignore]) => ignore),
          [true, true, false],
        );
        beforeInput(event, { ...input, key: "r", isAutoRepeat: false });
        assert.isFalse(fakeWindow.setIgnoreMenuShortcuts.mock.lastCall?.[0]);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("ignores input that arrives after the window is destroyed", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const layer = layerTest({
        window: fakeWindow.window,
        createCount,
        mainWindow,
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        const beforeInput = fakeWindow.webContentsListeners.get("before-input-event");
        const inputEvent = fakeWindow.webContentsListeners.get("input-event");
        if (!beforeInput || !inputEvent) {
          return yield* Effect.die("input listeners were not registered");
        }

        // Electron throws on any member access of a destroyed BrowserWindow.
        fakeWindow.isDestroyed.mockReturnValue(true);
        Object.defineProperty(fakeWindow.window, "webContents", {
          get: () => {
            throw new TypeError("Object has been destroyed");
          },
        });

        // A held Cmd+Q quits from the grace timer, so the trailing Q keyUp lands here.
        assert.doesNotThrow(() =>
          beforeInput(
            { preventDefault: () => {} },
            {
              type: "keyUp",
              isAutoRepeat: false,
              key: "q",
              meta: true,
              control: false,
              alt: false,
              shift: false,
            },
          ),
        );
        assert.doesNotThrow(() => inputEvent({}, { type: "gestureScrollEnd" }));
      }).pipe(Effect.provide(layer));
    }),
  );

  // Chromium hands the main window's zoom level down to embedded preview
  // guests, so every app zoom has to put the preview browser back at its own
  // zoom or zooming the UI drags the previewed page with it.
  it.effect("zooms main with a focused popup and reapplies preview zoom", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const popup = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const previewZoomReapplies: number[] = [];
      const layer = layerTest({
        window: fakeWindow.window,
        createCount,
        mainWindow,
        previewZoomReapplies,
        focusedWindow: popup.window,
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        yield* desktopWindow.zoomMain("out");
        yield* desktopWindow.zoomMain("out");
        yield* desktopWindow.zoomMain("in");
        yield* desktopWindow.zoomMain("reset");

        assert.deepEqual(
          fakeWindow.setZoomLevel.mock.calls.map(([level]) => level),
          [-0.5, -1, -0.5, 0],
        );
        assert.deepEqual(previewZoomReapplies, [-0.5, -1, -0.5, 0]);
        assert.equal(popup.setZoomLevel.mock.calls.length, 0);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("zooms the app from Ctrl+wheel like the menu does", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const previewZoomReapplies: number[] = [];
      const layer = layerTest({
        window: fakeWindow.window,
        createCount,
        mainWindow,
        previewZoomReapplies,
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        const zoomChanged = fakeWindow.webContentsListeners.get("zoom-changed");
        if (!zoomChanged) return yield* Effect.die("zoom-changed listener was not registered");
        zoomChanged({}, "in");
        zoomChanged({}, "out");
        zoomChanged({}, "out");

        assert.deepEqual(
          fakeWindow.setZoomLevel.mock.calls.map(([level]) => level),
          [0.5, 0, -0.5],
        );
        assert.deepEqual(previewZoomReapplies, [0.5, 0, -0.5]);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("routes menu commands to the main window even when a popup has focus", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const popup = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const layer = layerTest({
        window: fakeWindow.window,
        createCount,
        mainWindow,
        focusedWindow: popup.window,
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        yield* desktopWindow.runMainContentsCommand("reload");
        yield* desktopWindow.runMainContentsCommand("forceReload");
        yield* desktopWindow.runMainContentsCommand("toggleDevTools");
        yield* desktopWindow.dispatchMenuAction("open-settings");

        // SCIENT-FORK:START scient-window
        assert.deepEqual(fakeWindow.send.mock.calls, [
          [MENU_ACTION_CHANNEL, "reload-main"],
          [MENU_ACTION_CHANNEL, "force-reload-main"],
          [MENU_ACTION_CHANNEL, "open-settings"],
        ]);
        assert.equal(popup.send.mock.calls.length, 0);
        assert.equal(fakeWindow.reload.mock.calls.length, 0);
        assert.equal(fakeWindow.reloadIgnoringCache.mock.calls.length, 0);
        assert.equal(fakeWindow.toggleDevTools.mock.calls.length, 1);
        assert.equal(popup.reload.mock.calls.length, 0);
        assert.equal(popup.reloadIgnoringCache.mock.calls.length, 0);
        assert.equal(popup.toggleDevTools.mock.calls.length, 0);
        assert.equal(popup.send.mock.calls.length, 0);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect(
    "dispatches guarded reload to main rather than a focused popup without revealing it",
    () =>
      Effect.gen(function* () {
        const main = makeFakeBrowserWindow();
        const popup = makeFakeBrowserWindow();
        const createCount = yield* Ref.make(0);
        const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(
          Option.some(main.window),
        );
        const onReveal = vi.fn();
        const layer = layerTest({
          window: main.window,
          createCount,
          mainWindow,
          focusedWindow: popup.window,
          onReveal,
        });

        yield* Effect.gen(function* () {
          const desktopWindow = yield* DesktopWindow.DesktopWindow;
          yield* desktopWindow.runMainContentsCommand("reload");
          yield* desktopWindow.runMainContentsCommand("forceReload");

          assert.deepEqual(main.send.mock.calls, [
            [MENU_ACTION_CHANNEL, "reload-main"],
            [MENU_ACTION_CHANNEL, "force-reload-main"],
          ]);
          assert.equal(popup.send.mock.calls.length, 0);
          assert.equal(main.reload.mock.calls.length, 0);
          assert.equal(main.reloadIgnoringCache.mock.calls.length, 0);
          assert.equal(popup.reload.mock.calls.length, 0);
          assert.equal(popup.reloadIgnoringCache.mock.calls.length, 0);
          assert.equal(onReveal.mock.calls.length, 0);
          assert.equal(yield* Ref.get(createCount), 0);
        }).pipe(Effect.provide(layer));
      }),
  );

  // SCIENT-FORK:START scient-window-fix-guards - upstream's snap dropped this fix guard

  // regression: c1b2210411 fix(desktop): keep the sidebar brand and window buttons aligned (#11906)
  it.effect("keeps macOS window buttons centered when zooming and leaving fullscreen", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const layer = layerTest({ window: fakeWindow.window, createCount, mainWindow });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        for (const direction of ["in", "in", "out", "reset", "out"] as const) {
          yield* desktopWindow.zoomMain(direction);
          const position = fakeWindow.setWindowButtonPosition.mock.lastCall?.[0];
          assert.isDefined(position);
          const headerCenter = 26 * fakeWindow.window.webContents.getZoomFactor();
          assert.isAtMost(Math.abs(position.y + 7 - headerCenter), 0.5);
          assert.equal(position.x, 16);
        }

        fakeWindow.isFullScreen.mockReturnValue(true);
        fakeWindow.setWindowButtonPosition.mockClear();
        yield* desktopWindow.zoomMain("reset");
        assert.equal(fakeWindow.setWindowButtonPosition.mock.calls.length, 0);

        fakeWindow.isFullScreen.mockReturnValue(false);
        fakeWindow.windowListeners.get("leave-full-screen")?.();
        assert.deepEqual(fakeWindow.setWindowButtonPosition.mock.lastCall, [{ x: 16, y: 19 }]);
      }).pipe(Effect.provide(layer));
    }),
  );
  // SCIENT-FORK:END scient-window-fix-guards

  it.effect("applies the size increase to a legacy maximized window before opening", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const createdWindowOptions: Electron.BrowserWindowConstructorOptions[] = [];
      const mainWindowSizeIncreaseUpdates: (DesktopAppSettings.DesktopWindowBounds | null)[] = [];
      const layer = layerTest({
        window: fakeWindow.window,
        createCount,
        mainWindow,
        createdWindowOptions,
        mainWindowSizeIncreaseUpdates,
        desktopSettings: {
          ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
          mainWindowBounds: { x: 760, y: 340, width: 1000, height: 700 },
          mainWindowMaximized: true,
          mainWindowSizeIncreaseApplied: false,
        },
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        assert.deepEqual(mainWindowSizeIncreaseUpdates, [
          { x: 640, y: 200, width: 1280, height: 840 },
        ]);
        assert.equal(createdWindowOptions[0]?.width, 1280);
        assert.equal(createdWindowOptions[0]?.height, 840);
        assert.equal(createdWindowOptions[0]?.x, 640);
        assert.equal(createdWindowOptions[0]?.y, 200);
        assert.equal(fakeWindow.maximize.mock.calls.length, 0);
        fakeWindow.windowListeners.get("ready-to-show")?.();
        assert.equal(fakeWindow.maximize.mock.calls.length, 1);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("opens a saved near-full window at the new size once", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const createdWindowOptions: Electron.BrowserWindowConstructorOptions[] = [];
      const mainWindowNearFullSizeUpdates: (DesktopAppSettings.DesktopWindowBounds | null)[] = [];
      const layer = layerTest({
        window: fakeWindow.window,
        createCount,
        mainWindow,
        createdWindowOptions,
        mainWindowNearFullSizeUpdates,
        desktopSettings: {
          ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
          mainWindowBounds: { x: 15, y: 15, width: 1890, height: 1010 },
          mainWindowNearFullSizeApplied: false,
        },
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        assert.deepEqual(mainWindowNearFullSizeUpdates, [
          { x: 8, y: 8, width: 1904, height: 1024 },
        ]);
        assert.equal(createdWindowOptions[0]?.width, 1904);
        assert.equal(createdWindowOptions[0]?.height, 1024);
        assert.equal(createdWindowOptions[0]?.x, 8);
        assert.equal(createdWindowOptions[0]?.y, 8);
        // SCIENT-FORK:END scient-window
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("reloads only the browser page selected through its context menu", () =>
    Effect.gen(function* () {
      const main = makeFakeBrowserWindow();
      const guest = makeFakeBrowserWindow();
      const otherGuest = makeFakeBrowserWindow();
      const popup = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const menus = yield* Queue.unbounded<ElectronMenu.ElectronMenuTemplateInput>();

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        const attach = main.webContentsListeners.get("did-attach-webview");
        if (!attach) return yield* Effect.die("did-attach-webview listener was not registered");
        attach({}, guest.window.webContents);
        attach({}, otherGuest.window.webContents);
        const openPopup = guest.webContentsListeners.get("did-create-window");
        if (!openPopup) return yield* Effect.die("did-create-window listener was not registered");
        openPopup(popup.window);

        const pages = [main, guest, otherGuest, popup];
        for (const page of pages) {
          const contextMenu = page.webContentsListeners.get("context-menu");
          if (!contextMenu) return yield* Effect.die("context-menu listener was not registered");
          contextMenu(
            { preventDefault: vi.fn() },
            {
              misspelledWord: "",
              linkURL: "",
              mediaType: "none",
              editFlags: { canCut: false, canCopy: true, canPaste: false, canSelectAll: true },
            },
          );
          const menu = yield* Queue.take(menus);
          assert.deepEqual(
            menu.template.filter((item) => item.role).map((item) => [item.role, item.enabled]),
            [
              ["cut", false],
              ["copy", true],
              ["paste", false],
              ["selectAll", true],
            ],
          );
          const reload = menu.template.find((item) => item.label === "Reload");
          if (page === main) {
            assert.isUndefined(reload);
            continue;
          }
          if (!reload?.click) return yield* Effect.die("browser context menu has no Reload action");
          assert.isUndefined(reload.accelerator);
          reload.click({} as Electron.MenuItem, main.window, {} as KeyboardEvent);
          assert.equal(page.reload.mock.calls.length, 1);
          for (const otherPage of pages) {
            if (otherPage !== page) assert.equal(otherPage.reload.mock.calls.length, 0);
          }
          vi.mocked(page.window.webContents.isDestroyed).mockReturnValue(true);
          reload.click({} as Electron.MenuItem, main.window, {} as KeyboardEvent);
          assert.equal(page.reload.mock.calls.length, 1);
          page.reload.mockClear();
        }
      }).pipe(
        Effect.provide(
          layerTest({
            window: main.window,
            createCount,
            mainWindow,
            onPopupTemplate: (menu) => Queue.offer(menus, menu).pipe(Effect.asVoid),
          }),
        ),
      );
    }),
  );

  it.effect("recreates main for Settings when only an unregistered popup survives", () =>
    Effect.gen(function* () {
      const main = makeFakeBrowserWindow();
      const auxiliary = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());

      yield* Effect.gen(function* () {
        const windows = yield* DesktopWindow.DesktopWindow;
        yield* windows.dispatchMenuAction("open-settings");
        assert.deepEqual(main.send.mock.calls, [["desktop:menu-action", "open-settings"]]);
        assert.equal(auxiliary.send.mock.calls.length, 0);
        assert.equal(yield* Ref.get(createCount), 1);
        assert.strictEqual(yield* windows.ensureMain, main.window);
        assert.equal(yield* Ref.get(createCount), 1);
      }).pipe(
        Effect.provide(
          layerTest({
            window: main.window,
            createCount,
            mainWindow,
            fallbackWindow: auxiliary.window,
            desktopSettings: {
              ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
              localEnvironmentEnabled: false,
            },
          }),
        ),
      );
    }),
  );

  it.effect("does not open main or splash windows once quitting has started", () =>
    Effect.gen(function* () {
      const fake = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      yield* Effect.gen(function* () {
        const windows = yield* DesktopWindow.DesktopWindow;
        const state = yield* DesktopState.DesktopState;
        yield* Ref.set(state.quitting, true);

        yield* windows.showConnectingSplash;
        yield* windows.handleBackendReady(new URL("http://127.0.0.1:3773"));
        yield* windows.activate;
        yield* windows.dispatchMenuAction("open-settings");
        for (const creation of [
          windows.createMain,
          windows.ensureMain,
          windows.revealOrCreateMain,
        ]) {
          assert.isTrue(Exit.isFailure(yield* Effect.exit(creation)));
        }

        assert.equal(yield* Ref.get(createCount), 0);
        assert.isTrue(Option.isNone(yield* Ref.get(mainWindow)));
        assert.equal(fake.send.mock.calls.length, 0);
      }).pipe(Effect.provide(layerTest({ window: fake.window, createCount, mainWindow })));
    }),
  );

  it.effect.each(["main", "splash"] as const)(
    "destroys a %s window when quit races native creation without loading or revealing it",
    (kind) =>
      Effect.gen(function* () {
        const fake = makeFakeBrowserWindow();
        const createCount = yield* Ref.make(0);
        const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
        const creationStarted = yield* Deferred.make<void>();
        const releaseCreation = yield* Deferred.make<void>();
        const reveal = vi.fn();
        const layer = layerTest({
          window: fake.window,
          createCount,
          mainWindow,
          onWindowCreate: Deferred.succeed(creationStarted, undefined).pipe(
            Effect.andThen(Deferred.await(releaseCreation)),
          ),
          destroyAll: Effect.sync(() => fake.isDestroyed.mockReturnValue(true)),
          onReveal: reveal,
        });

        yield* Effect.gen(function* () {
          const windows = yield* DesktopWindow.DesktopWindow;
          const state = yield* DesktopState.DesktopState;
          const fiber = yield* (
            kind === "splash"
              ? windows.showConnectingSplash
              : windows.handleBackendReady(new URL("http://127.0.0.1:3773"))
          ).pipe(Effect.forkChild({ startImmediately: true }));
          yield* Deferred.await(creationStarted);
          yield* Ref.set(state.quitting, true);
          yield* Deferred.succeed(releaseCreation, undefined);
          assert.isTrue(Exit.isSuccess(yield* Fiber.await(fiber)));
          assert.equal(yield* Ref.get(createCount), 1);
          assert.isTrue(fake.window.isDestroyed());
          assert.isTrue(Option.isNone(yield* Ref.get(mainWindow)));
          assert.equal(fake.loadURL.mock.calls.length, 0);
          assert.equal(fake.openDevTools.mock.calls.length, 0);
          assert.equal(reveal.mock.calls.length, 0);
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect.each(["backend ready", "activation", "renderer event"] as const)(
    "quietly cancels %s when quit races preview cleanup",
    (entry) =>
      Effect.gen(function* () {
        const fake = makeFakeBrowserWindow();
        const createCount = yield* Ref.make(0);
        const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
        const previewStarted = yield* Deferred.make<void>();
        const releasePreview = yield* Deferred.make<void>();
        const reveal = vi.fn();
        const warnings: unknown[] = [];
        const logger = Logger.make(({ logLevel, message }) => {
          if (logLevel === "Warn" || logLevel === "Error") warnings.push(message);
        });
        const layer = layerTest({
          window: fake.window,
          createCount,
          mainWindow,
          desktopSettings: {
            ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
            localEnvironmentEnabled: false,
          },
          setPreviewMainWindow: () =>
            Deferred.succeed(previewStarted, undefined).pipe(
              Effect.andThen(Deferred.await(releasePreview)),
            ),
          destroyAll: Effect.sync(() => fake.isDestroyed.mockReturnValue(true)),
          onReveal: reveal,
        });

        yield* Effect.gen(function* () {
          const windows = yield* DesktopWindow.DesktopWindow;
          const state = yield* DesktopState.DesktopState;
          const creation =
            entry === "backend ready"
              ? windows.handleBackendReady(new URL("http://127.0.0.1:3773"))
              : entry === "activation"
                ? windows.activate
                : windows.dispatchMenuAction("open-settings");
          const fiber = yield* creation.pipe(Effect.forkChild({ startImmediately: true }));
          yield* Deferred.await(previewStarted);
          yield* Ref.set(state.quitting, true);
          // Cover both an already-destroyed window and one shutdown has yet to destroy.
          fake.isDestroyed.mockReturnValue(entry !== "backend ready");
          yield* Deferred.succeed(releasePreview, undefined);

          assert.isTrue(Exit.isSuccess(yield* Fiber.await(fiber)));
          assert.isTrue(fake.window.isDestroyed());
          assert.isTrue(Option.isNone(yield* Ref.get(mainWindow)));
          assert.equal(fake.loadURL.mock.calls.length, 0);
          assert.equal(fake.openDevTools.mock.calls.length, 0);
          assert.equal(fake.send.mock.calls.length, 0);
          assert.equal(reveal.mock.calls.length, 0);
          assert.deepEqual(warnings, []);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(layer, Logger.layer([logger], { mergeWithExisting: false })),
          ),
        );
      }),
  );

  it.effect("persists normal bounds and state for a maximized window", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      fakeWindow.isMaximized.mockReturnValue(true);
      fakeWindow.getBounds.mockReturnValue({ x: 0, y: 0, width: 1920, height: 1080 });
      fakeWindow.getNormalBounds.mockReturnValue({ x: 220, y: 140, width: 1380, height: 920 });
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const mainWindowBoundsUpdates: DesktopAppSettings.DesktopWindowBounds[] = [];
      const mainWindowMaximizedUpdates: boolean[] = [];
      const layer = layerTest({
        window: fakeWindow.window,
        createCount,
        mainWindow,
        mainWindowBoundsUpdates,
        mainWindowMaximizedUpdates,
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        const close = fakeWindow.windowListeners.get("close");
        if (!close) {
          return yield* Effect.die("window close listener was not registered");
        }
        close();
        yield* Effect.promise(() => Promise.resolve());

        assert.deepEqual(mainWindowBoundsUpdates, [{ x: 220, y: 140, width: 1380, height: 920 }]);
        assert.deepEqual(mainWindowMaximizedUpdates, [true]);
        assert.equal(fakeWindow.getNormalBounds.mock.calls.length, 1);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect.each([
    { normal: "on display 1", width: 1920, height: 1080, x: 220 },
    { normal: "on display 1", width: 1280, height: 720, x: 220 },
    { normal: "straddling both displays", width: 1920, height: 1080, x: 1800 },
  ])(
    "persists bounds on the display a maximized window was moved to ($width x $height, normal $normal)",
    ({ width, height, x }) =>
      Effect.gen(function* () {
        const displayOne = { x: 0, y: 0, width: 1920, height: 1080 };
        const displayTwo = { x: 1920, y: 0, width, height };
        const getAllDisplays = vi.mocked(Electron.screen.getAllDisplays);
        getAllDisplays.mockReturnValue([
          { bounds: displayOne, workArea: displayOne },
          { bounds: displayTwo, workArea: displayTwo },
        ] as unknown as Electron.Display[]);
        const fakeWindow = makeFakeBrowserWindow();
        fakeWindow.isMaximized.mockReturnValue(true);
        fakeWindow.getBounds.mockReturnValue(displayTwo);
        fakeWindow.getNormalBounds.mockReturnValue({ x, y: 140, width: 1380, height: 920 });
        const createCount = yield* Ref.make(0);
        const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
        const mainWindowBoundsUpdates: DesktopAppSettings.DesktopWindowBounds[] = [];
        const mainWindowMaximizedUpdates: boolean[] = [];
        const layer = layerTest({
          window: fakeWindow.window,
          createCount,
          mainWindow,
          mainWindowBoundsUpdates,
          mainWindowMaximizedUpdates,
        });

        yield* Effect.gen(function* () {
          const desktopWindow = yield* DesktopWindow.DesktopWindow;
          yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

          const move = fakeWindow.windowListeners.get("move");
          if (!move) {
            return yield* Effect.die("window move listener was not registered");
          }
          move();
          yield* TestClock.adjust(500);
          yield* Effect.promise(() => Promise.resolve());

          const persisted = mainWindowBoundsUpdates.at(-1);
          assert.isDefined(persisted, "maximized window bounds were not persisted");
          const persistedDisplay = [displayOne, displayTwo].findIndex(
            (display) =>
              persisted.x >= display.x &&
              persisted.y >= display.y &&
              persisted.x + persisted.width <= display.x + display.width &&
              persisted.y + persisted.height <= display.y + display.height,
          );
          assert.equal(
            persistedDisplay,
            1,
            `window maximized on display 2 persisted bounds ${JSON.stringify(persisted)}, which restore on display ${persistedDisplay + 1}`,
          );
          assert.deepEqual(mainWindowMaximizedUpdates, [true]);
        }).pipe(
          Effect.provide(layer),
          Effect.ensuring(Effect.sync(() => getAllDisplays.mockReset())),
        );
      }),
  );

  it.effect("preserves unrestorable bounds until the user changes the window", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const mainWindowBoundsUpdates: DesktopAppSettings.DesktopWindowBounds[] = [];
      const layer = layerTest({
        window: fakeWindow.window,
        createCount,
        mainWindow,
        mainWindowBoundsUpdates,
        desktopSettings: {
          ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
          mainWindowBounds: { x: 2040, y: 80, width: 1320, height: 880 },
        },
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        const close = fakeWindow.windowListeners.get("close");
        const move = fakeWindow.windowListeners.get("move");
        if (!close || !move) {
          return yield* Effect.die("window lifecycle listeners were not registered");
        }

        close();
        yield* Effect.promise(() => Promise.resolve());
        assert.deepEqual(mainWindowBoundsUpdates, []);

        fakeWindow.getBounds.mockReturnValue({ x: 80, y: 60, width: 1280, height: 840 });
        move();
        yield* TestClock.adjust(500);
        yield* Effect.promise(() => Promise.resolve());
        assert.deepEqual(mainWindowBoundsUpdates, [{ x: 80, y: 60, width: 1280, height: 840 }]);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("flushes normal bounds when minimized before the debounce completes", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      fakeWindow.getBounds.mockReturnValue({ x: 180, y: 120, width: 1440, height: 960 });
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const mainWindowBoundsUpdates: DesktopAppSettings.DesktopWindowBounds[] = [];
      const layer = layerTest({
        window: fakeWindow.window,
        createCount,
        mainWindow,
        mainWindowBoundsUpdates,
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        const resize = fakeWindow.windowListeners.get("resize");
        if (!resize) {
          return yield* Effect.die("window resize listener was not registered");
        }
        resize();
        yield* TestClock.adjust(250);
        // Windows reports a minimized window at -32000.
        fakeWindow.isMinimized.mockReturnValue(true);
        fakeWindow.getBounds.mockReturnValue({ x: -32_000, y: -32_000, width: 160, height: 28 });

        yield* desktopWindow.flushMainWindowBounds;
        resize();
        yield* TestClock.adjust(500);
        yield* Effect.promise(() => Promise.resolve());

        assert.deepEqual(mainWindowBoundsUpdates, [{ x: 180, y: 120, width: 1440, height: 960 }]);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect(
    "brings the window back after the renderer dies more often than the reload budget",
    () =>
      Effect.gen(function* () {
        const fakeWindow = makeFakeBrowserWindow();
        const createCount = yield* Ref.make(0);
        const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
        const layer = layerTest({ window: fakeWindow.window, createCount, mainWindow });

        yield* Effect.gen(function* () {
          const desktopWindow = yield* DesktopWindow.DesktopWindow;
          yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

          const renderProcessGone = fakeWindow.webContentsListeners.get("render-process-gone");
          if (!renderProcessGone) {
            return yield* Effect.die("render-process-gone listener was not registered");
          }
          for (let crash = 1; crash <= 4; crash++) {
            const loadsBefore = fakeWindow.loadURL.mock.calls.length;
            renderProcessGone({}, { reason: "oom", exitCode: -536870904 });
            yield* TestClock.adjust(crash < 4 ? 1_000 : 60_000);
            yield* Effect.promise(() => Promise.resolve());
            assert.isAbove(
              fakeWindow.loadURL.mock.calls.length,
              loadsBefore,
              `window shows nothing after renderer crash ${crash}`,
            );
          }
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect("updates title bar overlays only on windows created with one", () =>
    Effect.gen(function* () {
      const framed = makeFakeBrowserWindow();
      vi.mocked(framed.window.setTitleBarOverlay).mockImplementation(() => {
        throw new TypeError("Titlebar overlay is not enabled");
      });
      const overlay = makeFakeBrowserWindow();
      const layer = layerTest({
        window: overlay.window,
        createCount: yield* Ref.make(0),
        mainWindow: yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none()),
        platform: "win32",
        appearanceWindows: [
          { window: framed.window, titleBarOverlay: false },
          { window: overlay.window, titleBarOverlay: true },
        ],
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.syncAppearance;
      }).pipe(Effect.provide(layer));

      assert.deepEqual(vi.mocked(framed.window.setBackgroundColor).mock.calls, [["#ffffff"]]);
      assert.lengthOf(vi.mocked(framed.window.setTitleBarOverlay).mock.calls, 0);
      assert.deepEqual(vi.mocked(overlay.window.setBackgroundColor).mock.calls, [["#ffffff"]]);
      assert.lengthOf(vi.mocked(overlay.window.setTitleBarOverlay).mock.calls, 1);
    }),
  );

  it.effect.each([
    { window: "normal", write: "flush" },
    { window: "normal", write: "debounce" },
    { window: "maximized", write: "flush" },
    { window: "maximized", write: "debounce" },
  ] as const)("persists a $window window change minimized before its $write", (input) =>
    Effect.gen(function* () {
      const displayOne = { x: 0, y: 0, width: 1920, height: 1080 };
      const displayTwo = { x: 1920, y: 0, width: 1920, height: 1080 };
      const getAllDisplays = vi.mocked(Electron.screen.getAllDisplays);
      getAllDisplays.mockReturnValue([
        { bounds: displayOne, workArea: displayOne },
        { bounds: displayTwo, workArea: displayTwo },
      ] as unknown as Electron.Display[]);
      const maximized = input.window === "maximized";
      const fakeWindow = makeFakeBrowserWindow();
      fakeWindow.isMaximized.mockReturnValue(maximized);
      fakeWindow.getBounds.mockReturnValue(
        maximized ? displayTwo : { x: 220, y: 140, width: 1380, height: 920 },
      );
      fakeWindow.getNormalBounds.mockReturnValue({ x: 220, y: 140, width: 1380, height: 920 });
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const mainWindowBoundsUpdates: DesktopAppSettings.DesktopWindowBounds[] = [];
      const mainWindowMaximizedUpdates: boolean[] = [];
      const layer = layerTest({
        window: fakeWindow.window,
        createCount,
        mainWindow,
        mainWindowBoundsUpdates,
        mainWindowMaximizedUpdates,
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        const move = fakeWindow.windowListeners.get("move");
        if (!move) {
          return yield* Effect.die("window move listener was not registered");
        }
        move();
        yield* TestClock.adjust(250);
        // Minimized windows report stale state: macOS unmaximized at the pre-move frame.
        fakeWindow.isMinimized.mockReturnValue(true);
        fakeWindow.isMaximized.mockReturnValue(false);
        fakeWindow.getBounds.mockReturnValue({ x: 100, y: 100, width: 1100, height: 780 });
        fakeWindow.getNormalBounds.mockReturnValue({ x: 100, y: 100, width: 1100, height: 780 });
        if (input.write === "debounce") {
          yield* TestClock.adjust(250);
          yield* Effect.promise(() => Promise.resolve());
        }
        yield* desktopWindow.flushMainWindowBounds;

        assert.deepEqual(mainWindowBoundsUpdates, [
          maximized
            ? { x: 2140, y: 140, width: 1380, height: 920 }
            : { x: 220, y: 140, width: 1380, height: 920 },
        ]);
        assert.deepEqual(mainWindowMaximizedUpdates, [maximized]);
      }).pipe(
        Effect.provide(layer),
        Effect.ensuring(Effect.sync(() => getAllDisplays.mockReset())),
      );
    }),
  );

  // SCIENT-FORK:START scient-window-fix-guards - upstream's snap dropped this fix guard

  // regression: 2c199aacac fix(desktop): preserve main window bounds (#3851)
  it.effect("logs display lookup failures before falling back to the default size", () =>
    Effect.gen(function* () {
      const displayLookupFailure = new Error("screen API unavailable");
      vi.mocked(Electron.screen.getAllDisplays).mockImplementationOnce(() => {
        throw displayLookupFailure;
      });
      const logRecords: Array<{
        readonly message: unknown;
        readonly annotations: Readonly<Record<string, unknown>>;
      }> = [];
      const logger = Logger.make(({ fiber, message }) => {
        logRecords.push({
          message,
          annotations: { ...fiber.getRef(References.CurrentLogAnnotations) },
        });
      });
      const fakeWindow = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const createdWindowOptions: Electron.BrowserWindowConstructorOptions[] = [];
      const layer = layerTest({
        window: fakeWindow.window,
        createCount,
        mainWindow,
        createdWindowOptions,
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));
      }).pipe(
        Effect.provide(Layer.mergeAll(layer, Logger.layer([logger], { mergeWithExisting: false }))),
      );

      const warning = logRecords.find(
        (record) =>
          Array.isArray(record.message) &&
          record.message[0] === "failed to read connected displays; using defaults",
      );
      assert.isDefined(warning);
      assert.strictEqual(warning.annotations.cause, displayLookupFailure);
      assert.equal(createdWindowOptions[0]?.width, 1280);
      assert.equal(createdWindowOptions[0]?.height, 840);
      assert.isUndefined(createdWindowOptions[0]?.x);
      assert.isUndefined(createdWindowOptions[0]?.y);
    }),
  );
  // SCIENT-FORK:END scient-window-fix-guards

  // SCIENT-FORK:START scient-window-fix-guards - upstream's snap dropped this fix guard

  // regression: 0418301de7 Fix macOS fullscreen titlebar spacing (#4019)
  it.effect("publishes native macOS fullscreen changes to the renderer", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const layer = layerTest({
        window: fakeWindow.window,
        createCount,
        mainWindow,
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        const enterFullscreen = fakeWindow.windowListeners.get("enter-full-screen");
        const leaveFullscreen = fakeWindow.windowListeners.get("leave-full-screen");
        if (!enterFullscreen || !leaveFullscreen) {
          return yield* Effect.die("fullscreen listeners were not registered");
        }

        enterFullscreen();
        leaveFullscreen();
        assert.deepEqual(fakeWindow.send.mock.calls, [
          [WINDOW_FULLSCREEN_STATE_CHANNEL, true],
          [WINDOW_FULLSCREEN_STATE_CHANNEL, false],
        ]);
      }).pipe(Effect.provide(layer));
    }),
  );
  // SCIENT-FORK:END scient-window-fix-guards

  // SCIENT-FORK:START scient-window-fix-guards - upstream's snap dropped this fix guard

  // regression: 15ca727b17 fix(desktop): reload the main renderer after it is killed (#20300)
  it.effect("recovers killed renderers with a backoff and without reviving closed windows", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const layer = layerTest({ window: fakeWindow.window, createCount, mainWindow });
      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.createMain;
        const onGone = fakeWindow.webContentsListeners.get("render-process-gone");
        const onLoaded = fakeWindow.webContentsListeners.get("did-finish-load");
        if (!onGone || !onLoaded) return yield* Effect.die("renderer lifecycle listeners missing");

        onGone({}, { reason: "clean-exit", exitCode: 0 });
        yield* TestClock.adjust(500);
        assert.equal(fakeWindow.loadURL.mock.calls.length, 1);

        for (let attempt = 0; attempt < 4; attempt += 1) {
          onGone({}, { reason: "killed", exitCode: 9 });
          yield* TestClock.adjust(500);
          onLoaded();
        }
        // Past the reload budget the fourth reload waits for the oldest attempt to age out.
        assert.equal(fakeWindow.loadURL.mock.calls.length, 4);

        yield* TestClock.adjust(60_000);
        assert.equal(fakeWindow.loadURL.mock.calls.length, 5);
        onGone({}, { reason: "killed", exitCode: 9 });
        yield* TestClock.adjust(500);
        assert.equal(fakeWindow.loadURL.mock.calls.length, 6);
        assert.equal(yield* Ref.get(createCount), 1);

        onGone({}, { reason: "killed", exitCode: 9 });
        fakeWindow.isDestroyed.mockReturnValue(true);
        yield* TestClock.adjust(500);
        assert.equal(fakeWindow.loadURL.mock.calls.length, 6);
      }).pipe(Effect.provide(layer));
    }),
  );
  // SCIENT-FORK:END scient-window-fix-guards

  it.effect("maps macOS horizontal swipes to available history navigation", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const layer = layerTest({ window: fakeWindow.window, createCount, mainWindow });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));
        const swipe = fakeWindow.windowListeners.get("swipe");
        assert.isDefined(swipe);
        if (!swipe) return;
        const history = fakeWindow.navigationHistory;

        swipe({}, "left");
        assert.equal(history.goBack.mock.calls.length, 1);
        assert.equal(history.goForward.mock.calls.length, 0);
        swipe({}, "right");
        assert.equal(history.goForward.mock.calls.length, 1);

        swipe({}, "up");
        swipe({}, "down");
        history.canGoBack.mockReturnValue(false);
        history.canGoForward.mockReturnValue(false);
        swipe({}, "left");
        swipe({}, "right");
        assert.equal(history.goBack.mock.calls.length, 1);
        assert.equal(history.goForward.mock.calls.length, 1);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("persists the current main window bounds before the window closes", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      fakeWindow.getBounds.mockReturnValue({ x: 240, y: 160, width: 1410, height: 930 });
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const mainWindowBoundsUpdates: DesktopAppSettings.DesktopWindowBounds[] = [];
      const writeStarted = yield* Deferred.make<void>();
      const allowWrite = yield* Deferred.make<void>();
      const flushCompleted = yield* Deferred.make<void>();
      const layer = layerTest({
        window: fakeWindow.window,
        createCount,
        mainWindow,
        mainWindowBoundsUpdates,
        beforeMainWindowBoundsUpdate: () =>
          Deferred.succeed(writeStarted, undefined).pipe(
            Effect.andThen(Deferred.await(allowWrite)),
            Effect.asVoid,
          ),
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        const close = fakeWindow.windowListeners.get("close");
        if (!close) {
          return yield* Effect.die("window close listener was not registered");
        }
        close();
        yield* Deferred.await(writeStarted);
        fakeWindow.isDestroyed.mockReturnValue(true);

        const flushFiber = yield* desktopWindow.flushMainWindowBounds.pipe(
          Effect.andThen(Deferred.succeed(flushCompleted, undefined)),
          Effect.forkChild({ startImmediately: true }),
        );
        yield* Effect.yieldNow;
        assert.isFalse(yield* Deferred.isDone(flushCompleted));

        yield* Deferred.succeed(allowWrite, undefined);
        yield* Fiber.join(flushFiber);
        assert.isTrue(yield* Deferred.isDone(flushCompleted));

        assert.deepEqual(mainWindowBoundsUpdates, [
          {
            x: 240,
            y: 160,
            width: 1410,
            height: 930,
          },
        ]);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect.each([
    {
      primaryPasteEnabled: false,
      expected: [PASSKEY_BRIDGE_ARGUMENT, PRIMARY_PASTE_DISABLED_ARGUMENT],
    },
    { primaryPasteEnabled: true, expected: [PASSKEY_BRIDGE_ARGUMENT] },
  ])(
    "isolates preview guests and passes them the primary-paste setting (enabled: $primaryPasteEnabled)",
    ({ primaryPasteEnabled, expected }) =>
      Effect.gen(function* () {
        const fakeWindow = makeFakeBrowserWindow();
        const layer = layerTest({
          window: fakeWindow.window,
          createCount: yield* Ref.make(0),
          mainWindow: yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none()),
          primaryPasteEnabled,
          previewPasskeyBridgeEnabled: true,
        });

        yield* Effect.gen(function* () {
          const desktopWindow = yield* DesktopWindow.DesktopWindow;
          yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

          const willAttachWebview = fakeWindow.webContentsListeners.get("will-attach-webview");
          if (!willAttachWebview) {
            return yield* Effect.die("will-attach-webview listener was not registered");
          }
          const webPreferences: Electron.WebPreferences = { preload: "/repo/elsewhere/other.cjs" };
          willAttachWebview({ preventDefault: () => {} }, webPreferences, {
            // SCIENT-FORK: Scient's preview partitions.
            partition: "persist:scient-next-preview-test",
          });

          assert.deepEqual(webPreferences.additionalArguments, expected);
          assert.isTrue(webPreferences.contextIsolation);
          assert.equal(webPreferences.zoomMode, "isolated");
          assert.equal(
            webPreferences.preload,
            "/repo/apps/desktop/dist-electron/preview-pick-preload.cjs",
          );
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect("opens safe off-origin renderer navigations in the system browser", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const openedExternalUrls: unknown[] = [];
      const layer = layerTest({
        window: fakeWindow.window,
        createCount,
        mainWindow,
        openedExternalUrls,
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        const willNavigate = fakeWindow.webContentsListeners.get("will-navigate");
        if (!willNavigate) {
          return yield* Effect.die("will-navigate listener was not registered");
        }
        for (const [url, expectedPrevented] of [
          // SCIENT-FORK:START scient-window — the window's origin uses Scient's development scheme.
          ["scient-next-dev://app/threads?id=1#latest", false],
          ["scient-next-dev://other/", true],
          ["scient://app/", true],
          ["t3code-dev://app/threads?id=1#latest", true],
          // SCIENT-FORK:END scient-window
        ] as const) {
          const preventDefault = vi.fn();
          willNavigate({ preventDefault }, url);
          assert.equal(preventDefault.mock.calls.length, expectedPrevented ? 1 : 0, url);
        }
        assert.deepEqual(openedExternalUrls, []);

        let prevented = false;
        // SCIENT-FORK:START scient-window
        willNavigate(
          {
            preventDefault: () => {
              prevented = true;
            },
          },
          "scient-next-dev://app/settings/connections",
        );
        yield* Effect.promise(() => Promise.resolve());
        assert.isFalse(prevented);
        assert.deepEqual(openedExternalUrls, []);
        // SCIENT-FORK:END scient-window
        willNavigate(
          {
            preventDefault: () => {
              prevented = true;
            },
          },
          "https://accounts.microsoft.com/oauth",
        );
        yield* Effect.promise(() => Promise.resolve());

        assert.isTrue(prevented);
        assert.deepEqual(openedExternalUrls, ["https://accounts.microsoft.com/oauth"]);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("opens only web links from popups and declines external-protocol navigations", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const openedExternalUrls: unknown[] = [];
      const layer = layerTest({
        window: fakeWindow.window,
        createCount: yield* Ref.make(0),
        mainWindow: yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none()),
        openedExternalUrls,
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        const openHandler = vi.mocked(fakeWindow.window.webContents.setWindowOpenHandler).mock
          .lastCall?.[0];
        if (!openHandler) {
          return yield* Effect.die("window open handler was not registered");
        }
        for (const url of [
          "vscode://file/home/user/project/readme.md",
          "vscode://vscode-remote/ssh-remote+remote.example/home/user/project",
          "zed://ssh/remote.example/home/user/project",
          "jetbrains://gateway/ssh/environment?h=remote.example",
          "grokbot://app/v1/prompt?text=hi",
          "https://example.com/docs",
        ]) {
          assert.deepEqual(
            openHandler({ url } as Electron.HandlerDetails),
            { action: "deny" },
            url,
          );
        }
        yield* Effect.promise(() => Promise.resolve());

        assert.deepEqual(openedExternalUrls, ["https://example.com/docs"]);

        const answerPermission = vi.mocked(
          fakeWindow.window.webContents.session.setPermissionRequestHandler,
        ).mock.lastCall?.[0];
        if (!answerPermission) {
          return yield* Effect.die("permission request handler was not registered");
        }
        const answers = (["openExternal", "media"] as const).map((permission) => {
          const callback = vi.fn();
          answerPermission(fakeWindow.window.webContents, permission, callback, {
            isMainFrame: false,
            requestingUrl: "http://127.0.0.1:3773/api/assets/token/page.html",
          });
          return callback.mock.lastCall?.[0];
        });
        assert.deepEqual(answers, [false, true]);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("opens the edit context menu as a keyboard menu when the keyboard opened it", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const popup = yield* Deferred.make<ElectronMenu.ElectronMenuTemplateInput>();
      const layer = layerTest({
        window: fakeWindow.window,
        createCount,
        mainWindow,
        onPopupTemplate: (input) => Deferred.succeed(popup, input),
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        const contextMenu = fakeWindow.webContentsListeners.get("context-menu");
        if (!contextMenu) {
          return yield* Effect.die("context-menu listener was not registered");
        }
        contextMenu(
          { preventDefault: vi.fn() },
          {
            linkURL: "",
            misspelledWord: "",
            dictionarySuggestions: [],
            mediaType: "none",
            menuSourceType: "keyboard",
            editFlags: { canCut: true, canCopy: true, canPaste: true, canSelectAll: true },
          },
        );

        const input = yield* Deferred.await(popup);
        // Electron's popup() selects the first item only when sourceType says the keyboard opened it.
        assert.deepEqual(Reflect.get(input, "source"), Option.some("keyboard"));
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("offers to copy the bare address when right-clicking a mailto link", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const popup = yield* Deferred.make<ElectronMenu.ElectronMenuTemplateInput>();
      const copied = yield* Deferred.make<string>();
      const layer = layerTest({
        window: fakeWindow.window,
        createCount,
        mainWindow,
        onPopupTemplate: (input) => Deferred.succeed(popup, input),
        onCopyText: (text) => Deferred.succeed(copied, text),
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        const contextMenu = fakeWindow.webContentsListeners.get("context-menu");
        if (!contextMenu) {
          return yield* Effect.die("context-menu listener was not registered");
        }
        contextMenu(
          { preventDefault: vi.fn() },
          {
            linkURL: "mailto:restaurant%40example.com?subject=Hi",
            misspelledWord: "",
            dictionarySuggestions: [],
            mediaType: "none",
            editFlags: { canCut: false, canCopy: false, canPaste: false, canSelectAll: true },
          },
        );

        const { template } = yield* Deferred.await(popup);
        const copyEmail = template.find((item) => item.label === "Copy Email Address");
        assert.isDefined(
          copyEmail,
          `no "Copy Email Address" item in ${JSON.stringify(template.map((item) => item.label ?? item.role ?? item.type))}`,
        );
        copyEmail?.click?.(
          {} as Electron.MenuItem,
          fakeWindow.window,
          {} as Electron.KeyboardEvent,
        );
        assert.equal(yield* Deferred.await(copied), "restaurant@example.com");
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect(
    "retries opening the real main on activate when a failed post-readiness open left only the splash",
    () =>
      Effect.gen(function* () {
        const splash = makeFakeBrowserWindow();
        const main = makeFakeBrowserWindow();
        const scenario = yield* makeSplashScenario([splash.window, null, main.window]);

        yield* Effect.gen(function* () {
          const desktopWindow = yield* DesktopWindow.DesktopWindow;
          const state = yield* DesktopState.DesktopState;
          const splashHtml = () =>
            decodeURIComponent(String(splash.loadURL.mock.calls.at(-1)?.[0]).split(",")[1] ?? "");

          yield* desktopWindow.showConnectingSplash;
          assert.equal(yield* Ref.get(scenario.createCalls), 1);
          yield* TestClock.adjust("1 second");
          assert.include(splashHtml(), "Connecting to WSL…");
          const initialLoads = splash.loadURL.mock.calls.length;
          yield* TestClock.adjust("1 second");
          assert.equal(splash.loadURL.mock.calls.length, initialLoads);

          yield* Ref.set(state.databaseMigrationProgress, { current: 2, total: 7 });
          yield* TestClock.adjust("1 second");
          assert.include(splashHtml(), "Upgrading database (2 of 7)");

          const readyExit = yield* Effect.exit(
            desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773")),
          );
          assert.equal(readyExit._tag, "Failure");
          assert.equal(yield* Ref.get(scenario.createCalls), 2);
          assert.isTrue(Option.isNone(yield* Ref.get(scenario.mainWindow)));

          yield* Ref.set(state.databaseMigrationProgress, { current: 3, total: 7 });
          yield* TestClock.adjust("1 second");
          assert.include(splashHtml(), "Upgrading database (3 of 7)");
          yield* Ref.set(state.databaseMigrationProgress, null);
          yield* TestClock.adjust("1 second");
          assert.include(splashHtml(), "Connecting to WSL…");
          assert.notInclude(splashHtml(), "Upgrading database");

          yield* desktopWindow.activate;
          assert.equal(yield* Ref.get(scenario.createCalls), 3);
          const registeredMain = yield* Ref.get(scenario.mainWindow);
          assert.isTrue(Option.isSome(registeredMain));
          assert.equal(Option.getOrThrow(registeredMain), main.window);
          splash.windowListeners.get("closed")?.();
          const loadsAtClose = splash.loadURL.mock.calls.length;
          yield* Ref.set(state.databaseMigrationProgress, { current: 4, total: 7 });
          yield* TestClock.adjust("2 seconds");
          assert.equal(splash.loadURL.mock.calls.length, loadsAtClose);
        }).pipe(Effect.provide(scenario.layer));
      }),
  );

  it.effect("delivers capture completion and late errors without taking focus back", () =>
    Effect.gen(function* () {
      const operations: Array<string> = [];
      let foreground = "Discord";
      const fakeWindow = makeFakeBrowserWindow();
      fakeWindow.send.mockImplementation(() => {
        operations.push("send");
      });
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const layer = layerTest({
        window: fakeWindow.window,
        createCount,
        mainWindow,
        onReveal: () => {
          foreground = "T3 Code";
          operations.push("reveal");
        },
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));
        fakeWindow.windowListeners.get("ready-to-show")?.();
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));
        operations.length = 0;
        foreground = "Discord";
        yield* desktopWindow.dispatchSnapShotEvent({ type: "started", id: captureOne });
        assert.equal(foreground, "T3 Code");
        foreground = "Explorer";
        yield* desktopWindow.dispatchSnapShotEvent({ type: "ready", id: captureOne });
        yield* desktopWindow.dispatchSnapShotEvent({ type: "failed", id: captureTwo });

        assert.equal(foreground, "Explorer");
        assert.deepEqual(operations, ["send", "reveal", "send", "send"]);
        assert.deepEqual(fakeWindow.send.mock.calls, [
          [SNAP_SHOT_EVENT_CHANNEL, { type: "started", id: captureOne }],
          [SNAP_SHOT_EVENT_CHANNEL, { type: "ready", id: captureOne }],
          [SNAP_SHOT_EVENT_CHANNEL, { type: "failed", id: captureTwo }],
        ]);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("does not reopen a closed main window for a completed capture", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const onReveal = vi.fn();
      const layer = layerTest({ window: fakeWindow.window, createCount, mainWindow, onReveal });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));
        fakeWindow.isDestroyed.mockReturnValue(true);
        yield* Ref.set(mainWindow, Option.none());
        yield* desktopWindow.dispatchSnapShotEvent({ type: "ready", id: captureOne });

        assert.equal(yield* Ref.get(createCount), 1);
        assert.equal(fakeWindow.send.mock.calls.length, 0);
        assert.equal(onReveal.mock.calls.length, 0);
      }).pipe(Effect.provide(layer));
    }),
  );

  // SCIENT-FORK:START restored-behavior-guards

  // regression: ffae5410e8 Route preview automation through live owner streams (#3548)
  it.effect("recovers when the development renderer is temporarily unreachable", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const layer = layerTest({
        window: fakeWindow.window,
        createCount,
        mainWindow,
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));

        const didFailLoad = fakeWindow.webContentsListeners.get("did-fail-load");
        const didFinishLoad = fakeWindow.webContentsListeners.get("did-finish-load");
        if (!didFailLoad || !didFinishLoad) {
          return yield* Effect.die("renderer load listeners were not registered");
        }

        didFailLoad({}, -9, "ERR_UNEXPECTED", "scient-next-dev://app/", true);
        assert.equal(fakeWindow.loadURL.mock.calls.length, 1);

        yield* TestClock.adjust(100);
        assert.deepEqual(fakeWindow.loadURL.mock.calls, [
          ["scient-next-dev://app/"],
          ["scient-next-dev://app/"],
        ]);
        assert.equal(fakeWindow.reload.mock.calls.length, 0);

        didFailLoad({}, -9, "ERR_UNEXPECTED", "scient-next-dev://app/", true);
        didFinishLoad();
        yield* TestClock.adjust(250);
        assert.equal(fakeWindow.loadURL.mock.calls.length, 2);
        assert.equal(fakeWindow.reload.mock.calls.length, 0);

        didFailLoad({}, -3, "ERR_ABORTED", "scient-next-dev://app/", true);
        didFailLoad({}, -102, "ERR_CONNECTION_REFUSED", "https://example.com/", true);
        yield* TestClock.adjust(250);
        assert.equal(fakeWindow.loadURL.mock.calls.length, 2);
        didFailLoad({}, -102, "ERR_CONNECTION_REFUSED", "scient-next-dev://app/", true);
        yield* TestClock.adjust(250);
        assert.equal(fakeWindow.loadURL.mock.calls.length, 3);
      }).pipe(Effect.provide(layer));
    }),
  );
  // SCIENT-FORK:END restored-behavior-guards

  // SCIENT-FORK:START restored-behavior-guards

  // regression: aa219be713 port desktop app to Effect (#2546)
  it.effect("does not open a development window until the backend is ready", () =>
    Effect.gen(function* () {
      const fakeWindow = makeFakeBrowserWindow();
      const createCount = yield* Ref.make(0);
      const mainWindow = yield* Ref.make<Option.Option<Electron.BrowserWindow>>(Option.none());
      const createdWindowOptions: Electron.BrowserWindowConstructorOptions[] = [];
      const layer = layerTest({
        window: fakeWindow.window,
        createCount,
        mainWindow,
        createdWindowOptions,
      });

      yield* Effect.gen(function* () {
        const desktopWindow = yield* DesktopWindow.DesktopWindow;
        yield* desktopWindow.activate;
        assert.equal(yield* Ref.get(createCount), 0);

        yield* desktopWindow.handleBackendReady(new URL("http://127.0.0.1:3773"));
        assert.equal(yield* Ref.get(createCount), 1);
        assert.equal(createdWindowOptions[0]?.width, 1904);
        assert.equal(createdWindowOptions[0]?.height, 1024);
        assert.isUndefined(createdWindowOptions[0]?.x);
        assert.isUndefined(createdWindowOptions[0]?.y);
        assert.isTrue(createdWindowOptions[0]?.disableAutoHideCursor);
        assert.isFalse(createdWindowOptions[0]?.webPreferences?.backgroundThrottling);
        assert.deepEqual(fakeWindow.setAutoHideCursor.mock.calls, [[false]]);
        assert.deepEqual(fakeWindow.loadURL.mock.calls[0], ["scient-next-dev://app/"]);
        assert.equal(fakeWindow.openDevTools.mock.calls.length, 1);
      }).pipe(Effect.provide(layer));
    }),
  );
  // SCIENT-FORK:END restored-behavior-guards
});
