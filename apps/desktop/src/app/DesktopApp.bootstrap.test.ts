import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as NetService from "@t3tools/shared/Net";
import * as Cause from "effect/Cause";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import { vi } from "vite-plus/test";

import * as DesktopApp from "./DesktopApp.ts";
import * as DesktopManagedPolicy from "./DesktopManagedPolicy.ts";
import * as DesktopAppActivation from "./DesktopAppActivation.ts";
import * as DesktopAppIdentity from "./DesktopAppIdentity.ts";
import * as DesktopPrimaryPaste from "./DesktopPrimaryPaste.ts";
import * as DesktopClockFormat from "./DesktopClockFormat.ts";
import * as DesktopClerk from "./DesktopClerk.ts";
import * as DesktopCustomFrontend from "./DesktopCustomFrontend.ts";
import * as DesktopCliCommand from "./DesktopCliCommand.ts";
import * as DesktopConfig from "./DesktopConfig.ts";
import * as DesktopConnectionCatalogStore from "./DesktopConnectionCatalogStore.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopLifecycle from "./DesktopLifecycle.ts";
import * as DesktopLinuxUrlHandler from "./DesktopLinuxUrlHandler.ts";
import * as DesktopPreReadyPlatform from "./DesktopPreReadyPlatform.ts";
import * as DesktopShutdown from "./DesktopShutdown.ts";
import * as DesktopState from "./DesktopState.ts";
// SCIENT-FORK:START — the keep-awake IPC handler needs its service.
import * as DesktopKeepAwake from "../scient/keepAwake/DesktopKeepAwake.ts";
import * as DesktopBackgroundFacts from "../scient/backgroundRunning/DesktopBackgroundFacts.ts";
import * as DesktopBackgroundDefault from "../scient/backgroundRunning/DesktopBackgroundDefault.ts";
// SCIENT-FORK:END
import * as DesktopThreadNotifications from "./DesktopThreadNotifications.ts";
import * as DesktopWebLinks from "./DesktopWebLinks.ts";
import * as DesktopBackendConfiguration from "../backend/DesktopBackendConfiguration.ts";
import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as DesktopLocalEnvironmentAuth from "../backend/DesktopLocalEnvironmentAuth.ts";
import * as DesktopServerExposure from "../backend/DesktopServerExposure.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronMenu from "../electron/ElectronMenu.ts";
import * as ElectronProtocol from "../electron/ElectronProtocol.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronTheme from "../electron/ElectronTheme.ts";
// SCIENT-FORK: automatic update idle detector.
import { ElectronPowerMonitor } from "../electron/ElectronPowerMonitor.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopIpc from "../ipc/DesktopIpc.ts";
import * as MacPermissions from "../permissions/MacPermissions.ts";
import * as AppleSpeech from "../speech/AppleSpeech.ts";
import * as BrowserImport from "../preview/BrowserImport/BrowserImport.ts";
import * as PreviewManager from "../preview/Manager.ts";
// SCIENT-FORK
import * as BrowserDownloads from "../scient/browser/BrowserDownloads.ts";
import * as LoopbackTunnel from "../preview/LoopbackTunnel.ts";
import * as PreviewPasskeys from "../preview/Passkeys.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DesktopShellEnvironment from "../shell/DesktopShellEnvironment.ts";
import * as DesktopSnapShot from "../snapShot/DesktopSnapShot.ts";
import * as DesktopSshEnvironment from "../ssh/DesktopSshEnvironment.ts";
import * as DesktopSshPasswordPrompts from "../ssh/DesktopSshPasswordPrompts.ts";
import * as DesktopRendererHistory from "../telemetry/DesktopRendererHistory.ts";
import * as DesktopTelemetryPublisher from "../telemetry/DesktopTelemetryPublisher.ts";
import * as DesktopUpdates from "../updates/DesktopUpdates.ts";
import { createInitialDesktopUpdateState } from "../updates/updateMachine.ts";
import * as DesktopApplicationMenu from "../window/DesktopApplicationMenu.ts";
import * as DesktopTray from "../window/DesktopTray.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as DesktopWslBackend from "../wsl/DesktopWslBackend.ts";
import * as DesktopWslEnvironment from "../wsl/DesktopWslEnvironment.ts";

// These registrars own unrelated OS listeners and IPC handlers. The actual
// exported app program, environment, renderer decision, and port scan run below.
vi.mock("../ipc/DesktopIpcHandlers.ts", () => ({ installDesktopIpcHandlers: () => Effect.void }));
vi.mock("../updates/DesktopRemoteUpdates.ts", () => ({ listen: Effect.void }));
vi.mock("../scient/conversationImport/openedConversationFiles.ts", () => ({
  captureConversationFileOpens: () => {},
  installConversationFileOpening: Effect.void,
}));

