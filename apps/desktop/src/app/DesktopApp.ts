import * as NodeURL from "node:url";
import * as Cause from "effect/Cause";
import * as Config from "effect/Config";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as NetService from "@t3tools/shared/Net";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronProtocol from "../electron/ElectronProtocol.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import { installDesktopIpcHandlers } from "../ipc/DesktopIpcHandlers.ts";
import { configureSpelling } from "../scient/spelling/ipc.ts";
// SCIENT-FORK: local Windows startup trace.
import { WindowsStartup } from "../scient/startupTiming/WindowsStartup.ts";
// SCIENT-FORK:START — standing dev app controller channel
import * as DevLaunchControl from "../scient/devLaunch/DevLaunchControl.ts";
// SCIENT-FORK:END
// SCIENT-FORK: an update an earlier run downloaded installs at launch.
import { installAtLaunch } from "../scient/automaticUpdates/installAtLaunch.ts";
import * as DesktopUpdateCoordinator from "../scient/updateCoordination/DesktopUpdateCoordinator.ts";
import * as BackgroundUpdatePreparation from "../scient/updatePreparation/BackgroundUpdatePreparation.ts";
import type { PendingUpdateActivation } from "../scient/updateCoordination/session.ts";
import * as DesktopWebLinks from "./DesktopWebLinks.ts";
import * as DesktopAppActivation from "./DesktopAppActivation.ts";
import * as DesktopAppIdentity from "./DesktopAppIdentity.ts";
import * as DesktopClerk from "./DesktopClerk.ts";
import * as DesktopCustomFrontend from "./DesktopCustomFrontend.ts";
import * as DesktopCliShim from "./DesktopCliShim.ts";
import * as DesktopCliCommand from "./DesktopCliCommand.ts";
import * as DesktopApplicationMenu from "../window/DesktopApplicationMenu.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as PreviewPasskeys from "../preview/Passkeys.ts";
import * as DesktopBackendManager from "../backend/DesktopBackendManager.ts";
import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as DesktopHomeOwner from "../backend/DesktopHomeOwner.ts";
import * as DesktopLocalEnvironmentAuth from "../backend/DesktopLocalEnvironmentAuth.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopLifecycle from "./DesktopLifecycle.ts";
import * as DesktopLinuxUrlHandler from "./DesktopLinuxUrlHandler.ts";
import * as DesktopObservability from "./DesktopObservability.ts";
import * as DesktopPreReadyPlatform from "./DesktopPreReadyPlatform.ts";
import * as DesktopShutdown from "./DesktopShutdown.ts";
import * as DesktopServerExposure from "../backend/DesktopServerExposure.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopShellEnvironment from "../shell/DesktopShellEnvironment.ts";
import * as DesktopStartupRecovery from "./DesktopStartupRecovery.ts";
import * as DesktopState from "./DesktopState.ts";
import * as DesktopRestartTiming from "./DesktopRestartTiming.ts";
import * as DesktopRemoteUpdates from "../updates/DesktopRemoteUpdates.ts";
import * as DesktopUpdates from "../updates/DesktopUpdates.ts";
import * as DesktopSnapShot from "../snapShot/DesktopSnapShot.ts";
import * as DesktopTray from "../window/DesktopTray.ts";
import * as DesktopWslBackend from "../wsl/DesktopWslBackend.ts";
import * as DesktopWslEnvironment from "../wsl/DesktopWslEnvironment.ts";
import * as DesktopRendererHistory from "../telemetry/DesktopRendererHistory.ts";
// SCIENT-FORK:START — conversation files the OS opened with Scient. macOS
// delivers a launch's open-file before startup reaches its listeners, so the
// event is captured from module load.
import {
  captureConversationFileOpens,
  enqueueOpenedConversationFile,
  installConversationFileOpening,
  setConversationFileUpdateInterceptor,
} from "../scient/conversationImport/openedConversationFiles.ts";

