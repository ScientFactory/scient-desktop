// oxlint-disable effecttsgo/node-builtin-import -- Clerk storage tests use a real temporary state directory.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodePathLayer from "@effect/platform-node/NodePath";
// SCIENT-FORK:START scient-deferred-auth
import { codexAuthHandoffUrl } from "@t3tools/shared/codexAuthHandoff";
// SCIENT-FORK:END scient-deferred-auth
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import { afterAll, beforeEach, vi } from "vite-plus/test";

const clerkStateDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-desktop-clerk-"));
afterAll(() => {
  NodeFS.rmSync(clerkStateDir, { recursive: true, force: true });
});

const {
  createClerkBridgeMock,
  requestSingleInstanceLockMock,
  setDesktopNameMock,
  storageAdapter,
  storageMock,
} = vi.hoisted(() => ({
  createClerkBridgeMock: vi.fn(),
  requestSingleInstanceLockMock: vi.fn((_additionalData?: Record<string, unknown>) => true),
  setDesktopNameMock: vi.fn(),
  storageAdapter: {
    getItem: vi.fn(),
    setItem: vi.fn(),
    removeItem: vi.fn(),
  },
  storageMock: vi.fn(),
}));

vi.mock("@clerk/electron", () => ({
  createClerkBridge: createClerkBridgeMock,
}));

vi.mock("@clerk/electron/storage", () => ({
  storage: storageMock,
}));

vi.mock("electron", () => ({
  // SCIENT-FORK:START — no local sign-in listener in this fixture.
  ipcMain: undefined,
  // SCIENT-FORK:END
  app: {
    on: vi.fn(),
    once: vi.fn(),
    setDesktopName: setDesktopNameMock,
    getVersion: () => "0.0.37",
    isPackaged: false,
    getAppPath: () => "/tmp/.mount_T3/resources/app.asar",
    commandLine: {
      appendSwitch: vi.fn(),
      getSwitchValue: vi.fn(() => ""),
      hasSwitch: vi.fn(() => false),
    },
  },
  protocol: {
    registerSchemesAsPrivileged: vi.fn(),
  },
}));

import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
// SCIENT-FORK: background returns from a second launch.
import * as DesktopBackgroundFacts from "../scient/backgroundRunning/DesktopBackgroundFacts.ts";
import * as DesktopClerk from "./DesktopClerk.ts";
import * as DesktopConfig from "./DesktopConfig.ts";
import * as DesktopState from "./DesktopState.ts";
import * as DesktopWebLinks from "./DesktopWebLinks.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopPreReadyFileSystem from "./DesktopPreReadyFileSystem.ts";
import * as DesktopPreReadyPlatform from "./DesktopPreReadyPlatform.ts";

const ignoreWebLinks = DesktopWebLinks.DesktopWebLinks.of({
  receive: () => Effect.void,
  setRendererReady: () => Effect.void,
});

const ignoreDialog = {
  showMessageBox: () => Effect.succeed({ response: 1, checkboxChecked: false }),
} as unknown as ElectronDialog.ElectronDialog["Service"];

