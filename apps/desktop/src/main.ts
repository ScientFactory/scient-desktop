import * as MacPermissions from "./permissions/MacPermissions.ts";
import { handleStdioError } from "./app/stdioErrors.ts";

for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (error) => handleStdioError(error, stream.fd));
}

import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Version output must flush before Electron exits, without acquiring the runtime.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as Electron from "electron";

import * as NetService from "@t3tools/shared/Net";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { WindowsPathRegistry, makeWindowsPathReader } from "@t3tools/shared/shell";

import * as DesktopIpc from "./ipc/DesktopIpc.ts";
// SCIENT-FORK:START — keep the computer awake while threads work.
import * as DesktopKeepAwake from "./scient/keepAwake/DesktopKeepAwake.ts";
import * as BrowserDownloads from "./scient/browser/BrowserDownloads.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — Scient keeps running in the background.
import * as DesktopBackgroundFacts from "./scient/backgroundRunning/DesktopBackgroundFacts.ts";
import * as DesktopBackgroundDefault from "./scient/backgroundRunning/DesktopBackgroundDefault.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — feedback reports to the Scient team.
import * as DesktopFeedback from "./scient/feedback/DesktopFeedback.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — the update facts journal the updater writes and the telemetry pipe delivers.
import * as DesktopUpdateFacts from "./scient/updateOutcomes/DesktopUpdateFacts.ts";
import * as DesktopUpdateFactsHttpDelivery from "./scient/updateOutcomes/DesktopUpdateFactsHttpDelivery.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — startup and install timing, reported through the update facts journal.
import * as DesktopInstallTiming from "./scient/installTiming/DesktopInstallTiming.ts";
import * as DesktopStartupTiming from "./scient/startupTiming/DesktopStartupTiming.ts";
import * as ScientActivityTracker from "./scient/automaticUpdates/activityTracker.ts";
import * as DesktopUpdateCoordinator from "./scient/updateCoordination/DesktopUpdateCoordinator.ts";
import * as BackgroundUpdatePreparation from "./scient/updatePreparation/BackgroundUpdatePreparation.ts";
// SCIENT-FORK:END
import * as ElectronApp from "./electron/ElectronApp.ts";
import * as ElectronDialog from "./electron/ElectronDialog.ts";
import * as ElectronMenu from "./electron/ElectronMenu.ts";
import * as ElectronNotification from "./electron/ElectronNotification.ts";
import * as ElectronPowerMonitor from "./electron/ElectronPowerMonitor.ts";
import * as ElectronProtocol from "./electron/ElectronProtocol.ts";
import * as ElectronSafeStorage from "./electron/ElectronSafeStorage.ts";
import * as ElectronShell from "./electron/ElectronShell.ts";
import * as ElectronTheme from "./electron/ElectronTheme.ts";
import * as ElectronUpdater from "./electron/ElectronUpdater.ts";
import * as ElectronWindow from "./electron/ElectronWindow.ts";
import * as DesktopApp from "./app/DesktopApp.ts";
import * as DesktopAppActivation from "./app/DesktopAppActivation.ts";
import * as DesktopWebLinks from "./app/DesktopWebLinks.ts";
// SCIENT-FORK:START — consented update restarts: save barriers and restart receipts.
import * as DesktopRestartTiming from "./app/DesktopRestartTiming.ts";
import * as DesktopUpdateSave from "./app/DesktopUpdateSave.ts";
// SCIENT-FORK:END
import * as DesktopThreadNotifications from "./app/DesktopThreadNotifications.ts";
import * as DesktopAppIdentity from "./app/DesktopAppIdentity.ts";
import * as DesktopConnectionCatalogStore from "./app/DesktopConnectionCatalogStore.ts";
import * as DesktopClerk from "./app/DesktopClerk.ts";
import * as DesktopCustomFrontend from "./app/DesktopCustomFrontend.ts";
import * as DesktopCliCommand from "./app/DesktopCliCommand.ts";
import * as DesktopApplicationMenu from "./window/DesktopApplicationMenu.ts";
import * as DesktopAssets from "./app/DesktopAssets.ts";
import * as DesktopClockFormat from "./app/DesktopClockFormat.ts";
import * as DesktopNetworkCost from "./app/DesktopNetworkCost.ts";
import * as DesktopPrimaryPaste from "./app/DesktopPrimaryPaste.ts";
import * as DesktopBackendConfiguration from "./backend/DesktopBackendConfiguration.ts";
import * as DesktopBackendPool from "./backend/DesktopBackendPool.ts";
import * as DesktopLocalEnvironmentAuth from "./backend/DesktopLocalEnvironmentAuth.ts";
import * as DesktopNetworkInterfaces from "./backend/DesktopNetworkInterfaces.ts";
import * as DesktopEnvironment from "./app/DesktopEnvironment.ts";
import * as DesktopManagedPolicy from "./app/DesktopManagedPolicy.ts";
import * as DesktopLifecycle from "./app/DesktopLifecycle.ts";
import * as DesktopLinuxUrlHandler from "./app/DesktopLinuxUrlHandler.ts";
import * as DesktopShutdown from "./app/DesktopShutdown.ts";
import * as DesktopObservability from "./app/DesktopObservability.ts";
import * as DesktopServerExposure from "./backend/DesktopServerExposure.ts";
import * as DesktopClientSettings from "./settings/DesktopClientSettings.ts";
import * as DesktopSavedEnvironments from "./settings/DesktopSavedEnvironments.ts";
import * as DesktopSnapShot from "./snapShot/DesktopSnapShot.ts";
import * as DesktopAppSettings from "./settings/DesktopAppSettings.ts";
import * as DesktopPreReadyFileSystem from "./app/DesktopPreReadyFileSystem.ts";
import * as DesktopPreReadyPlatform from "./app/DesktopPreReadyPlatform.ts";
import * as DesktopShellEnvironment from "./shell/DesktopShellEnvironment.ts";
import * as DesktopSshEnvironment from "./ssh/DesktopSshEnvironment.ts";
import * as DesktopSshPasswordPrompts from "./ssh/DesktopSshPasswordPrompts.ts";
import * as DesktopState from "./app/DesktopState.ts";
import * as DesktopLowPowerMode from "./telemetry/DesktopLowPowerMode.ts";
import * as DesktopTelemetryPublisher from "./telemetry/DesktopTelemetryPublisher.ts";
import * as DesktopRendererHistory from "./telemetry/DesktopRendererHistory.ts";
import * as DesktopUpdatePolicy from "./updates/DesktopUpdatePolicy.ts";
import * as DesktopUpdates from "./updates/DesktopUpdates.ts";
import * as BrowserImport from "./preview/BrowserImport/BrowserImport.ts";
import * as LinuxBrowserSecret from "./preview/BrowserImport/LinuxBrowserSecret.ts";
import * as AppleSpeech from "./speech/AppleSpeech.ts";
import * as BrowserSession from "./preview/BrowserSession.ts";
import * as DesktopBrowserHost from "./preview/DesktopBrowserHost.ts";
import * as LoopbackTunnel from "./preview/LoopbackTunnel.ts";
import * as PreviewManager from "./preview/Manager.ts";
import * as PreviewPasskeys from "./preview/Passkeys.ts";
import * as DesktopTray from "./window/DesktopTray.ts";
import * as DesktopWindow from "./window/DesktopWindow.ts";
import * as DesktopWslBackend from "./wsl/DesktopWslBackend.ts";
import * as DesktopWslEnvironment from "./wsl/DesktopWslEnvironment.ts";
import * as DesktopWslServerTree from "./wsl/DesktopWslServerTree.ts";
import { SCIENT_DESKTOP_IDENTITY } from "@t3tools/shared/scientDesktopIdentity";
import {
  installApprovedConversationFileHandoff,
  prepareConversationFileOpening,
} from "./scient/conversationImport/openedConversationFiles.ts";
import {
  isColdDevelopmentBootstrap,
  installSupervisedDevelopmentHandoff,
  yieldColdDevelopmentAppOrShowError,
  type ApprovedColdFile,
} from "./scient/conversationImport/coldDevelopmentHandoff.ts";