captureConversationFileOpens();
// SCIENT-FORK:END
import * as HostProcess from "@t3tools/shared/HostProcess";
import { msg } from "gt-i18n";
import { m } from "../i18n/messages.ts";

const DEFAULT_DESKTOP_BACKEND_PORT = 3773;
const MAX_TCP_PORT = 65_535;
const DESKTOP_BACKEND_PORT_PROBE_HOSTS = ["127.0.0.1", "0.0.0.0", "::"] as const;

const LinuxDesktopSessionConfig = Config.all({
  current: Config.String("XDG_CURRENT_DESKTOP").pipe(Config.option),
  session: Config.String("XDG_SESSION_DESKTOP").pipe(Config.option),
});

const makeDesktopRunId = SecureRandom.SecureRandom.pipe(
  Effect.flatMap((random) => random.uuidV4()),
  Effect.map((value) => value.replaceAll("-", "").slice(0, 12)),
);

export class DesktopBackendPortUnavailableError extends Schema.TaggedError<DesktopBackendPortUnavailableError>()(
  "DesktopBackendPortUnavailableError",
  {
    startPort: Schema.Int,
    maxPort: Schema.Int,
    hosts: Schema.Array(Schema.String),
  },
) {
  override get message(): string {
    return `No desktop backend port is available on hosts ${this.hosts.join(", ")} between ${this.startPort} and ${this.maxPort}.`;
  }
}

export class DesktopDevelopmentBackendPortRequiredError extends Schema.TaggedError<DesktopDevelopmentBackendPortRequiredError>()(
  "DesktopDevelopmentBackendPortRequiredError",
  {},
) {
  override get message(): string {
    return "T3CODE_PORT is required in desktop development.";
  }
}

const { logInfo: logBootstrapInfo, logWarning: logBootstrapWarning } =
  DesktopObservability.makeComponentLogger("desktop-bootstrap");

const { logInfo: logStartupInfo, logError: logStartupError } =
  DesktopObservability.makeComponentLogger("desktop-startup");

const resolveDesktopBackendPort = Effect.fn("resolveDesktopBackendPort")(function* (
  configuredPort: Option.Option<number>,
) {
  if (Option.isSome(configuredPort)) {
    return {
      port: configuredPort.value,
      selectedByScan: false,
    } as const;
  }

  const net = yield* NetService.NetService;
  for (let port = DEFAULT_DESKTOP_BACKEND_PORT; port <= MAX_TCP_PORT; port += 1) {
    let availableOnEveryHost = true;

    for (const host of DESKTOP_BACKEND_PORT_PROBE_HOSTS) {
      if (!(yield* net.canListenOnHost(port, host))) {
        availableOnEveryHost = false;
        break;
      }
    }

    if (availableOnEveryHost) {
      return {
        port,
        selectedByScan: true,
      } as const;
    }
  }

  return yield* new DesktopBackendPortUnavailableError({
    startPort: DEFAULT_DESKTOP_BACKEND_PORT,
    maxPort: MAX_TCP_PORT,
    hosts: DESKTOP_BACKEND_PORT_PROBE_HOSTS,
  });
});

const handleFatalStartupError = Effect.fn("desktop.startup.handleFatalStartupError")(function* (
  stage: string,
  error: unknown,
): Effect.fn.Return<
  void,
  never,
  | DesktopShutdown.DesktopShutdown
  | DesktopState.DesktopState
  | ElectronApp.ElectronApp
  | ElectronDialog.ElectronDialog
> {
  const shutdown = yield* DesktopShutdown.DesktopShutdown;
  const state = yield* DesktopState.DesktopState;
  const electronApp = yield* ElectronApp.ElectronApp;
  const electronDialog = yield* ElectronDialog.ElectronDialog;
  const message = error instanceof Error ? error.message : String(error);
  const detail =
    error instanceof Error && typeof error.stack === "string" ? `\n${error.stack}` : "";
  yield* logStartupError("fatal startup error", {
    stage,
    message,
    ...(detail.length > 0 ? { detail } : {}),
  });
  const wasQuitting = yield* Ref.getAndSet(state.quitting, true);
  if (!wasQuitting) {
    yield* electronDialog.showErrorBox(
      m(msg("Scient failed to start")),
      `Stage: ${stage}\n${message}${detail}`,
    );
  }
  yield* shutdown.request;
  yield* electronApp.quit;
});