// One identity, so the recorded protocol registrations compare equal.
const noCustomFrontend = () => undefined;

const runStartup = (env: Record<string, string> = {}, isPackaged = false) =>
  Effect.gen(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment.pipe(
      Effect.provide(
        DesktopEnvironment.layer({
          dirname: "/repo/apps/desktop/dist-electron",
          homeDirectory: "/Users/alice",
          platform: "darwin",
          processArch: "arm64",
          appVersion: "0.0.45",
          appPath: "/Applications/Scient.app/Contents/Resources/app.asar",
          isPackaged,
          resourcesPath: "/Applications/Scient.app/Contents/Resources",
          runningUnderArm64Translation: false,
        }).pipe(
          Layer.provide(
            Layer.mergeAll(
              NodePath.layerPosix,
              DesktopConfig.layerTest({
                SCIENT_NEXT_HOME: "/tmp/scient-bootstrap-fixture",
                ...env,
              }),
            ),
          ),
        ),
      ),
    );
    const userDataPath = yield* DesktopAppIdentity.resolveUserDataPath.pipe(
      Effect.provideService(DesktopEnvironment.DesktopEnvironment, environment),
    );
    const registrations: ElectronProtocol.DesktopProtocolRegistrationInput[] = [];
    const probes: Array<{ port: number; host: string }> = [];
    const configuredPorts: number[] = [];
    const userDataPaths: string[] = [];
    const fatalErrors: string[] = [];
    let backendStarts = 0;
    let quitCalls = 0;
    let port = 0;
    const primary: DesktopBackendPool.DesktopBackendInstance = {
      id: DesktopBackendPool.PRIMARY_INSTANCE_ID,
      label: Effect.succeed("Primary"),
      start: Effect.sync(() => {
        backendStarts += 1;
      }),
      stop: () => Effect.void,
      currentConfig: Effect.succeedNone,
      snapshot: Effect.succeed({
        desiredRunning: false,
        ready: false,
        activePid: Option.none(),
        restartAttempt: 0,
        restartScheduled: false,
      }),
      waitForReady: () => Effect.succeed(false),
    };
    const services = Layer.mergeAll(
      DesktopManagedPolicy.layerTest(),
      NodeServices.layer,
      Layer.succeed(DesktopEnvironment.DesktopEnvironment, environment),
      DesktopState.layer,
      Layer.succeed(
        SecureRandom.SecureRandom,
        SecureRandom.make((size) => new Uint8Array(size)),
      ),
      DesktopAppSettings.layerTest(environment.defaultDesktopSettings),
      Layer.mock(DesktopAppIdentity.DesktopAppIdentity, {
        resolveUserDataPath: Effect.succeed(userDataPath),
        configure: Effect.void,
      }),
      Layer.mock(ElectronApp.ElectronApp, {
        whenReady: Effect.void,
        setPath: (name, value) =>
          Effect.sync(() => {
            assert.equal(name, "userData");
            userDataPaths.push(value);
          }),
        quit: Effect.sync(() => {
          quitCalls += 1;
        }),
        on: () => Effect.void,
      }),
      Layer.mock(ElectronDialog.ElectronDialog, {
        showErrorBox: (_title, content) =>
          Effect.sync(() => {
            fatalErrors.push(content);
          }),
      }),
      Layer.mock(ElectronProtocol.ElectronProtocol, {
        registerDesktopProtocol: (input) =>
          Effect.sync(() => {
            registrations.push(input);
          }),
      }),
      Layer.mock(NetService.NetService, {
        canListenOnHost: (candidate, host) =>
          Effect.sync(() => {
            probes.push({ port: candidate, host });
            return candidate !== 3773;
          }),
      }),
      Layer.mock(DesktopBackendPool.DesktopBackendPool, {
        primary: Effect.succeed(primary),
        list: Effect.succeed([primary]),
      }),
      Layer.mock(DesktopServerExposure.DesktopServerExposure, {
        disableRetiredTailscaleServe: Effect.void,
        configureFromSettings: (input) =>
          Effect.sync(() => {
            port = input.port;
            configuredPorts.push(port);
            return {
              mode: "local-only" as const,
              endpointUrl: null,
              advertisedHost: null,
              tailscaleServeEnabled: false,
              tailscaleServePort: 443,
            };
          }),
        backendConfig: Effect.sync(() => ({
          port,
          bindHost: "127.0.0.1",
          httpBaseUrl: new URL(`http://127.0.0.1:${port}`),
          tailscaleServeEnabled: false,
          tailscaleServePort: 443,
        })),
      }),
      Layer.mock(DesktopShutdown.DesktopShutdown, {
        // Complete after bootstrap; fatal startup still records its own quit.
        awaitRequest: Effect.void,
        request: Effect.void,
        markComplete: Effect.void,
        // SCIENT-FORK: startup goes on after the install at launch.
        isRequested: Effect.succeed(false),
      }),
      Layer.mock(DesktopRendererHistory.DesktopRendererHistory, { shutdown: Effect.void }),
      // SCIENT-FORK:START — the keep-awake IPC handler needs its service.
      Layer.mock(DesktopKeepAwake.DesktopKeepAwake, {}),
      Layer.succeed(DesktopPrimaryPaste.DesktopPrimaryPaste, { enabled: true }),
      Layer.succeed(DesktopClockFormat.DesktopClockFormat, { hourCycle: undefined }),
      DesktopBackgroundDefault.layerTest(false),
      Layer.mock(DesktopBackgroundFacts.DesktopBackgroundFacts, {}),
      // SCIENT-FORK:END
      Layer.mock(DesktopAppActivation.DesktopAppActivation, { start: Effect.void }),
      Layer.mock(DesktopSnapShot.DesktopSnapShot, { initialize: Effect.void }),
      Layer.mock(DesktopWslBackend.DesktopWslBackend, { reconcile: Effect.void }),
      Layer.mock(DesktopShellEnvironment.DesktopShellEnvironment, {
        installIntoProcess: Effect.succeed(true),
      }),
      Layer.mock(DesktopCustomFrontend.DesktopCustomFrontend, {
        current: noCustomFrontend,
        start: Effect.void,
      }),
      Layer.mock(DesktopLifecycle.DesktopLifecycle, {
        register: () => Effect.void,
        takeOverSignals: Effect.void,
      }),
      Layer.mock(DesktopClerk.DesktopClerk, {
        configure: () => Effect.void,
      }),
      Layer.mock(DesktopApplicationMenu.DesktopApplicationMenu, { configure: Effect.void }),
      Layer.mock(DesktopUpdates.DesktopUpdates, {
        configure: Effect.void,
        // SCIENT-FORK: no update is ready at launch.
        installReadyUpdateAtLaunch: () => Effect.succeed("none"),
        subscribe: Effect.succeed({
          latest: createInitialDesktopUpdateState(
            "0.0.0-test",
            { hostArch: "arm64", appArch: "arm64", runningUnderArm64Translation: false },
            "latest",
          ),
          changes: Stream.empty,
        }),
      }),
      Layer.mock(DesktopLinuxUrlHandler.DesktopLinuxUrlHandler, { register: Effect.void }),
      // SCIENT-FORK
      Layer.succeed(BrowserDownloads.BrowserDownloads, {
        follow: () => {},
        list: { onChange: () => () => {} },
      } as unknown as BrowserDownloads.BrowserDownloads["Service"]),
      Layer.mock(LoopbackTunnel.LoopbackTunnel, {}),
      Layer.mock(PreviewPasskeys.PreviewPasskeys, {
        bridgeEnabled: false,
        configure: Effect.void,
        installSessionHandlers: () => {
          throw new Error("Unexpected passkey session setup in bootstrap fixture");
        },
        attachGuest: () => {
          throw new Error("Unexpected passkey guest attachment in bootstrap fixture");
        },
      }),
      Layer.succeed(DesktopPreReadyPlatform.DesktopPreReadyElectronOptions, {
        linux: null,
        linuxPasswordStoreCommandLine: null,
        completeForwardedLaunch: Effect.void,
      }),
      // Keep the app's complete typed context. An unexpected use of any service
      // captured by a mocked registrar fails loudly rather than being a no-op.
      Layer.mock(DesktopTray.DesktopTray, { initialize: Effect.void }),
      Layer.mock(DesktopWindow.DesktopWindow, {}),
      Layer.mock(ElectronSafeStorage.ElectronSafeStorage, {}),
      Layer.mock(DesktopIpc.DesktopIpc, {}),
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make(() => Effect.die("Unexpected HTTP request in bootstrap fixture")),
      ),
      // SCIENT-FORK: automatic update idle detector.
      Layer.mock(ElectronPowerMonitor, {}),
      Layer.mock(ElectronWindow.ElectronWindow, {}),
      Layer.mock(ElectronMenu.ElectronMenu, {}),
      Layer.mock(ElectronTheme.ElectronTheme, {}),
      Layer.mock(ElectronShell.ElectronShell, {}),
      Layer.mock(DesktopCliCommand.DesktopCliCommand, {}),
      Layer.mock(DesktopConnectionCatalogStore.DesktopConnectionCatalogStore, {}),
      Layer.mock(DesktopClientSettings.DesktopClientSettings, {}),
      Layer.mock(DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth, {}),
      Layer.mock(DesktopBackendConfiguration.DesktopBackendConfiguration, {}),
      Layer.mock(DesktopWslEnvironment.DesktopWslEnvironment, {}),
      Layer.mock(DesktopSshEnvironment.DesktopSshEnvironment, {}),
      Layer.mock(DesktopSshPasswordPrompts.DesktopSshPasswordPrompts, {}),
      Layer.mock(DesktopTelemetryPublisher.DesktopTelemetryPublisher, {}),
      Layer.mock(PreviewManager.PreviewManager, {
        isBrowserPartition: () => {
          throw new Error("Unexpected browser-partition lookup in bootstrap fixture");
        },
      }),
      Layer.mock(BrowserImport.BrowserImport, {}),
      Layer.mock(MacPermissions.MacPermissions, {}),
      Layer.mock(AppleSpeech.AppleSpeech, {}),
      Layer.mock(DesktopThreadNotifications.DesktopThreadNotifications, {}),
      Layer.mock(DesktopWebLinks.DesktopWebLinks, {}),
    );
    const exit = yield* DesktopApp.program.pipe(Effect.provide(services), Effect.exit);
    return {
      environment,
      exit,
      registrations,
      probes,
      configuredPorts,
      userDataPaths,
      fatalErrors,
      backendStarts,
      quitCalls,
    };
  });