// The candidate's safety envelope is fail-closed even when launched directly
// from a packaged Electron bundle rather than through a dev helper. Do not
// allow an ambient false value to re-enable telemetry or updater behavior.
process.env.SCIENT_NEXT_SAFETY_ENVELOPE = SCIENT_DESKTOP_IDENTITY.safetyEnvelopeMarker;

if (process.argv.includes("--version")) {
  try {
    NodeFS.writeSync(process.stdout.fd, `${Electron.app.getVersion()}\n`);
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "EPIPE") throw error;
  }
  Electron.app.exit(0);
}

const layerDesktopEnvironment = Layer.unwrap(
  Effect.gen(function* () {
    const metadata = yield* Effect.service(ElectronApp.ElectronApp).pipe(
      Effect.flatMap((app) => app.metadata),
    );
    const platform = yield* HostProcess.Platform;
    const processArch = yield* HostProcess.Architecture;
    const env = yield* HostProcess.Environment;
    return DesktopEnvironment.layer({
      dirname: __dirname,
      homeDirectory: NodeOS.homedir(),
      platform,
      processArch,
      ...metadata,
      // The Finder-facing dev bundle contains a tiny bootstrap app, while the
      // real desktop main bundle still lives in this worktree.
      ...(env.SCIENT_DEV_BOOTSTRAP === "1" ? { appPath: __dirname, isPackaged: false } : {}),
    });
  }),
);