const fatalStartupCause = <E>(stage: string, cause: Cause.Cause<E>) =>
  handleFatalStartupError(stage, Cause.pretty(cause)).pipe(Effect.andThen(Effect.failCause(cause)));

const stopAllPoolInstances = Effect.fn("desktop.app.stopAllPoolInstances")(
  function* (): Effect.fn.Return<void, never, DesktopBackendPool.DesktopBackendPool> {
    const pool = yield* DesktopBackendPool.DesktopBackendPool;
    const instances = yield* pool.list;
    yield* Effect.forEach(
      instances,
      (instance) => instance.stop({ timeout: DesktopBackendManager.BACKEND_QUIT_STOP_TIMEOUT }),
      { concurrency: "unbounded" },
    );
  },
);

// Spawns the local backend as soon as the protocol, IPC, and legacy storage that every window needs exist.
/**
 * The server reads T3CODE_FEATURE_FLAGS once at start, from the value cached at the last
 * discovery. When the login shell now sets different flags, restart it so they apply.
 */
const restartOnFeatureFlagChange = Effect.fn("desktop.restartOnFeatureFlagChange")(function* (
  backend: DesktopBackendManager.DesktopBackendInstance,
) {
  const state = yield* DesktopState.DesktopState;
  const shellEnvironment = yield* DesktopShellEnvironment.DesktopShellEnvironment;
  let startedWith = (yield* HostProcess.Environment).T3CODE_FEATURE_FLAGS;
  // A fallback can change flags before the login shell settles the telemetry preference.
  yield* shellEnvironment.updates.pipe(
    Stream.runForEach(
      Effect.fnUntraced(function* (snapshot) {
        const flags = snapshot.environment.T3CODE_FEATURE_FLAGS ?? undefined;
        if (flags === startedWith || (yield* Ref.get(state.quitting))) return;
        startedWith = flags;
        // A backend that refused an owned home stays stopped while the user answers the prompt.
        if (!(yield* backend.snapshot).desiredRunning) return;
        yield* logBootstrapInfo("restarting backend for changed T3CODE_FEATURE_FLAGS");
        yield* backend.stop();
        yield* backend.start;
      }),
    ),
  );
});

