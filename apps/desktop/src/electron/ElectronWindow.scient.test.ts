import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";

import * as Effect from "effect/Effect";

import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Electron from "electron";
import { createOperationBrowser } from "../scient/accounts/operationBrowser.ts";
import { beforeEach, vi } from "vite-plus/test";

const {
  activateWindowsForegroundMock,
  appFocusMock,
  browserWindowMock,
  foregroundWindowMock,
  getAllWindowsMock,
  getFocusedWindowMock,
  loadWindowsForegroundApiMock,
  shellHostedForegroundMock,
  startWindowsForegroundFocusThreadMock,
  windowsForegroundFocusMock,
  windowsForegroundPrepareMock,
  windowsForegroundCloseMock,
} = vi.hoisted(() => ({
  activateWindowsForegroundMock: vi.fn(),
  appFocusMock: vi.fn(),
  browserWindowMock: vi.fn(function BrowserWindowMock() {}),
  foregroundWindowMock: vi.fn<() => bigint>(),
  getAllWindowsMock: vi.fn(),
  getFocusedWindowMock: vi.fn(),
  loadWindowsForegroundApiMock: vi.fn<() => Promise<{ getForegroundWindow: () => bigint }>>(),
  shellHostedForegroundMock: vi.fn(),
  startWindowsForegroundFocusThreadMock: vi.fn(),
  windowsForegroundFocusMock: vi.fn(),
  windowsForegroundPrepareMock: vi.fn(),
  windowsForegroundCloseMock: vi.fn(),
}));

vi.mock("./WindowsForeground.ts", () => ({
  activateWindowsForeground: activateWindowsForegroundMock,
  isWindowsShellHostedForeground: shellHostedForegroundMock,
  loadWindowsForegroundApi: loadWindowsForegroundApiMock,
}));

vi.mock("./WindowsForegroundFocusThread.ts", () => ({
  startWindowsForegroundFocusThread: startWindowsForegroundFocusThreadMock,
}));

vi.mock("electron", () => ({
  app: {
    focus: appFocusMock,
  },
  BrowserWindow: Object.assign(browserWindowMock, {
    getAllWindows: getAllWindowsMock,
    getFocusedWindow: getFocusedWindowMock,
  }),
}));

import { UPDATE_NOTICE } from "../ipc/channels.ts";
import * as ElectronWindow from "./ElectronWindow.ts";

const layerTestFor = (platform: NodeJS.Platform) =>
  ElectronWindow.layer.pipe(Layer.provide(Layer.succeed(HostProcess.Platform, platform)));

const layerTest = layerTestFor("linux");