const layerDesktopSshEnvironment = Layer.unwrap(
  Effect.gen(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const env = yield* HostProcess.Environment;
    return DesktopSshEnvironment.layer({
      // Per connect: the login shell's environment is installed after this layer is built.
      resolveCliRunner: Effect.sync(() =>
        DesktopSshEnvironment.resolveDesktopSshCliRunner(environment, env),
      ),
      resolveLauncherId: yield* Effect.cached(
        DesktopSshEnvironment.readOrCreateLauncherId(
          environment.path.join(environment.stateDir, "ssh-launcher-id"),
        ).pipe(
          Effect.provide(
            yield* Effect.context<FileSystem.FileSystem | SecureRandom.SecureRandom>(),
          ),
        ),
      ),
    });
  }),
);

const layerElectron = Layer.mergeAll(
  ElectronApp.layer,
  ElectronDialog.layer,
  ElectronMenu.layer,
  ElectronNotification.layer,
  ElectronPowerMonitor.layer,
  ElectronProtocol.layer,
  ElectronSafeStorage.layer,
  ElectronShell.layer,
  ElectronTheme.layer,
  ElectronUpdater.layer,
  ElectronWindow.layer,
  DesktopIpc.layer(Electron.ipcMain).pipe(Layer.provide(ElectronWindow.layer)),
);

const layerDesktopFoundation = Layer.mergeAll(
  MacPermissions.layer,
  DesktopManagedPolicy.layer,
  DesktopState.layer,
  DesktopShutdown.layer,
  DesktopAppSettings.layer,
  DesktopClientSettings.layer,
  DesktopConnectionCatalogStore.layer.pipe(Layer.provideMerge(DesktopSavedEnvironments.layer)),
  DesktopAssets.layer,
  DesktopPrimaryPaste.layer,
  // SCIENT-FORK: restart receipts for consented update restarts.
  DesktopRestartTiming.layer,
  DesktopClockFormat.layer,
  // SCIENT-FORK: resolved before startup reads the background running switch.
  DesktopBackgroundDefault.layer,
  DesktopObservability.layer,
  DesktopRendererHistory.layer,
  AppleSpeech.layer,
  // SCIENT-FORK:START — shared across window, updates, lifecycle, background prep, and IPC.
  ScientActivityTracker.layer,
  DesktopUpdateCoordinator.layer,
  // SCIENT-FORK:END
).pipe(Layer.provideMerge(layerDesktopEnvironment));

const layerDesktopSsh = layerDesktopSshEnvironment.pipe(
  Layer.provideMerge(DesktopSshPasswordPrompts.layer()),
);

const layerDesktopServerExposure = DesktopServerExposure.layer.pipe(
  Layer.provideMerge(DesktopNetworkInterfaces.layer),
  Layer.provideMerge(layerDesktopFoundation),
);

const layerDesktopPreview = PreviewManager.layer.pipe(
  // SCIENT-FORK: the manager lists downloads and IPC shows them, from one service.
  Layer.provideMerge(BrowserDownloads.layer),
  Layer.provideMerge(LoopbackTunnel.layer),
  Layer.provideMerge(DesktopBrowserHost.layer),
  // IPC needs both services on the same BrowserSession.
  Layer.provideMerge(BrowserImport.layer.pipe(Layer.provide(LinuxBrowserSecret.layer))),
  Layer.provideMerge(BrowserSession.layer),
  Layer.provideMerge(PreviewPasskeys.layer),
  Layer.provideMerge(layerDesktopFoundation),
);