const startLocalBackend = Effect.gen(function* () {
  const state = yield* DesktopState.DesktopState;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const desktopSettings = yield* DesktopAppSettings.DesktopAppSettings;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  yield* logBootstrapInfo("bootstrap start");

  const settings = yield* desktopSettings.get;
  const electronProtocol = yield* ElectronProtocol.ElectronProtocol;
  const frontend = yield* DesktopCustomFrontend.DesktopCustomFrontend;
  // SCIENT-FORK:START — unpackaged builds keep development identity while serving built assets.
  yield* electronProtocol.registerDesktopProtocol({
    custom: frontend.current,
    scheme: ElectronProtocol.getDesktopScheme(environment.isDevelopment),
    ...Option.match(environment.devServerUrl, {
      onNone: () => ({ assetDirectory: environment.clientAssetsDir }),
      onSome: (targetOrigin) => ({ targetOrigin }),
    }),
    clerkFrontendApiHostname: DesktopClerk.desktopClerkFrontendApiHostname,
  });
  // SCIENT-FORK:END
  // SCIENT-FORK:START — spellcheck follows the languages being written.
  yield* configureSpelling(environment);
  // SCIENT-FORK:END
  yield* installDesktopIpcHandlers();
  yield* logBootstrapInfo("bootstrap ipc handlers registered");
  // SCIENT-FORK: local Windows startup trace.
  yield* (yield* WindowsStartup).mark("ipc-ready");

  if (!settings.localEnvironmentEnabled) {
    yield* logBootstrapInfo("bootstrap skipping local environment (disabled in settings)");
    return false;
  }

  const primaryBackend = yield* (yield* DesktopBackendPool.DesktopBackendPool).primary;
  const serverExposure = yield* DesktopServerExposure.DesktopServerExposure;

  // SCIENT-FORK:START — only a Vite renderer needs the matching explicit backend port.
  if (Option.isSome(environment.devServerUrl) && Option.isNone(environment.configuredBackendPort)) {
    return yield* new DesktopDevelopmentBackendPortRequiredError();
  }
  // SCIENT-FORK:END

  yield* DesktopBackendPool.recoverLocalBackend;
  // The backend configuration falls back to Windows, and so to this home, when WSL is unavailable.
  const wslOwnsHome =
    settings.wslOnly &&
    settings.wslBackendEnabled &&
    (yield* (yield* DesktopWslEnvironment.DesktopWslEnvironment).isAvailable);
  // A backend started while another server holds this home's lock can only exit with code 78.
  if (!wslOwnsHome && !(yield* DesktopHomeOwner.awaitHomeAvailable())) {
    const owner = yield* DesktopHomeOwner.readLiveHomeOwner();
    yield* logBootstrapWarning("bootstrap found another server owning the Scient home", {
      owner: Option.getOrNull(owner),
    });
    yield* (yield* DesktopApplicationMenu.DesktopApplicationMenu).applySavedLanguage;
    const dialog = yield* ElectronDialog.ElectronDialog;
    if (Option.isSome(owner) && owner.value.serviceManaged) {
      const { response } = yield* dialog.showMessageBox(DesktopHomeOwner.serviceOwnedHomePrompt());
      if (response === DesktopHomeOwner.TURN_OFF_LOCAL_ENVIRONMENT_RESPONSE) {
        // bootstrap reads the setting again and opens the window without a local backend.
        yield* desktopSettings.setLocalEnvironmentEnabled(false);
        yield* logBootstrapInfo("bootstrap turned off local environment for the running service");
        return false;
      }
    } else {
      yield* dialog.showErrorBox(
        m(DesktopHomeOwner.HOME_OWNED_TITLE), // SCIENT-FORK
        DesktopHomeOwner.homeOwnedMessage(owner, environment.baseDir),
      );
    }
    yield* (yield* ElectronApp.ElectronApp).quit;
    return false;
  }

  const backendPortSelection = yield* resolveDesktopBackendPort(environment.configuredBackendPort);
  const backendPort = backendPortSelection.port;
  yield* logBootstrapInfo(
    backendPortSelection.selectedByScan
      ? "selected backend port via sequential scan"
      : "using configured backend port",
    {
      port: backendPort,
      ...(backendPortSelection.selectedByScan ? { startPort: DEFAULT_DESKTOP_BACKEND_PORT } : {}),
    },
  );

  if (settings.serverExposureMode !== environment.defaultDesktopSettings.serverExposureMode) {
    yield* logBootstrapInfo("bootstrap restoring persisted server exposure mode", {
      mode: settings.serverExposureMode,
    });
  }
  const serverExposureState = yield* serverExposure.configureFromSettings({ port: backendPort });
  const backendConfig = yield* serverExposure.backendConfig;
  yield* logBootstrapInfo("bootstrap resolved backend endpoint", {
    baseUrl: backendConfig.httpBaseUrl.href,
  });
  if (serverExposureState.endpointUrl) {
    yield* logBootstrapInfo("bootstrap enabled network access", {
      endpointUrl: serverExposureState.endpointUrl,
    });
  }

  if (yield* Ref.get(state.quitting)) {
    return false;
  }
  if (wslOwnsHome) {
    yield* desktopWindow.showConnectingSplash;
  }
  // SCIENT-FORK: a start request is not the backend's first successful readiness response.
  yield* (yield* WindowsStartup).mark("backend-requested");
  yield* primaryBackend.start;
  yield* logBootstrapInfo("bootstrap backend start requested");
  yield* Effect.forkScoped(restartOnFeatureFlagChange(primaryBackend));
  // The renderer asks for this token first; minting it at readiness saves a round trip.
  yield* Effect.forkScoped(
    (yield* DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth).getBearerToken.pipe(
      Effect.ignore,
    ),
  );
  return true;
}).pipe(Effect.withSpan("desktop.startLocalBackend"));