const layerDesktopClerk = (
  isDevelopment = true,
  events: string[] = [],
  platform: NodeJS.Platform = "darwin",
  fileSystemLayer: Layer.Layer<FileSystem.FileSystem> = FileSystem.layerNoop({
    exists: () => Effect.succeed(false),
  }),
  shell: ElectronShell.ElectronShell["Service"] = {
    openExternal: () => Effect.succeed(true),
    openSystemSettings: () => Effect.succeed(false),
    copyText: () => Effect.void,
    // SCIENT-FORK:START desktop-shell-copy-png
    copyPng: () => Effect.succeed(true),
    // SCIENT-FORK:END desktop-shell-copy-png
    showItemInFolder: () => Effect.void,
  },
  listeners = new Map<string, (...args: unknown[]) => void>(),
  stateDir = clerkStateDir,
  pathLayer = NodePathLayer.layerPosix,
  linux: DesktopPreReadyPlatform.DesktopPreReadyElectronOptions["Service"]["linux"] = null,
) => {
  const branding = DesktopEnvironment.resolveDesktopAppBranding({
    isDevelopment,
    appVersion: "0.1.15",
  });
  const environment = DesktopEnvironment.DesktopEnvironment.of({
    stateDir,
    isDevelopment,
    appVersion: "0.1.15",
    branding,
    displayName: branding.displayName,
    appDataDirectory: "/tmp/app-data",
    // SCIENT-FORK:START desktop-state-isolation
    userDataDirName: isDevelopment ? "scient-next-dev" : "scient-next",
    legacyUserDataDirName: "__scient_next_legacy_disabled__",
    path: { join: (...parts: ReadonlyArray<string>) => parts.join("/") },
    // SCIENT-FORK:END desktop-state-isolation
    platform,
  } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]);

  const electronApp = {
    setPath: (name: string, value: string) =>
      Effect.sync(() => {
        events.push(`setPath:${name}:${value}`);
      }),
    requestSingleInstanceLock: (additionalData?: Record<string, unknown>) =>
      Effect.sync(() => {
        events.push("requestSingleInstanceLock");
        return requestSingleInstanceLockMock(additionalData);
      }),
    quit: Effect.sync(() => {
      events.push("quit");
    }),
    on: (name: string, listener: (...args: unknown[]) => void) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          events.push(`on:${name}`);
          listeners.set(name, listener);
        }),
        () =>
          Effect.sync(() => {
            listeners.delete(name);
          }),
      ).pipe(Effect.asVoid),
  } as unknown as ElectronApp.ElectronApp["Service"];

  return DesktopClerk.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        pathLayer,
        Layer.succeed(DesktopEnvironment.DesktopEnvironment, environment),
        Layer.succeed(ElectronApp.ElectronApp, electronApp),
        Layer.succeed(ElectronShell.ElectronShell, shell),
        Layer.succeed(DesktopPreReadyPlatform.DesktopPreReadyElectronOptions, {
          linux,
          linuxPasswordStoreCommandLine: null,
          completeForwardedLaunch: Effect.sync(() => {
            events.push("completeForwardedLaunch");
          }),
        }),
        Layer.succeed(HostProcess.HomeDirectory, clerkStateDir),
        DesktopConfig.layerTest({
          XDG_DATA_HOME: NodePath.join(clerkStateDir, "xdg-data"),
          T3CODE_HOME: NodePath.join(clerkStateDir, "t3-home"),
        }),
        fileSystemLayer,
      ),
    ),
  );
};