describe("ElectronWindow", () => {
  beforeEach(() => {
    activateWindowsForegroundMock.mockReset().mockResolvedValue(undefined);
    appFocusMock.mockReset();
    browserWindowMock.mockReset();
    foregroundWindowMock.mockReset().mockReturnValue(0n);
    getAllWindowsMock.mockReset();
    getFocusedWindowMock.mockReset();
    loadWindowsForegroundApiMock
      .mockReset()
      .mockImplementation(() => Promise.resolve({ getForegroundWindow: foregroundWindowMock }));
    shellHostedForegroundMock.mockReset().mockResolvedValue(false);
    startWindowsForegroundFocusThreadMock.mockReset().mockReturnValue({
      prepare: windowsForegroundPrepareMock,
      focus: windowsForegroundFocusMock,
      close: windowsForegroundCloseMock,
    });
    windowsForegroundFocusMock.mockReset().mockResolvedValue(false);
    windowsForegroundPrepareMock.mockReset().mockResolvedValue(false);
    windowsForegroundCloseMock.mockReset();
  });

  it.effect("never treats the hidden verification browser as the last app window", () =>
    Effect.gen(function* () {
      const windows = yield* ElectronWindow.ElectronWindow;
      browserWindowMock.mockImplementationOnce(function () {
        return {
          isDestroyed: () => false,
          once: vi.fn(),
          webContents: {
            session: {
              setPermissionRequestHandler: vi.fn(),
              setPermissionCheckHandler: vi.fn(),
              on: vi.fn(),
            },
            setWindowOpenHandler: vi.fn(),
            once: vi.fn(),
            loadURL: async () => undefined,
          },
        };
      });
      const { host } = createOperationBrowser(Electron);
      getAllWindowsMock.mockReturnValue([host]);
      assert.isTrue(Option.isNone(yield* windows.currentMainOrFirst));
      const app = { isDestroyed: () => false };
      getAllWindowsMock.mockReturnValue([host, app]);
      assert.isTrue(Option.getOrNull(yield* windows.currentMainOrFirst) === app);
    }).pipe(Effect.provide(layerTest)),
  );

  // regression: c7b375e9b0 [codex] Structure Electron window failures (#3276)
  it.effect("preserves schema-safe creation context and the Electron cause", () =>
    Effect.gen(function* () {
      const cause = new Error("native BrowserWindow construction failed");
      browserWindowMock.mockImplementationOnce(function BrowserWindowFailure() {
        throw cause;
      });
      const options = {
        title: "Scient",
        width: 1100,
        height: 780,
        minWidth: 840,
        minHeight: 620,
        show: false,
        modal: false,
        frame: true,
        transparent: false,
        backgroundColor: "#101010",
        icon: {} as Electron.NativeImage,
        webPreferences: {
          preload: "/tmp/preload.js",
          partition: "persist:scient-next-preview-test",
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webviewTag: true,
          spellcheck: true,
        },
      } satisfies Electron.BrowserWindowConstructorOptions;
      const electronWindow = yield* ElectronWindow.ElectronWindow;

      const error = yield* electronWindow.create(options).pipe(Effect.flip);

      assert.instanceOf(error, ElectronWindow.ElectronWindowCreateError);
      assert.deepEqual(error.options, {
        title: "Scient",
        width: 1100,
        height: 780,
        minWidth: 840,
        minHeight: 620,
        show: false,
        modal: false,
        frame: true,
        transparent: false,
        backgroundColor: "#101010",
        webPreferences: {
          preload: "/tmp/preload.js",
          partition: "persist:scient-next-preview-test",
          backgroundThrottling: null,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webviewTag: true,
        },
      });
      assert.isFalse("icon" in error.options);
      assert.isFalse("spellcheck" in error.options.webPreferences);
      assert.strictEqual(error.cause, cause);
      assert.equal(error.message, 'Failed to create Electron BrowserWindow "Scient" (1100x780).');
      assert.notInclude(error.message, cause.message);
      assert.deepEqual(browserWindowMock.mock.calls, [[options]]);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "delivers update state to later windows even when an earlier window closes during send",
    () =>
      Effect.gen(function* () {
        const send = vi.fn();
        const closed = vi.fn();
        getAllWindowsMock.mockReturnValue([
          {
            id: 1,
            isDestroyed: () => false,
            webContents: {
              isDestroyed: () => false,
              send: () => {
                throw new Error("closed during send");
              },
            },
          },
          { id: 2, isDestroyed: () => true, webContents: { send: closed } },
          {
            id: 3,
            isDestroyed: () => false,
            webContents: { isDestroyed: () => true, send: closed },
          },
          { id: 4, isDestroyed: () => false, webContents: { isDestroyed: () => false, send } },
        ]);
        const windows = yield* ElectronWindow.ElectronWindow;
        const state = { status: "downloaded" };
        yield* windows.sendAll("desktop:update-state", state);
        assert.deepEqual(send.mock.calls, [["desktop:update-state", state]]);
        assert.deepEqual(closed.mock.calls, []);
      }).pipe(Effect.provide(layerTestFor("win32"))),
  );

  it.effect(
    "reports failed notice delivery after notifying other windows, but ordinary IPC fails fast",
    () =>
      Effect.gen(function* () {
        const send = vi.fn();
        const closing = () => {
          throw new Error("closed during send");
        };
        getAllWindowsMock.mockReturnValue([
          {
            id: 1,
            isDestroyed: () => false,
            webContents: { isDestroyed: () => false, send: closing },
          },
          { id: 2, isDestroyed: () => false, webContents: { isDestroyed: () => false, send } },
        ]);
        const windows = yield* ElectronWindow.ElectronWindow;
        for (const channel of [UPDATE_NOTICE, "other-channel"]) {
          const exit = yield* Effect.exit(windows.sendAll(channel, false));
          assert.equal(exit._tag, "Failure");
        }
        assert.deepEqual(send.mock.calls, [[UPDATE_NOTICE, false]]);
      }).pipe(Effect.provide(layerTestFor("win32"))),
  );

  it.effect("treats the most recently focused live app window as main", () =>
    Effect.gen(function* () {
      const destroyed = new Set<number>();
      const appWindow = (id: number) =>
        ({ id, isDestroyed: () => destroyed.has(id) }) as unknown as Electron.BrowserWindow;
      const [first, second, third] = [appWindow(1), appWindow(2), appWindow(3)];
      const electronWindow = yield* ElectronWindow.ElectronWindow;

      yield* electronWindow.setMain(first);
      yield* electronWindow.setMain(second);
      yield* electronWindow.setMain(third);
      yield* electronWindow.setMain(first);
      assert.deepEqual(yield* electronWindow.appWindows, [first, third, second]);
      assert.deepEqual(yield* electronWindow.main, Option.some(first));

      destroyed.add(1);
      assert.deepEqual(yield* electronWindow.main, Option.some(third));
      yield* electronWindow.clearMain(Option.some(third));
      assert.deepEqual(yield* electronWindow.appWindows, [second]);
      yield* electronWindow.clearMain(Option.none());
      assert.deepEqual(yield* electronWindow.appWindows, []);
    }).pipe(Effect.provide(layerTest)),
  );
});