const bootstrap = Effect.fn("desktop.bootstrap")(function* (backendStarted: boolean) {
  const state = yield* DesktopState.DesktopState;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const desktopSettings = yield* DesktopAppSettings.DesktopAppSettings;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const snapShot = yield* DesktopSnapShot.DesktopSnapShot;
  const tray = yield* DesktopTray.DesktopTray;
  const appActivation = yield* DesktopAppActivation.DesktopAppActivation;
  const settings = yield* desktopSettings.get;
  if (settings.localEnvironmentEnabled && (!backendStarted || (yield* Ref.get(state.quitting)))) {
    return;
  }

  // Register capture shortcuts and tray concurrently so window creation does not wait on OS APIs.
  const snapShotInitFiber = yield* Effect.forkScoped(snapShot.initialize, {
    startImmediately: true,
  });
  const startAppActivation = Fiber.join(snapShotInitFiber).pipe(
    Effect.andThen(appActivation.start),
    Effect.tap(() => logBootstrapInfo("desktop app control socket ready")),
    Effect.catch((error) => logStartupError("desktop app control socket unavailable", { error })),
  );
  yield* Effect.forkScoped(tray.initialize, {
    startImmediately: true,
  });
  // Only the user's own login shell PATH shows every t3 a new terminal runs; a fresh install has
  // no cached one. Without it, the command is left to Settings.
  const installCli = (yield* DesktopCliCommand.DesktopCliCommand).installOnFirstLaunch;
  yield* Effect.forkScoped(
    (yield* DesktopShellEnvironment.DesktopShellEnvironment).awaitUserShellDiscovery.pipe(
      Effect.flatMap((found) =>
        found || environment.platform === "win32"
          ? installCli
          : logBootstrapInfo("skipped installing the t3 command without the shell PATH"),
      ),
    ),
  );

  if (!settings.localEnvironmentEnabled) {
    // The backend config refreshes the launcher when the local environment runs; an update may move the app.
    yield* DesktopCliShim.install;
    if (!(yield* Ref.get(state.quitting))) {
      yield* desktopWindow.createMainIfBackendReady;
    }
    // `t3 <dir>` still reaches the renderer, which opens it on this machine's connected service.
    yield* startAppActivation;
    return;
  }

  const primaryBackend = yield* (yield* DesktopBackendPool.DesktopBackendPool).primary;
  const config = yield* primaryBackend.currentConfig;
  if (
    !environment.isDevelopment &&
    Option.isSome(config) &&
    Option.isNone(config.value.preflightFailure)
  ) {
    yield* desktopWindow.ensureMain;
  }
  yield* startAppActivation;
  // SCIENT-FORK:START — the standing dev app's controller channel (development launches only).
  yield* DevLaunchControl.start;
  // SCIENT-FORK:END
  yield* Effect.forkScoped((yield* DesktopWslBackend.DesktopWslBackend).reconcile);
});