describe("DesktopClerk", () => {
  beforeEach(() => {
    createClerkBridgeMock.mockReset();
    requestSingleInstanceLockMock.mockReset().mockReturnValue(true);
    setDesktopNameMock.mockReset();
    storageMock.mockReset();
  });

  it.each([
    // SCIENT-FORK:START desktop-state-isolation — Scient resolves userData to its own directories and never adopts a T3 one
    {
      name: "packaged macOS",
      isDevelopment: false,
      platform: "darwin" as const,
      userData: "/tmp/app-data/scient-next",
    },
    {
      name: "packaged Windows",
      isDevelopment: false,
      platform: "win32" as const,
      userData: "/tmp/app-data/scient-next",
    },
    {
      name: "development",
      isDevelopment: true,
      platform: "win32" as const,
      userData: `${clerkStateDir}/electron-userdata`,
    },
    {
      name: "packaged Linux",
      isDevelopment: false,
      platform: "linux" as const,
      userData: "/tmp/app-data/scient-next",
      linux: {
        isDevelopment: false,
        linuxDesktopEntryName: "com.t3tools.T3Code.desktop",
        passwordStore: null,
      },
    },
    // SCIENT-FORK:END desktop-state-isolation
  ])(
    "creates the bridge before startup can yield to the event loop ($name)",
    ({ isDevelopment, platform, userData, linux = null }) => {
      const events: string[] = [];
      storageMock.mockReturnValue(storageAdapter);
      setDesktopNameMock.mockImplementation(() => {
        events.push("setDesktopName");
      });
      createClerkBridgeMock.mockImplementation(() => {
        events.push("createClerkBridge");
        return { cleanup: vi.fn(), isPrimaryInstance: true };
      });
      // oxlint-disable-next-line t3code/no-manual-effect-runtime-in-tests -- The assertion IS that the layer builds synchronously; it.effect would mask a regression to async.
      Effect.runSync(
        Effect.scoped(
          Layer.build(
            layerDesktopClerk(
              isDevelopment,
              events,
              platform,
              DesktopPreReadyFileSystem.layer,
              undefined,
              undefined,
              undefined,
              undefined,
              linux,
            ),
          ),
        ),
      );

      assert.deepEqual(events, [
        `setPath:userData:${userData}`,
        "requestSingleInstanceLock",
        ...(linux === null ? [] : ["setDesktopName"]),
        "on:second-instance",
        "on:open-url",
        "on:open-file",
        "createClerkBridge",
      ]);
      assert.deepEqual(storageMock.mock.calls, [
        [{ path: NodePath.posix.resolve(clerkStateDir, "clerk") }],
      ]);
      assert.strictEqual(createClerkBridgeMock.mock.calls[0]?.[0]?.storage, storageAdapter);
    },
  );

  // SCIENT-FORK:START — exercise the registered second-instance handler with a hidden tray window.
  it.effect.each([
    { platform: "win32", args: ["Scient"], via: "second-launch" },
    { platform: "linux", args: ["Scient"], via: "second-launch" },
    { platform: "win32", args: ["Scient", "scient-next-dev://app/auth/callback"], via: "other" },
  ] as const)(
    "reports how a hidden window returns on $platform via $via",
    ({ platform, args, via }) => {
      storageMock.mockReturnValue(storageAdapter);
      createClerkBridgeMock.mockReturnValue({ cleanup: vi.fn(), isPrimaryInstance: true });
      const listeners = new Map<string, (...args: unknown[]) => void>();
      const window = { id: 1 };
      const revealed = Promise.withResolvers<void>();
      const events: unknown[] = [];
      return Effect.gen(function* () {
        const clerk = yield* DesktopClerk.DesktopClerk;
        const state = yield* DesktopState.DesktopState;
        const facts = yield* DesktopBackgroundFacts.make({
          platform,
          enabledByDefault: true,
          record: (name, properties) => Effect.sync(() => void events.push([name, properties])),
        });
        const reveal = vi.fn((_window: unknown) =>
          facts.windowShown.pipe(Effect.andThen(Effect.sync(() => revealed.resolve()))),
        );
        yield* clerk.configure().pipe(
          Effect.provideService(DesktopBackgroundFacts.DesktopBackgroundFacts, facts),
          Effect.provideService(ElectronWindow.ElectronWindow, {
            currentMainOrFirst: Effect.succeedSome(window),
            reveal,
          } as unknown as ElectronWindow.ElectronWindow["Service"]),
        );
        yield* Ref.set(state.background, true);
        yield* facts.windowlessStarted;
        listeners.get("second-instance")!({}, args);
        yield* Effect.promise(() => revealed.promise);
        assert.deepEqual(reveal.mock.calls, [[window]]);
        assert.deepEqual(events, [
          [
            "app.background.event",
            {
              kind: "window-returned",
              platform: platform === "win32" ? "windows" : "linux",
              via,
              windowlessBucket: "under-1m",
            },
          ],
        ]);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(
            layerDesktopClerk(true, [], platform, undefined, undefined, listeners),
            Layer.mock(ElectronApp.ElectronApp)({}),
            Layer.succeed(ElectronDialog.ElectronDialog, ignoreDialog),
            DesktopState.layer,
            Layer.succeed(DesktopWebLinks.DesktopWebLinks, ignoreWebLinks),
          ),
        ),
      );
    },
  );
  // SCIENT-FORK:END

  it.effect.each(["before configure", "after configure"] as const)(
    "reveals the running window when a second instance launches %s",
    (entry) => {
      storageMock.mockReturnValue(storageAdapter);
      createClerkBridgeMock.mockReturnValue({ cleanup: vi.fn(), isPrimaryInstance: true });
      const quit = vi.fn();
      const listeners = new Map<string, (...args: unknown[]) => void>();
      const revealed = Promise.withResolvers<unknown>();
      const window = { id: 1 };
      const electronApp = {
        quit: Effect.sync(quit),
        on: (eventName: string, listener: (...args: unknown[]) => void) =>
          Effect.sync(() => {
            listeners.set(eventName, listener);
          }),
      } as unknown as ElectronApp.ElectronApp["Service"];
      const electronWindow = {
        currentMainOrFirst: Effect.succeedSome(window),
        reveal: (value: unknown) => Effect.sync(() => revealed.resolve(value)),
      } as unknown as ElectronWindow.ElectronWindow["Service"];

      return Effect.gen(function* () {
        const clerk = yield* DesktopClerk.DesktopClerk;
        if (entry === "before configure") listeners.get("second-instance")?.({}, ["t3"]);
        yield* clerk.configure();

        assert.equal(quit.mock.calls.length, 0);
        if (entry === "after configure") listeners.get("second-instance")!({}, ["t3"]);
        assert.strictEqual(yield* Effect.promise(() => revealed.promise), window);
      }).pipe(
        Effect.scoped,
        Effect.provide(layerDesktopClerk(true, [], "darwin", undefined, undefined, listeners)),
        Effect.provideService(ElectronApp.ElectronApp, electronApp),
        Effect.provideService(ElectronDialog.ElectronDialog, ignoreDialog),
        Effect.provideService(ElectronWindow.ElectronWindow, electronWindow),
        Effect.provide(DesktopState.layer),
        Effect.provideService(DesktopWebLinks.DesktopWebLinks, ignoreWebLinks),
      );
    },
  );

  it.effect("reopens a launch that arrives while shutdown has closed every window", () => {
    storageMock.mockReturnValue(storageAdapter);
    createClerkBridgeMock.mockReturnValue({ cleanup: vi.fn(), isPrimaryInstance: true });
    const listeners = new Map<string, (...args: unknown[]) => void>();
    const relaunches: Array<unknown> = [];
    const reveal = vi.fn();
    const revealed = Promise.withResolvers<void>();
    const electronApp = {
      on: (eventName: string, listener: (...args: unknown[]) => void) =>
        Effect.sync(() => {
          listeners.set(eventName, listener);
        }),
      relaunch: (options: unknown) => Effect.sync(() => relaunches.push(options)),
    } as unknown as ElectronApp.ElectronApp["Service"];
    const electronWindow = {
      currentMainOrFirst: Effect.succeedSome({ id: 1 }),
      reveal: () =>
        Effect.sync(() => {
          reveal();
          revealed.resolve();
        }),
    } as unknown as ElectronWindow.ElectronWindow["Service"];
    const launcher = { stageLabel: "Dev", execPath: "/opt/T3 Code/t3code" };

    return Effect.gen(function* () {
      const clerk = yield* DesktopClerk.DesktopClerk;
      const state = yield* DesktopState.DesktopState;
      yield* clerk.configure();
      // A restart or update install also sets quitting, but keeps the window and owns the exit.
      yield* Ref.set(state.quitting, true);
      listeners.get("second-instance")!({}, ["t3code"], "/tmp", launcher);
      yield* Effect.promise(() => revealed.promise);
      assert.deepEqual(relaunches, []);
      assert.equal(reveal.mock.calls.length, 1);

      yield* Ref.set(state.quitClosedWindows, true);
      listeners.get("second-instance")!({}, ["t3code", "--flag"], "/tmp", launcher);
      listeners.get("second-instance")!({}, ["t3code", "--again"], "/tmp", launcher);

      assert.deepEqual(relaunches, [{ execPath: launcher.execPath, args: ["--flag"] }]);
      assert.equal(reveal.mock.calls.length, 1);
    }).pipe(
      Effect.scoped,
      Effect.provide(layerDesktopClerk(true, [], "darwin", undefined, undefined, listeners)),
      Effect.provideService(ElectronApp.ElectronApp, electronApp),
      Effect.provideService(ElectronDialog.ElectronDialog, ignoreDialog),
      Effect.provideService(ElectronWindow.ElectronWindow, electronWindow),
      Effect.provide(DesktopState.layer),
      Effect.provideService(DesktopWebLinks.DesktopWebLinks, ignoreWebLinks),
    );
  });

  it.effect("delivers each queued startup link once, before later links", () => {
    storageMock.mockReturnValue(storageAdapter);
    createClerkBridgeMock.mockReturnValue({ cleanup: vi.fn(), isPrimaryInstance: true });
    const listeners = new Map<string, (...args: unknown[]) => void>();
    const received: string[] = [];
    // SCIENT-FORK:START scient-url-scheme
    const first = "scient://new?prompt=first";
    const second = "scient://threads/env-1/thread-1";
    const later = "scient://new?prompt=later";
    const launchPair = "scient://pair?pairingUrl=https%3A%2F%2Fvps.example.com%2F%23token%3Dabc";
    // SCIENT-FORK:END scient-url-scheme
    const delivered = Promise.withResolvers<void>();
    const electronApp = {
      on: (name: string, listener: (...args: unknown[]) => void) =>
        Effect.sync(() => {
          listeners.set(name, listener);
        }),
    } as unknown as ElectronApp.ElectronApp["Service"];

    return Effect.gen(function* () {
      const clerk = yield* DesktopClerk.DesktopClerk;
      listeners.get("second-instance")?.({}, ["t3", first]);
      listeners.get("second-instance")?.({}, ["t3", second]);
      listeners.get("open-url")?.({ preventDefault: () => undefined }, launchPair);
      listeners.get("open-file")?.({ preventDefault: () => undefined }, "/tmp/page.html");
      assert.deepEqual(received, []);

      yield* clerk.configure();
      listeners.get("second-instance")!({}, ["t3", later]);
      yield* Effect.promise(() => delivered.promise);

      // SCIENT-FORK: Scient does not take web pages from other apps, so the opened file is left out.
      assert.deepEqual(received, [launchPair, first, second, later]);
    }).pipe(
      Effect.scoped,
      Effect.provide(layerDesktopClerk(true, [], "darwin", undefined, undefined, listeners)),
      Effect.provideService(ElectronApp.ElectronApp, electronApp),
      Effect.provideService(ElectronDialog.ElectronDialog, ignoreDialog),
      Effect.provideService(
        ElectronWindow.ElectronWindow,
        {} as ElectronWindow.ElectronWindow["Service"],
      ),
      Effect.provide(DesktopState.layer),
      Effect.provideService(
        DesktopWebLinks.DesktopWebLinks,
        DesktopWebLinks.DesktopWebLinks.of({
          receive: (url) =>
            Effect.sync(() => {
              received.push(url);
              if (url === later) delivered.resolve();
            }),
          setRendererReady: () => Effect.void,
        }),
      ),
    );
  });

  it.effect.each([
    { platform: "darwin" as const, linux: null },
    {
      platform: "linux" as const,
      linux: {
        isDevelopment: false,
        linuxDesktopEntryName: "com.t3tools.T3Code.desktop",
        passwordStore: null,
      },
    },
  ])(
    "quits a second launch before initializing Clerk or the application runtime on $platform",
    ({ platform, linux }) =>
      Effect.gen(function* () {
        requestSingleInstanceLockMock.mockReturnValueOnce(false);
        createClerkBridgeMock.mockReturnValue({ cleanup: vi.fn(), isPrimaryInstance: true });
        const events: string[] = [];
        const runtime = layerDesktopClerk(
          false,
          events,
          platform,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          linux,
        ).pipe(
          Layer.flatMap(() =>
            Layer.effectDiscard(
              Effect.sync(() => {
                events.push("initializeApplicationRuntime");
              }),
            ),
          ),
        );
        const exit = yield* Effect.exit(Effect.scoped(Layer.build(runtime)));

        assert.isTrue(Exit.hasInterrupts(exit));
        assert.deepEqual(events, [
          // SCIENT-FORK:START desktop-state-isolation
          "setPath:userData:/tmp/app-data/scient-next",
          // SCIENT-FORK:END desktop-state-isolation
          "requestSingleInstanceLock",
          "completeForwardedLaunch",
          "quit",
        ]);
        assert.equal(createClerkBridgeMock.mock.calls.length, 0);
        assert.equal(storageMock.mock.calls.length, 0);
        assert.equal(setDesktopNameMock.mock.calls.length, 0);
      }),
  );

  it.effect("prompts to switch channels when another channel hits second-instance", () => {
    storageMock.mockReturnValue(storageAdapter);
    createClerkBridgeMock.mockReturnValue({ cleanup: vi.fn(), isPrimaryInstance: true });
    const listeners = new Map<string, (...args: unknown[]) => void>();
    const mainWindow = { id: 1 };
    const relaunched = Promise.withResolvers<string>();
    const relaunch = vi.fn((_reason: string, execPath: string) =>
      Effect.sync(() => relaunched.resolve(execPath)),
    );
    const messages: Array<[Electron.MessageBoxOptions, unknown]> = [];
    const responses = [1, 0, 0];
    const errorShown = Promise.withResolvers<void>();
    const electronApp = {
      whenReady: Effect.void,
      on: (name: string, listener: (...args: unknown[]) => void) =>
        Effect.sync(() => void listeners.set(name, listener)),
    } as unknown as ElectronApp.ElectronApp["Service"];
    const electronDialog = {
      showMessageBox: (options: Electron.MessageBoxOptions, owner?: unknown) =>
        Effect.sync(() => {
          messages.push([options, owner]);
          return { response: responses.shift() ?? 1, checkboxChecked: false };
        }),
      showErrorBox: () => Effect.sync(() => errorShown.resolve()),
    } as unknown as ElectronDialog.ElectronDialog["Service"];
    const electronWindow = {
      currentMainOrFirst: Effect.succeedSome(mainWindow),
      reveal: () => Effect.void,
    } as unknown as ElectronWindow.ElectronWindow["Service"];
    const nightly = {
      stageLabel: "Nightly",
      execPath: NodePath.join(clerkStateDir, "Scient (Nightly)"),
    };

    return Effect.gen(function* () {
      const clerk = yield* DesktopClerk.DesktopClerk;
      assert.deepEqual(requestSingleInstanceLockMock.mock.calls, [
        [{ stageLabel: "Alpha", execPath: "/opt/Scient.AppImage" }],
      ]);
      yield* clerk.configure({ relaunch });

      // Clerk OAuth callbacks on the app scheme never trigger a channel-switch prompt.
      listeners.get("second-instance")!(
        {},
        ["nightly", "scient://app/?__clerk_oauth_attempt=abc"],
        "/tmp",
        nightly,
      );
      yield* Effect.yieldNow;
      assert.equal(messages.length, 0);

      // Cancel keeps the running channel open.
      listeners.get("second-instance")!({}, ["nightly"], "/tmp", nightly);
      yield* Effect.yieldNow;
      assert.equal(relaunch.mock.calls.length, 0);

      // A missing launcher keeps this channel running and lets the user retry.
      listeners.get("second-instance")!({}, ["nightly"], "/tmp", nightly);
      yield* Effect.promise(() => errorShown.promise);
      yield* Effect.yieldNow;
      assert.equal(relaunch.mock.calls.length, 0);
      NodeFS.writeFileSync(nightly.execPath, "", { mode: 0o755 });

      // Confirm relaunches into the requested channel and keeps the guard set while shutting down.
      listeners.get("second-instance")!({}, ["nightly"], "/tmp", nightly);
      assert.equal(yield* Effect.promise(() => relaunched.promise), nightly.execPath);
      listeners.get("second-instance")!({}, ["nightly"], "/tmp", nightly);
      yield* Effect.yieldNow;
      assert.equal(messages.length, 3);
      const [prompt, owner] = messages[0]!;
      assert.deepInclude(prompt, { defaultId: 1, cancelId: 1 });
      assert.equal(owner, mainWindow);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        layerDesktopClerk(
          false,
          [],
          "linux",
          undefined,
          undefined,
          listeners,
          clerkStateDir,
          NodePathLayer.layer,
        ),
      ),
      Effect.provideService(HostProcess.Environment, { APPIMAGE: "/opt/Scient.AppImage" }),
      Effect.provideService(ElectronApp.ElectronApp, electronApp),
      Effect.provideService(ElectronDialog.ElectronDialog, electronDialog),
      Effect.provideService(ElectronWindow.ElectronWindow, electronWindow),
      Effect.provide(DesktopState.layer),
      Effect.provideService(DesktopWebLinks.DesktopWebLinks, ignoreWebLinks),
    );
  });
});