const assertBuiltAssets = (result: Effect.Success<ReturnType<typeof runStartup>>) => {
  assert.deepEqual(result.registrations, [
    {
      custom: noCustomFrontend,
      scheme: ElectronProtocol.getDesktopScheme(result.environment.isDevelopment),
      assetDirectory: result.environment.clientAssetsDir,
      clerkFrontendApiHostname: DesktopClerk.desktopClerkFrontendApiHostname,
    },
  ]);
};

const assertSuccessfulStartup = (result: Effect.Success<ReturnType<typeof runStartup>>) => {
  assert.isTrue(Exit.isSuccess(result.exit));
  assert.deepEqual(result.fatalErrors, []);
  assert.equal(result.quitCalls, 0);
  assert.equal(result.backendStarts, 1);
};

describe("DesktopApp bootstrap renderer and backend selection", () => {
  it.effect("starts an unpackaged built client with development state and a scanned port", () =>
    Effect.gen(function* () {
      const result = yield* runStartup();
      assertSuccessfulStartup(result);
      assertBuiltAssets(result);
      assert.isTrue(result.environment.isDevelopment);
      assert.equal(result.environment.stateDir, "/tmp/scient-bootstrap-fixture/scient-next-dev");
      assert.deepEqual(result.userDataPaths, [
        "/tmp/scient-bootstrap-fixture/scient-next-dev/electron-userdata",
      ]);
      assert.deepEqual(result.probes, [
        { port: 3773, host: "127.0.0.1" },
        { port: 3774, host: "127.0.0.1" },
        { port: 3774, host: "0.0.0.0" },
        { port: 3774, host: "::" },
      ]);
      assert.deepEqual(result.configuredPorts, [3774]);
    }),
  );

  it.effect("keeps Vite forwarding and its matching explicit backend port", () =>
    Effect.gen(function* () {
      const result = yield* runStartup({
        VITE_DEV_SERVER_URL: "http://localhost:5173",
        T3CODE_PORT: "4949",
      });
      assertSuccessfulStartup(result);
      assert.deepEqual(result.registrations, [
        {
          custom: noCustomFrontend,
          scheme: ElectronProtocol.getDesktopScheme(true),
          targetOrigin: new URL("http://localhost:5173"),
          clerkFrontendApiHostname: DesktopClerk.desktopClerkFrontendApiHostname,
        },
      ]);
      assert.deepEqual(result.probes, []);
      assert.deepEqual(result.configuredPorts, [4949]);
    }),
  );

  it.effect("rejects a Vite launch without an explicit port before starting the backend", () =>
    Effect.gen(function* () {
      const result = yield* runStartup({ VITE_DEV_SERVER_URL: "http://localhost:5173" });
      assert.isTrue(Exit.isFailure(result.exit));
      if (Exit.isFailure(result.exit)) {
        assert.include(
          Cause.pretty(result.exit.cause),
          "DesktopDevelopmentBackendPortRequiredError",
        );
      }
      assert.equal(result.registrations.length, 1);
      assert.deepEqual(result.probes, []);
      assert.deepEqual(result.configuredPorts, []);
      assert.equal(result.backendStarts, 0);
      assert.equal(result.quitCalls, 1);
      assert.equal(result.fatalErrors.length, 1);
      assert.include(result.fatalErrors[0]!, "T3CODE_PORT is required");
    }),
  );

  it.effect("keeps a packaged built client on its packaged identity and native port scan", () =>
    Effect.gen(function* () {
      const result = yield* runStartup({}, true);
      assertSuccessfulStartup(result);
      assertBuiltAssets(result);
      assert.isFalse(result.environment.isDevelopment);
      assert.deepEqual(result.configuredPorts, [3774]);
    }),
  );
});