const startup = Effect.gen(function* () {
  const appIdentity = yield* DesktopAppIdentity.DesktopAppIdentity;
  const applicationMenu = yield* DesktopApplicationMenu.DesktopApplicationMenu;
  const electronApp = yield* ElectronApp.ElectronApp;
  const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
  const linuxUrlHandler = yield* DesktopLinuxUrlHandler.DesktopLinuxUrlHandler;
  const clerk = yield* DesktopClerk.DesktopClerk;
  const shellEnvironment = yield* DesktopShellEnvironment.DesktopShellEnvironment;
  const desktopSettings = yield* DesktopAppSettings.DesktopAppSettings;
  const preReadyElectronOptions = yield* DesktopPreReadyPlatform.DesktopPreReadyElectronOptions;
  const safeStorage = yield* ElectronSafeStorage.ElectronSafeStorage;
  const updates = yield* DesktopUpdates.DesktopUpdates;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const previewPasskeys = yield* PreviewPasskeys.PreviewPasskeys;

  // SCIENT-FORK:START — time the real shell gate, including discovery on an uncached launch.
  const windowsStartup = yield* WindowsStartup;
  yield* windowsStartup.mark("shell-start");
  yield* shellEnvironment.installIntoProcess;
  yield* windowsStartup.mark("shell-ready");
  // SCIENT-FORK:END
  const hasCommandLinePasswordStore =
    preReadyElectronOptions.linuxPasswordStoreCommandLine !== null;
  const linuxElectronOptions =
    environment.platform === "linux" && !hasCommandLinePasswordStore
      ? DesktopPreReadyPlatform.resolveEarlyLinuxElectronOptionsFromProcess(
          yield* HostProcess.HomeDirectory,
        )
      : preReadyElectronOptions.linux;
  if (linuxElectronOptions !== null && !hasCommandLinePasswordStore) {
    if (
      linuxElectronOptions.passwordStore !== null ||
      preReadyElectronOptions.linux?.passwordStore !== null
    ) {
      yield* electronApp.removeCommandLineSwitch("password-store");
    }
    if (linuxElectronOptions.passwordStore !== null) {
      yield* electronApp.appendCommandLineSwitch(
        "password-store",
        linuxElectronOptions.passwordStore,
      );
    }
  }
  const userDataPath = yield* appIdentity.resolveUserDataPath;
  yield* electronApp.setPath("userData", userDataPath);
  yield* logStartupInfo("runtime logging configured", { logDir: environment.logDir });
  const restartTiming = yield* Effect.serviceOption(DesktopRestartTiming.DesktopRestartTiming);
  if (Option.isSome(restartTiming)) yield* restartTiming.value.launch;
  yield* desktopSettings.load;

  if (linuxElectronOptions !== null) {
    const xdgDesktop = yield* LinuxDesktopSessionConfig;
    yield* logStartupInfo("linux password store configured", {
      passwordStore: hasCommandLinePasswordStore
        ? "command-line"
        : (linuxElectronOptions.passwordStore ?? "electron-default"),
      xdgCurrentDesktop: Option.getOrNull(xdgDesktop.current),
      xdgSessionDesktop: Option.getOrNull(xdgDesktop.session),
    });
  }

  yield* appIdentity.configure;
  yield* lifecycle.register(updates.isInstallActive);
  const languageReady = yield* Deferred.make<void>();
  const lifecycleContext =
    yield* Effect.context<DesktopLifecycle.DesktopLifecycleRuntimeServices>();
  yield* clerk.configure({
    relaunch: (reason, execPath, reportFailure) =>
      lifecycle
        .relaunch(reason, { execPath, reportFailure })
        .pipe(Effect.provideContext(lifecycleContext)),
    awaitLanguageReady: Deferred.await(languageReady),
  });
  // SCIENT-FORK:START — opened files, including those captured since module load.
  yield* installConversationFileOpening;
  // SCIENT-FORK:END

  yield* electronApp.whenReady.pipe(
    Effect.withSpan("desktop.electron.whenReady"),
    Effect.catchCause((cause) => fatalStartupCause("whenReady", cause)),
  );
  yield* logStartupInfo("app ready");
  // SCIENT-FORK: local Windows startup trace.
  yield* windowsStartup.mark("electron-ready");
  if (environment.platform === "linux") {
    const selectedBackend = yield* safeStorage.selectedStorageBackend;
    yield* logStartupInfo("safe storage ready", {
      backend: Option.getOrElse(selectedBackend, () => "unknown"),
    });
  }
  yield* appIdentity.configure;
  // SCIENT-FORK:START — coordinate active update sessions before starting backend or opening windows.
  const coordinator = yield* Effect.serviceOption(
    DesktopUpdateCoordinator.DesktopUpdateCoordinator,
  );
  const replayContext = yield* Effect.context<
    DesktopWebLinks.DesktopWebLinks | DesktopWindow.DesktopWindow
  >();
  const replayQueuedActivations = Effect.fn("desktop.app.replayQueuedActivations")(function* (
    queued: ReadonlyArray<PendingUpdateActivation>,
  ) {
    if (queued.length === 0) return;
    const webLinks = yield* DesktopWebLinks.DesktopWebLinks;
    const desktopWindow = yield* DesktopWindow.DesktopWindow;
    let wantsActivate = false;
    for (const item of queued) {
      if (item.kind === "open-url" && item.value) {
        yield* webLinks.receive(item.value).pipe(Effect.ignore);
        wantsActivate = true;
      } else if (item.kind === "open-file" && item.value) {
        if (item.value.toLowerCase().endsWith(".scic")) {
          // Route `.scic` conversation archives through the real conversation review/import flow.
          enqueueOpenedConversationFile(item.value);
        } else {
          yield* webLinks.receive(NodeURL.pathToFileURL(item.value).href).pipe(Effect.ignore);
        }
        wantsActivate = true;
      } else if (item.kind === "activate") {
        wantsActivate = true;
      }
    }
    if (wantsActivate) {
      yield* desktopWindow.activate.pipe(Effect.ignore);
    }
  });
  let adoptedWindowlessQuietRelaunch = false;
  if (Option.isSome(coordinator)) {
    const coord = coordinator.value;
    yield* coord.registerPowerListeners;
    if (coord.registerCancelReplay) {
      yield* coord.registerCancelReplay((activations) =>
        replayQueuedActivations(activations).pipe(Effect.provide(replayContext)),
      );
    }
    // Divert `.scic` opens during an active install into the session so they replay on target.
    const appContext = yield* Effect.context<never>();
    setConversationFileUpdateInterceptor((filePath) => {
      if (!Effect.runSyncWith(appContext)(coord.hasOutgoingSession)) return false;
      void Effect.runPromiseWith(appContext)(
        coord
          .recordActivation(
            { kind: "open-file", value: filePath, source: "open-file" },
            { revealProgress: true },
          )
          .pipe(Effect.ignore),
      );
      return true;
    });
    yield* Effect.addFinalizer(() => Effect.sync(() => setConversationFileUpdateInterceptor(null)));
    const launchArgs = yield* HostProcess.Arguments;
    const schemePrefix = `${ElectronProtocol.getDesktopScheme(environment.isDevelopment)}://`;
    const initialActivations: Array<Omit<PendingUpdateActivation, "receivedAt">> = [];
    for (const arg of launchArgs.slice(1)) {
      if (arg.toLowerCase().startsWith(schemePrefix)) {
        initialActivations.push({ kind: "open-url", value: arg, source: "launch-argv" });
      } else if (!arg.startsWith("-") && arg.toLowerCase().endsWith(".scic")) {
        initialActivations.push({ kind: "open-file", value: arg, source: "launch-argv" });
      }
    }
    const coordination = yield* coord.coordinateLaunch(initialActivations);
    if (coordination.action === "wait-and-exit") {
      yield* electronApp.exit(0);
      return;
    }
    const desktopWindow = yield* DesktopWindow.DesktopWindow;
    if (coordination.adoptedSession !== null) {
      const quietMode = yield* coord.quietRelaunchMode;
      if (quietMode !== null) {
        adoptedWindowlessQuietRelaunch = quietMode === "windowless";
        yield* desktopWindow.setQuietRelaunchMode(quietMode);
      }
      yield* coord.updateStage("starting-backend");
    } else if (launchArgs.includes("--scient-quiet-relaunch")) {
      yield* desktopWindow.setQuietRelaunchMode("unfocused-background");
    }
  }
  // SCIENT-FORK:END
  // Sets canInstallUpdates, which the backend bootstrap payload reads.
  yield* updates.configure;
  // SCIENT-FORK:START — start throttled reversible background staging only after warmup settles
  // (or after a short ceiling on windowless tray launches) so it never competes with startup.
  const backgroundPrep = yield* Effect.serviceOption(
    BackgroundUpdatePreparation.BackgroundUpdatePreparation,
  );
  if (Option.isSome(backgroundPrep)) {
    yield* windowsStartup.awaitWarmup.pipe(
      Effect.timeoutOption("5 seconds"),
      Effect.andThen(backgroundPrep.value.start),
      Effect.forkScoped,
    );
  }
  // SCIENT-FORK:END
  // SCIENT-FORK:START — before the backend starts nothing runs and no window holds work, so an
  // update an earlier run downloaded installs here. A shutdown requested meanwhile ends startup.
  if (!(yield* installAtLaunch)) return;
  // SCIENT-FORK:END
  yield* DesktopRemoteUpdates.listen;
  yield* DesktopStartupRecovery.listen;
  // Resolve the saved frontend alongside the backend so the first window usually loads it.
  const frontendStarted = yield* Effect.forkScoped(
    (yield* DesktopCustomFrontend.DesktopCustomFrontend).start,
    { startImmediately: true },
  );
  const backendStarted = yield* startLocalBackend.pipe(
    Effect.catchCause((cause) => fatalStartupCause("bootstrap", cause)),
  );
  yield* previewPasskeys.configure;
  yield* Fiber.join(frontendStarted);
  yield* applicationMenu.configure.pipe(
    Effect.ensuring(Deferred.succeed(languageReady, undefined)),
  );
  // Portal identity is prepared pre-ready; MIME helpers must not gate the backend or window.
  yield* linuxUrlHandler.register.pipe(Effect.forkScoped);
  yield* bootstrap(backendStarted).pipe(
    Effect.catchCause((cause) => fatalStartupCause("bootstrap", cause)),
  );
  // SCIENT-FORK:START — complete windowless quiet update health & replay queued activations.
  if (Option.isSome(coordinator)) {
    if (adoptedWindowlessQuietRelaunch && Option.isSome(backgroundPrep)) {
      yield* Effect.forkDetach(backgroundPrep.value.confirmRunningVersionHealthy);
    }
    const queued = yield* coordinator.value.drainPendingActivations;
    yield* replayQueuedActivations(queued);
  }
  // SCIENT-FORK:END
}).pipe(Effect.withSpan("desktop.startup"));

const scopedProgram = Effect.scoped(
  Effect.gen(function* () {
    const runId = yield* makeDesktopRunId;
    yield* Effect.annotateLogsScoped({ scope: "desktop", runId });
    yield* Effect.annotateCurrentSpan({ scope: "desktop", runId });

    const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
    const shutdown = yield* DesktopShutdown.DesktopShutdown;
    const rendererHistory = yield* DesktopRendererHistory.DesktopRendererHistory;
    const serverExposure = yield* DesktopServerExposure.DesktopServerExposure;

    yield* Effect.addFinalizer(() =>
      // Quit can outrun layer finalizers; stop pooled backends here so they receive SIGTERM before OS teardown.
      stopAllPoolInstances().pipe(
        Effect.andThen(serverExposure.disableRetiredTailscaleServe),
        Effect.ensuring(rendererHistory.shutdown),
        Effect.ensuring(shutdown.markComplete),
        Effect.withSpan("desktop.app.shutdown"),
      ),
    );

    yield* startup;
    // Until here a signal interrupts startup, which could not observe a shutdown request.
    yield* lifecycle.takeOverSignals;
    yield* shutdown.awaitRequest;
  }),
);

export const program = scopedProgram.pipe(Effect.withSpan("desktop.app"));