// SCIENT-FORK:START scient-deferred-auth — Scient defers provider auth deep links and ChatGPT handoff, and holds default-browser activation
it.effect("deferred provider auth deep links do not navigate or start authentication", () => {
  storageMock.mockReturnValue(storageAdapter);
  createClerkBridgeMock.mockReturnValue({ cleanup: vi.fn(), isPrimaryInstance: true });
  const listeners = new Map<string, (...args: unknown[]) => void>();
  const revealed = Promise.withResolvers<void>();
  const loadURL = vi.fn(async (_url: string) => undefined);
  const window = { loadURL };
  const electronApp = {
    on: (name: string, listener: (...args: unknown[]) => void) =>
      Effect.sync(() => {
        listeners.set(name, listener);
      }),
  } as unknown as ElectronApp.ElectronApp["Service"];
  const electronWindow = {
    currentMainOrFirst: Effect.succeedSome(window),
    reveal: () => Effect.sync(() => revealed.resolve()),
  } as unknown as ElectronWindow.ElectronWindow["Service"];
  return Effect.gen(function* () {
    const clerk = yield* DesktopClerk.DesktopClerk;
    yield* clerk.configure();
    const event = { preventDefault: vi.fn() };
    listeners.get("open-url")!(event, "scient-next-dev://app/auth/callback?code=clerk-code");
    listeners.get("open-url")!(event, "scient://app/welcome");
    assert.equal(loadURL.mock.calls.length, 0);
    assert.equal(event.preventDefault.mock.calls.length, 0);
    listeners.get("second-instance")!({}, [
      "t3",
      "scient-next-dev://app/settings/providers?instanceId=work&code=never-forward",
    ]);
    yield* Effect.promise(() => revealed.promise);
    assert.deepEqual(loadURL.mock.calls, []);
    listeners.get("open-url")!(event, "scient-next-dev://app/welcome#agents:machine-id");
    listeners.get("open-url")!(event, "https://example.com");
    listeners.get("open-file")!(event, "/tmp/report.html");
    assert.equal(event.preventDefault.mock.calls.length, 0);
  }).pipe(
    Effect.scoped,
    Effect.provide(layerDesktopClerk(true, [], "darwin", undefined, undefined, listeners)),
    Effect.provideService(DesktopWebLinks.DesktopWebLinks, ignoreWebLinks),
    Effect.provideService(ElectronDialog.ElectronDialog, ignoreDialog),
    Effect.provideService(ElectronApp.ElectronApp, electronApp),
    Effect.provideService(ElectronWindow.ElectronWindow, electronWindow),
    Effect.provide(DesktopState.layer),
  );
});