const layerDesktopShellEnvironment = DesktopShellEnvironment.layer.pipe(
  Layer.provide(
    Layer.succeed(
      WindowsPathRegistry,
      makeWindowsPathReader(() => import("koffi")),
    ),
  ),
);

const layerDesktopWindow = DesktopWindow.layer.pipe(
  // SCIENT-FORK: the window reports corrected macOS window buttons through this journal.
  Layer.provide(DesktopUpdateFacts.layer),
  // SCIENT-FORK: the same journal layer as the updater's, so both share one journal.
  Layer.provideMerge(
    DesktopTelemetryPublisher.layer.pipe(
      Layer.provide(DesktopUpdateFacts.layer),
      Layer.provide(DesktopLowPowerMode.layer),
    ),
  ),
  // SCIENT-FORK:START — startup timing, install timing and background running join that journal,
  // so they follow the same analytics gate.
  Layer.provideMerge(DesktopStartupTiming.layer.pipe(Layer.provide(DesktopUpdateFacts.layer))),
  Layer.provideMerge(DesktopInstallTiming.layer.pipe(Layer.provide(DesktopUpdateFacts.layer))),
  Layer.provideMerge(DesktopBackgroundFacts.layer.pipe(Layer.provide(DesktopUpdateFacts.layer))),
  // SCIENT-FORK:END
  // SCIENT-FORK:START — the startup splash reads WSL availability; the backend pool shares this
  // memoized layer, so availability is probed once.
  Layer.provideMerge(DesktopWslEnvironment.layer),
  // SCIENT-FORK:END
  Layer.provideMerge(layerDesktopShellEnvironment),
  Layer.provideMerge(layerDesktopServerExposure),
  Layer.provideMerge(layerDesktopPreview),
);

const layerDesktopSnapShot = DesktopSnapShot.layer.pipe(
  Layer.provideMerge(layerDesktopWindow),
  Layer.provideMerge(layerDesktopFoundation),
);
const layerDesktopAppActivation = DesktopAppActivation.layer.pipe(
  Layer.provide(layerDesktopWindow),
);

const layerDesktopTray = DesktopTray.layer.pipe(
  Layer.provideMerge(layerDesktopWindow),
  Layer.provideMerge(layerDesktopFoundation),
);

const layerDesktopWslEnvironment = DesktopWslEnvironment.layer.pipe(
  Layer.provide(
    Layer.succeed(
      DesktopWslEnvironment.WslServiceRegistry,
      DesktopWslEnvironment.makeWslServiceRegistryReader(() => import("koffi")),
    ),
  ),
);

const layerDesktopBackend = DesktopBackendPool.layer.pipe(
  // The same layer as the application's, so both share one quit state.
  Layer.provide(DesktopLifecycle.layer),
  Layer.provideMerge(DesktopAppIdentity.layer),
  Layer.provideMerge(DesktopBackendConfiguration.layer),
  Layer.provideMerge(layerDesktopWslEnvironment),
  Layer.provideMerge(DesktopWslServerTree.layer),
  Layer.provideMerge(layerDesktopWindow),
);

const layerDesktopWslBackend = DesktopWslBackend.layer.pipe(
  Layer.provideMerge(layerDesktopBackend),
);

const layerDesktopLocalEnvironmentAuth = DesktopLocalEnvironmentAuth.layer.pipe(
  Layer.provideMerge(layerDesktopBackend),
);