it.effect.each(["startup", "open-url", "early-second-instance"] as const)(
  "rejects deferred ChatGPT handoff through the desktop %s handler",
  (entry) =>
    Effect.gen(function* () {
      storageMock.mockReturnValue(storageAdapter);
      createClerkBridgeMock.mockReturnValue({ cleanup: vi.fn(), isPrimaryInstance: true });
      const authorize = new URL("https://auth.openai.com/api/accounts/authorize");
      authorize.search = new URLSearchParams({
        client_id: "dynamic_agent_client",
        response_type: "code",
        redirect_uri: "http://127.0.0.1:19999/auth/callback",
        state: "a".repeat(43),
        code_challenge_method: "S256",
        code_challenge: "b".repeat(43),
      }).toString();
      const link = codexAuthHandoffUrl(
        {
          authorizationUrl: authorize.toString(),
          returnUrl: "http://127.0.0.1:3773/welcome#agents:remote-one",
          environmentId: EnvironmentId.make("remote-one"),
          instanceId: ProviderInstanceId.make("work"),
          flowId: "flow-one",
        },
        true,
      );
      const openExternal = vi.fn(() => Effect.die("Deferred auth must not open a browser"));
      const shell = ElectronShell.ElectronShell.of({
        openExternal,
        openSystemSettings: () => Effect.succeed(false),
        copyText: () => Effect.void,
        copyPng: () => Effect.succeed(true),
        showItemInFolder: () => Effect.void,
      });
      const listeners = new Map<string, (...args: unknown[]) => void>();
      const electronApp = {
        whenReady: Effect.void,
        on: (name: string, listener: (...args: unknown[]) => void) =>
          Effect.sync(() => {
            listeners.set(name, listener);
          }),
      } as unknown as ElectronApp.ElectronApp["Service"];
      yield* Effect.gen(function* () {
        const clerk = yield* DesktopClerk.DesktopClerk;
        if (entry === "early-second-instance") {
          listeners.get("second-instance")?.({}, ["t3", link]);
        }
        yield* clerk.configure();
        if (entry === "open-url") {
          const event = { preventDefault: vi.fn() };
          listeners.get("open-url")!(event, link);
          assert.equal(event.preventDefault.mock.calls.length, 0);
        }
        assert.equal(openExternal.mock.calls.length, 0);
      }).pipe(
        Effect.provide(layerDesktopClerk(true, [], "darwin", undefined, shell, listeners)),
        Effect.provideService(HostProcess.Arguments, entry === "startup" ? ["t3", link] : ["t3"]),
        Effect.provideService(ElectronApp.ElectronApp, electronApp),
        Effect.provideService(ElectronDialog.ElectronDialog, ignoreDialog),
        Effect.provideService(ElectronWindow.ElectronWindow, {
          currentMainOrFirst: Effect.succeedNone,
        } as unknown as ElectronWindow.ElectronWindow["Service"]),
        Effect.provide(DesktopState.layer),
        Effect.provideService(DesktopWebLinks.DesktopWebLinks, ignoreWebLinks),
      );
    }),
);

it.effect("hands Scient app links to the renderer while browser activation stays held", () =>
  Effect.gen(function* () {
    storageMock.mockReturnValue(storageAdapter);
    createClerkBridgeMock.mockReturnValue({ cleanup: vi.fn(), isPrimaryInstance: true });
    const listeners = new Map<string, (...args: unknown[]) => void>();
    const electronApp = {
      whenReady: Effect.void,
      on: (name: string, listener: (...args: unknown[]) => void) =>
        Effect.sync(() => {
          listeners.set(name, listener);
        }),
    } as unknown as ElectronApp.ElectronApp["Service"];
    const received: Array<string> = [];
    const pairLink = "scient://pair?pairingUrl=https%3A%2F%2Fvps.example.com%2F%23token%3Dabc";
    yield* Effect.gen(function* () {
      const clerk = yield* DesktopClerk.DesktopClerk;
      yield* clerk.configure();
      const open = (url: string) => {
        const event = { preventDefault: vi.fn() };
        listeners.get("open-url")!(event, url);
        return event.preventDefault.mock.calls.length;
      };
      // Scient's default-browser activation is held.
      assert.strictEqual(open("https://example.com/page"), 0);
      assert.strictEqual(open("http://localhost:3000/"), 0);
      assert.strictEqual(open("scient://new?prompt=hi"), 1);
      assert.strictEqual(open("scient-next-dev://threads/env-1/thread-1"), 1);
      assert.strictEqual(open("t3code://new?prompt=hi"), 0);
      assert.strictEqual(open(pairLink), 1);
      assert.strictEqual(open("scient://pair"), 0);
      assert.strictEqual(open(pairLink.replace("scient:", "t3code:")), 0);
      // Unregistered app identities and other protocols retain their handling.
      assert.strictEqual(open("mailto:hello@example.com"), 0);
      assert.strictEqual(open("t3code://somewhere-else"), 0);
      yield* Effect.yieldNow;
      assert.deepStrictEqual(received, [
        "scient://new?prompt=hi",
        "scient-next-dev://threads/env-1/thread-1",
        pairLink,
      ]);
    }).pipe(
      Effect.provide(layerDesktopClerk(true, [], "darwin", undefined, undefined, listeners)),
      Effect.provideService(HostProcess.Arguments, ["t3"]),
      Effect.provideService(ElectronApp.ElectronApp, electronApp),
      Effect.provideService(ElectronDialog.ElectronDialog, ignoreDialog),
      Effect.provideService(
        ElectronWindow.ElectronWindow,
        {} as ElectronWindow.ElectronWindow["Service"],
      ),
      Effect.provide(DesktopState.layer),
      Effect.provideService(
        DesktopWebLinks.DesktopWebLinks,
        DesktopWebLinks.DesktopWebLinks.of({
          receive: (url) => Effect.sync(() => void received.push(url)),
          setRendererReady: () => Effect.void,
        }),
      ),
    );
  }),
);
// SCIENT-FORK:END scient-deferred-auth