const layerDesktopApplication = Layer.mergeAll(
  // SCIENT-FORK:START — keep the computer awake while threads work.
  DesktopKeepAwake.layer,
  BackgroundUpdatePreparation.layer,
  // SCIENT-FORK:END
  // SCIENT-FORK:START — feedback reports to the Scient team.
  DesktopFeedback.layer,
  // SCIENT-FORK:END
  // SCIENT-FORK: update facts over HTTP for a primary without the telemetry pipes (WSL-only).
  DesktopUpdateFactsHttpDelivery.layer.pipe(Layer.provide(DesktopUpdateFacts.layer)),
  DesktopLifecycle.layer,
  layerDesktopAppActivation,
  DesktopWebLinks.layer,
  DesktopThreadNotifications.layer,
  DesktopApplicationMenu.layer,
  DesktopLinuxUrlHandler.layer,
  DesktopCliCommand.layer.pipe(
    Layer.provide(
      Layer.succeed(
        DesktopCliCommand.WindowsUserPathStore,
        DesktopCliCommand.makeWindowsUserPathStore(() => import("koffi")),
      ),
    ),
  ),
).pipe(
  Layer.provideMerge(DesktopCustomFrontend.layer),
  Layer.provideMerge(layerDesktopSnapShot),
  Layer.provideMerge(layerDesktopTray),
  Layer.provideMerge(
    DesktopUpdates.layer.pipe(
      Layer.provide(DesktopUpdatePolicy.layer),
      // SCIENT-FORK: the same journal layer as the telemetry publisher's.
      Layer.provide(DesktopUpdateFacts.layer),
      Layer.provide(DesktopNetworkCost.layer),
      // The same layer as the foundation's, so the policy is still read once.
      Layer.provide(DesktopManagedPolicy.layer),
    ),
  ),
  // SCIENT-FORK: every window saves before a consented update restart.
  Layer.provideMerge(DesktopUpdateSave.layer.pipe(Layer.provide(layerDesktopWindow))),
  // Updates closes the same tunnels the SSH IPC opens before quitAndInstall.
  Layer.provideMerge(layerDesktopSsh),
  Layer.provideMerge(layerDesktopWslBackend),
  Layer.provideMerge(layerDesktopLocalEnvironmentAuth),
);

// Clerk resolves userData before Electron is ready, so it gets the synchronous FileSystem.
const layerDesktopClerk = DesktopClerk.layer.pipe(
  Layer.provide(DesktopPreReadyFileSystem.layer),
  Layer.provideMerge(ElectronShell.layer),
  Layer.provideMerge(layerDesktopEnvironment),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  Layer.provideMerge(ElectronApp.layer),
);

const layerDesktopApplicationRuntime = layerDesktopApplication.pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  Layer.provideMerge(NodeHttpClient.layerUndici),
  Layer.provideMerge(NetService.layer),
  Layer.provideMerge(layerElectron),
);

// Pre-ready setup and Clerk must not yield before Clerk registers its scheme.
const layerDesktopRuntime = layerDesktopClerk.pipe(
  Layer.flatMap((clerkContext) =>
    Layer.unwrap(
      Effect.gen(function* () {
        const clerk = yield* DesktopClerk.DesktopClerk;
        if (!clerk.isPrimaryInstance) {
          Electron.app.quit();
          return yield* Effect.interrupt;
        }
        const cold = isColdDevelopmentBootstrap();
        const handoffValid = yield* Effect.promise(() =>
          installSupervisedDevelopmentHandoff(installApprovedConversationFileHandoff),
        );
        if (!handoffValid) return yield* Effect.interrupt;
        const accepted: ApprovedColdFile[] = [];
        let unsupportedReadOnly = false;
        const start = yield* Effect.promise(() =>
          prepareConversationFileOpening(
            cold
              ? {
                  deferStartupUntilReviewed: true,
                  collectLaunchEvents: true,
                  onAccepted: (path, identity, readOnly) => {
                    if (readOnly) unsupportedReadOnly = true;
                    else accepted.push({ path, identity, readOnly: false });
                  },
                }
              : undefined,
          ),
        );
        if (!start) {
          Electron.app.quit();
          return yield* Effect.interrupt;
        }
        if (cold) {
          yieldColdDevelopmentAppOrShowError(accepted, unsupportedReadOnly);
          return yield* Effect.interrupt;
        }
        return layerDesktopApplicationRuntime.pipe(
          Layer.provideMerge(Layer.succeedContext(clerkContext)),
          Layer.provide(DesktopPreReadyPlatform.layerWaylandOutputWatch),
        );
      }).pipe(Effect.provide(Layer.succeedContext(clerkContext))),
    ),
  ),
  Layer.provideMerge(DesktopPreReadyPlatform.layer),
);

DesktopApp.program.pipe(Effect.provide(layerDesktopRuntime), NodeRuntime.runMain);
