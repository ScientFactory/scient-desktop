import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Config from "effect/Config";
import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as FileSystem from "effect/FileSystem";
import * as PlatformError from "effect/PlatformError";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopNetworkCost from "../app/DesktopNetworkCost.ts";
import * as ElectronPowerMonitor from "../electron/ElectronPowerMonitor.ts";
import * as ElectronUpdater from "../electron/ElectronUpdater.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
// SCIENT-FORK: distinguish update snapshots from automatic restart notices.
import { UPDATE_STATE_CHANNEL } from "../ipc/channels.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopSshEnvironment from "../ssh/DesktopSshEnvironment.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as DesktopRestartTiming from "../app/DesktopRestartTiming.ts";
import * as DesktopUpdateSave from "../app/DesktopUpdateSave.ts";
import * as DesktopUpdatePolicy from "./DesktopUpdatePolicy.ts";
import * as DesktopUpdates from "./DesktopUpdates.ts";

export const flushCallbacks = Effect.yieldNow;

export interface UpdatesHarnessOptions {
  readonly checkForUpdates?: Effect.Effect<
    void,
    ElectronUpdater.ElectronUpdaterCheckForUpdatesError
  >;
  readonly beforeSetUpdateChannel?: Effect.Effect<void>;
  readonly setUpdateChannelError?: DesktopAppSettings.DesktopSettingsWriteError;
  readonly setDisableDifferentialDownload?: Effect.Effect<void>;
  readonly downloadUpdate?: Effect.Effect<void, ElectronUpdater.ElectronUpdaterDownloadUpdateError>;
  readonly prepareUpdate?: (
    expectedVersion: string,
  ) => Effect.Effect<void, ElectronUpdater.ElectronUpdaterPrepareUpdateError>;
  readonly readyNativeVersion?: Effect.Effect<string | null>;
  readonly authorizedNativeVersion?: Effect.Effect<string | null>;
  readonly saveBeforeInstall?: Effect.Effect<boolean>;
  readonly lockBeforeInstall?: Effect.Effect<boolean>;
  readonly releaseAfterInstallFailure?: Effect.Effect<void>;
  readonly prepareInstall?: Effect.Effect<void, ElectronUpdater.ElectronUpdaterQuitAndInstallError>;
  readonly quitAndInstall?: Effect.Effect<void, ElectronUpdater.ElectronUpdaterQuitAndInstallError>;
  readonly stopBackend?: Effect.Effect<void>;
  readonly startBackend?: Effect.Effect<void>;
  readonly backendDesiredRunning?: boolean;
  readonly backendInstances?: ReadonlyArray<DesktopBackendPool.DesktopBackendInstance>;
  readonly env?: Record<string, string | undefined>;
  readonly platform?: NodeJS.Platform;
  readonly packageType?: string | undefined;
  readonly appUpdateYml?: string;
  /** Whether `dpkg --search` finds the running executable. */
  readonly dpkgSearchFinds?: boolean;
  /** dpkg's file list for the scient-next package. /opt links to /srv/opt, where the app runs. */
  readonly dpkgFileList?: string;
  readonly extractedAppImage?: boolean;
  // SCIENT-FORK: slow window delivery and synthetic idle activity.
  readonly beforeBroadcast?: (state: DesktopUpdateState) => Effect.Effect<void>;
  readonly idleSeconds?: () => number;
  readonly idleState?: () => ElectronPowerMonitor.ElectronIdleState;
  readonly installRecord?: string | undefined;
  // SCIENT-FORK:START — an update an earlier run finished downloading; a slow or failing disk.
  readonly readyRecord?: string | undefined;
  readonly beforeReadyRecordWrite?: Effect.Effect<void, PlatformError.PlatformError>;
  readonly renameReadyRecord?: Effect.Effect<void, PlatformError.PlatformError>;
  // SCIENT-FORK:END
  readonly policy?: DesktopUpdatePolicy.UpdatePolicy;
  readonly appVersion?: string;
  /** Starts from in-memory settings with this track saved, as after a restart. */
  readonly savedChannel?: DesktopAppSettings.DesktopSettings["updateChannel"];
  /** Adds a WSL backend beside the primary, as on a Windows host with WSL enabled. */
  readonly wslBackend?: boolean;
  readonly metered?: boolean;
}

export function makeHarness(options: UpdatesHarnessOptions = {}): {
  readonly layer: Layer.Layer<
    | DesktopAppSettings.DesktopAppSettings
    | DesktopBackendPool.DesktopBackendPool
    | DesktopEnvironment.DesktopEnvironment
    | DesktopState.DesktopState
    | DesktopUpdates.DesktopUpdates
    // SCIENT-FORK: idle activity.
    | ElectronPowerMonitor.ElectronPowerMonitor
    | ElectronUpdater.ElectronUpdater
    | ElectronWindow.ElectronWindow
    | NodeServices.NodeServices,
    Config.ConfigError,
    never
  >;
  readonly checkCount: () => number;
  // SCIENT-FORK: verify the native relaunch flag.
  readonly relaunches: boolean[];
  readonly quitAndInstalls: () => number;
  readonly installSteps: string[];
  readonly updateRestartMarkers: Set<string>;
  readonly updateInProgressMarker: () => string | undefined;
  readonly installRecords: Map<string, string>;
  readonly files: Map<string, string>;
  readonly deletedFiles: Set<string>;
  readonly previousInstallRecord: () => string | undefined;
  // SCIENT-FORK:START — the ready update the app recorded, as the next launch reads it, and the
  // temporary files its writes left behind.
  readonly readyRecord: () => string | undefined;
  readonly readyRecordTemps: () => number;
  // SCIENT-FORK:END
  readonly downloadCount: () => number;
  readonly feedUrls: () => ElectronUpdater.ElectronUpdaterFeedUrl[];
  readonly fullChangelog: () => boolean;
  readonly checkAllowedDowngrade: boolean[];
  readonly allowDowngrade: () => boolean;
  readonly listenerCount: () => number;
  readonly sentStates: DesktopUpdateState[];
  readonly emit: (eventName: string, payload?: unknown) => void;
} {
  let checkCount = 0;
  // SCIENT-FORK: verify the native relaunch flag.
  const relaunches: boolean[] = [];
  let quitAndInstallCount = 0;
  let downloadCount = 0;
  let allowDowngrade = false;
  const checkAllowedDowngrade: boolean[] = [];
  let fullChangelog = false;
  const feedUrls: ElectronUpdater.ElectronUpdaterFeedUrl[] = [];
  const listeners = new Map<string, Set<(...args: readonly unknown[]) => void>>();
  const sentStates: DesktopUpdateState[] = [];
  const installSteps: string[] = [];

  const addListener = (eventName: string, listener: (...args: readonly unknown[]) => void) => {
    const eventListeners = listeners.get(eventName) ?? new Set();
    eventListeners.add(listener);
    listeners.set(eventName, eventListeners);
  };

  const removeListener = (eventName: string, listener: (...args: readonly unknown[]) => void) => {
    const eventListeners = listeners.get(eventName);
    if (!eventListeners) {
      return;
    }
    eventListeners.delete(listener);
    if (eventListeners.size === 0) {
      listeners.delete(eventName);
    }
  };

  const layerUpdater = Layer.succeed(ElectronUpdater.ElectronUpdater, {
    setFeedURL: (options) =>
      Effect.sync(() => {
        feedUrls.push(options);
      }),
    setAutoDownload: () => Effect.void,
    setAutoInstallOnAppQuit: () => Effect.void,
    setChannel: () =>
      Effect.sync(() => {
        allowDowngrade = true;
      }),
    setAllowPrerelease: () => Effect.void,
    allowDowngrade: Effect.sync(() => allowDowngrade),
    setAllowDowngrade: (value) =>
      Effect.sync(() => {
        allowDowngrade = value;
      }),
    setFullChangelog: (value) =>
      Effect.sync(() => {
        fullChangelog = value;
      }),
    setDisableDifferentialDownload: () => options.setDisableDifferentialDownload ?? Effect.void,
    checkForUpdates: () =>
      Effect.sync(() => {
        checkCount += 1;
        checkAllowedDowngrade.push(allowDowngrade);
      }).pipe(Effect.andThen(options.checkForUpdates ?? Effect.void)),
    downloadUpdate: Effect.sync(() => {
      downloadCount += 1;
    }).pipe(Effect.andThen(options.downloadUpdate ?? Effect.void)),
    prepareUpdate: (version) => options.prepareUpdate?.(version) ?? Effect.void,
    readyNativeVersion: options.readyNativeVersion ?? Effect.succeed(null),
    authorizedNativeVersion: options.authorizedNativeVersion ?? Effect.succeed(null),
    prepareInstall: options.prepareInstall ?? Effect.void,
    // SCIENT-FORK:START — verify the native relaunch flag.
    quitAndInstall: ({ isForceRunAfter }) =>
      Effect.sync(() => {
        relaunches.push(isForceRunAfter);
        // SCIENT-FORK:END
        quitAndInstallCount += 1;
        installSteps.push("quitAndInstall");
      }).pipe(Effect.andThen(options.quitAndInstall ?? Effect.void)),
    on: (eventName, listener) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          addListener(eventName, listener as unknown as (...args: readonly unknown[]) => void);
        }),
        () =>
          Effect.sync(() => {
            removeListener(eventName, listener as unknown as (...args: readonly unknown[]) => void);
          }),
      ).pipe(Effect.asVoid),
  } satisfies ElectronUpdater.ElectronUpdater["Service"]);

  const layerPowerMonitor = Layer.mock(ElectronPowerMonitor.ElectronPowerMonitor, {
    // SCIENT-FORK:START — synthetic idle activity.
    getSystemIdleTime: Effect.sync(() => options.idleSeconds?.() ?? 0),
    getSystemIdleState: (seconds) =>
      Effect.sync(
        () =>
          options.idleState?.() ??
          ((options.idleSeconds?.() ?? 0) >= seconds ? ("idle" as const) : ("active" as const)),
      ),
    // SCIENT-FORK:END
    onSimpleEvent: (eventName, listener) =>
      Effect.acquireRelease(
        Effect.sync(() => addListener(eventName, listener)),
        () => Effect.sync(() => removeListener(eventName, listener)),
      ),
  });

  const layerWindow = Layer.succeed(ElectronWindow.ElectronWindow, {
    create: () => Effect.die("unexpected BrowserWindow creation"),
    main: Effect.succeedNone,
    // SCIENT-FORK:START — several app windows share one desktop process.
    appWindows: Effect.succeed([]),
    // SCIENT-FORK:END
    currentMainOrFirst: Effect.succeedNone,
    focusedMainOrFirst: Effect.succeedNone,
    setMain: () => Effect.void,
    clearMain: () => Effect.void,
    prepareReveal: () => Effect.succeed(false),
    reveal: () => Effect.void,
    // SCIENT-FORK:START — hold one broadcast while a second update arrives.
    sendAll: Effect.fn("updatesTestHarness.sendAll")(function* (channel: string, state: unknown) {
      if (channel !== UPDATE_STATE_CHANNEL) return;
      const snapshot = state as DesktopUpdateState;
      if (options.beforeBroadcast) yield* options.beforeBroadcast(snapshot);
      sentStates.push(snapshot);
    }),
    // SCIENT-FORK:END
    destroyAll: Effect.sync(() => {
      installSteps.push("destroyAll");
    }),
    syncAllAppearance: () => Effect.void,
  } satisfies ElectronWindow.ElectronWindow["Service"]);

  const layerSshEnvironment = Layer.mock(DesktopSshEnvironment.DesktopSshEnvironment, {
    closeAllTunnels: Effect.sync(() => {
      installSteps.push("closeSshTunnels");
    }),
  });

  let backendDesiredRunning = options.backendDesiredRunning ?? true;
  const stubBackendInstance: DesktopBackendPool.DesktopBackendInstance = {
    id: DesktopBackendPool.PRIMARY_INSTANCE_ID,
    label: Effect.succeed("Windows"),
    start: Effect.sync(() => {
      backendDesiredRunning = true;
      installSteps.push("startBackend");
    }).pipe(Effect.andThen(options.startBackend ?? Effect.void)),
    stop: () =>
      Effect.sync(() => {
        backendDesiredRunning = false;
      }).pipe(Effect.andThen(options.stopBackend ?? Effect.void)),
    currentConfig: Effect.succeedNone,
    snapshot: Effect.sync(() => ({
      desiredRunning: backendDesiredRunning,
      ready: false,
      activePid: Option.none(),
      restartAttempt: 0,
      restartScheduled: false,
    })),
    waitForReady: () => Effect.succeed(true),
  };
  const layerBackend = DesktopBackendPool.layerTest(
    options.backendInstances ??
      (options.wslBackend
        ? [
            stubBackendInstance,
            {
              ...stubBackendInstance,
              id: DesktopBackendPool.BackendInstanceId("wsl:Ubuntu"),
              label: Effect.succeed("Ubuntu"),
            },
          ]
        : [stubBackendInstance]),
  );

  const layerEnvironment = DesktopEnvironment.layer({
    dirname: "/repo/apps/desktop/src",
    homeDirectory: `/tmp/t3-desktop-updates-home-${process.pid}`,
    platform: options.platform ?? "darwin",
    processArch: "x64",
    appVersion: options.appVersion ?? "1.2.3",
    appPath: "/repo",
    isPackaged: true,
    resourcesPath: "/missing/resources",
    runningUnderArm64Translation: false,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodePath.layerPosix,
        DesktopConfig.layerTest({
          SCIENT_NEXT_HOME: `/tmp/scient-next-desktop-updates-test-${process.pid}`,
          T3CODE_DESKTOP_MOCK_UPDATES: "true",
          T3CODE_DESKTOP_MOCK_UPDATE_SERVER_PORT: "4141",
          ...options.env,
        }),
      ),
    ),
  );

  let testSettings: DesktopAppSettings.DesktopSettings = {
    ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
    ...(options.savedChannel === undefined
      ? {}
      : { updateChannel: options.savedChannel, updateChannelConfiguredByUser: true }),
  };
  const setUpdateChannelError = options.setUpdateChannelError;
  const layerSettings =
    setUpdateChannelError || options.beforeSetUpdateChannel || options.savedChannel
      ? Layer.succeed(DesktopAppSettings.DesktopAppSettings, {
          get: Effect.sync(() => testSettings),
          getPreferences: Effect.sync(() => testSettings),
          load: Effect.sync(() => testSettings),
          setMainWindowBounds: () => Effect.die("unexpected main window bounds update"),
          applyMainWindowSizeIncrease: () => Effect.die("unexpected window size increase"),
          applyMainWindowNearFullSize: () =>
            Effect.die("unexpected near-full window size increase"),
          setServerExposureMode: () => Effect.die("unexpected server exposure update"),
          setTailscaleServe: () => Effect.die("unexpected Tailscale Serve update"),
          setUpdateChannel: (channel) =>
            setUpdateChannelError
              ? Effect.fail(setUpdateChannelError)
              : (options.beforeSetUpdateChannel ?? Effect.void).pipe(
                  Effect.andThen(
                    Effect.sync(() => {
                      const changed = testSettings.updateChannel !== channel;
                      testSettings = {
                        ...testSettings,
                        updateChannel: channel,
                        updateChannelConfiguredByUser: true,
                      };
                      return { settings: testSettings, changed };
                    }),
                  ),
                ),
          setWslBackendEnabled: () => Effect.die("unexpected WSL backend toggle"),
          setWslDistro: () => Effect.die("unexpected WSL distro change"),
          setCustomFrontend: () => Effect.die("unexpected custom frontend change"),
          setLocalEnvironmentEnabled: () => Effect.die("unexpected local environment toggle"),
          // SCIENT-FORK: Scient background running.
          setAutomaticUpdates: () => Effect.die("unexpected automatic updates toggle"),
          setKeepRunningInBackground: () => Effect.die("unexpected background running toggle"),
          setWslOnly: () => Effect.die("unexpected WSL-only toggle"),
          applyWslWindowsFallback: Effect.die("unexpected WSL Windows fallback"),
          applyWslWindowsFallbackInMemory: Effect.die("unexpected WSL Windows fallback"),
          useWindowsForLaunch: Effect.die("unexpected WSL Windows fallback"),
        } satisfies DesktopAppSettings.DesktopAppSettings["Service"])
      : DesktopAppSettings.layer;

  const updateRestartMarkers = new Set<string>();
  const updateMarkerContents = new Map<string, string>();
  const installRecords = new Map<string, string>();
  const deletedFiles = new Set<string>();
  const packageFiles: Record<string, string | undefined> = {
    "/missing/resources/package-type": options.packageType,
    "/missing/resources/app-update.yml": options.appUpdateYml,
    "/var/lib/dpkg/info/scient-next.list": options.dpkgFileList,
  };
  let previousInstallRecord = options.installRecord;
  const isInstallRecord = (path: string) =>
    path.endsWith(DesktopUpdates.DESKTOP_UPDATE_INSTALL_RECORD_FILE);
  // SCIENT-FORK:START — the ready record persists like a file between runs of one harness.
  let readyRecord = options.readyRecord;
  const isReadyRecord = (path: string) =>
    path.endsWith(DesktopUpdates.DESKTOP_UPDATE_READY_RECORD_FILE);
  // Written whole to a temporary file, then renamed over the record.
  const readyRecordTemps = new Map<string, string>();
  const isReadyRecordTemp = (path: string) =>
    path.endsWith(`${DesktopUpdates.DESKTOP_UPDATE_READY_RECORD_FILE}.tmp`);
  // SCIENT-FORK:END
  const layerFileSystem = FileSystem.layerNoop({
    stat: (path) =>
      path === "/missing/AppRun"
        ? Effect.succeed({
            type: "File",
            uid: Option.some(options.extractedAppImage ? 1000 : 0),
          } as FileSystem.File.Info)
        : Effect.fail(
            PlatformError.systemError({
              module: "FileSystem",
              method: "stat",
              _tag: "NotFound",
              pathOrDescriptor: path,
            }),
          ),
    realPath: (path) => Effect.succeed(path.replace(/^\/opt\//, "/srv/opt/")),
    readFileString: (path) => {
      // SCIENT-FORK:START — the launch install reads its ready record like a marker.
      const marker =
        isReadyRecord(path) && readyRecord !== undefined
          ? readyRecord
          : updateMarkerContents.get(path);
      // SCIENT-FORK:END
      if (marker !== undefined) return Effect.succeed(marker);
      const installRecord = isInstallRecord(path)
        ? (installRecords.get(path) ?? previousInstallRecord)
        : undefined;
      if (installRecord !== undefined) return Effect.succeed(installRecord);
      return packageFiles[path] !== undefined
        ? Effect.succeed(packageFiles[path])
        : Effect.fail(
            PlatformError.systemError({
              module: "FileSystem",
              method: "readFileString",
              _tag: "NotFound",
              pathOrDescriptor: path,
            }),
          );
    },
    exists: (path) => Effect.succeed(!deletedFiles.has(path)),
    makeDirectory: () => Effect.void,
    writeFileString: (path, data) =>
      // SCIENT-FORK:START — the ready record, written after an optional delay or failure.
      (isReadyRecordTemp(path)
        ? (options.beforeReadyRecordWrite ?? Effect.void)
        : Effect.void
      ).pipe(
        Effect.andThen(
          Effect.sync(() => {
            if (isReadyRecordTemp(path)) readyRecordTemps.set(path, data);
            else if (isInstallRecord(path)) installRecords.set(path, data);
            else {
              if (path.endsWith("/desktop-update-restart")) updateRestartMarkers.add(path);
              updateMarkerContents.set(path, data);
            }
          }),
        ),
      ),
    // SCIENT-FORK:END
    rename: (from, to) =>
      // SCIENT-FORK:START — the ready record replaces the file whole, or fails and stays as it was.
      (isReadyRecord(to) ? (options.renameReadyRecord ?? Effect.void) : Effect.void).pipe(
        Effect.andThen(
          Effect.sync(() => {
            const ready = readyRecordTemps.get(from);
            if (ready !== undefined && isReadyRecord(to)) {
              readyRecordTemps.delete(from);
              readyRecord = ready;
              return;
            }
            const contents = updateMarkerContents.get(from);
            if (contents !== undefined) updateMarkerContents.set(to, contents);
            updateMarkerContents.delete(from);
          }),
        ),
      ),
    // SCIENT-FORK:END
    remove: (path) =>
      Effect.sync(() => {
        updateRestartMarkers.delete(path);
        updateMarkerContents.delete(path);
        installRecords.delete(path);
        if (isInstallRecord(path)) previousInstallRecord = undefined;
        // SCIENT-FORK: the ready record and its temporary file.
        if (isReadyRecord(path)) readyRecord = undefined;
        readyRecordTemps.delete(path);
      }),
  });

  const layer = DesktopUpdates.layer.pipe(
    Layer.provide(DesktopRestartTiming.layer),
    Layer.provide(
      Layer.mock(DesktopUpdateSave.DesktopUpdateSave, {
        prepare: options.saveBeforeInstall ?? Effect.succeed(true),
        prepareForRestart:
          options.lockBeforeInstall ?? options.saveBeforeInstall ?? Effect.succeed(true),
        release: options.releaseAfterInstallFailure ?? Effect.void,
      }),
    ),
    Layer.provide(
      Layer.mock(ChildProcessSpawner.ChildProcessSpawner, {
        exitCode: () =>
          Effect.succeed(ChildProcessSpawner.ExitCode(options.dpkgSearchFinds ? 0 : 1)),
      }),
    ),
    Layer.provide(Layer.succeed(HostProcess.UserId, 1000)),
    Layer.provide(Layer.succeed(HostProcess.ExecutablePath, "/srv/opt/Scient/scient")),
    Layer.provide(layerFileSystem),
    Layer.provide(DesktopUpdatePolicy.layerTest(options.policy)),
    Layer.provide(
      Layer.succeed(DesktopNetworkCost.DesktopNetworkCost, {
        isMetered: Effect.fn("DesktopNetworkCost.isMetered")(function* () {
          return yield* Effect.succeed(options.metered === true);
        }),
      }),
    ),
    Layer.provideMerge(layerUpdater),
    Layer.provideMerge(layerPowerMonitor),
    Layer.provideMerge(layerWindow),
    Layer.provideMerge(layerBackend),
    Layer.provideMerge(layerSshEnvironment),
    Layer.provideMerge(DesktopState.layer),
    Layer.provideMerge(layerSettings),
    Layer.provideMerge(
      DesktopConfig.layerTest({
        SCIENT_NEXT_HOME: `/tmp/scient-next-desktop-updates-test-${process.pid}`,
        T3CODE_DESKTOP_MOCK_UPDATES: "true",
        T3CODE_DESKTOP_MOCK_UPDATE_SERVER_PORT: "4141",
        ...options.env,
      }),
    ),
    Layer.provideMerge(layerEnvironment),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

  return {
    layer,
    checkCount: () => checkCount,
    // SCIENT-FORK: verify the native relaunch flag.
    relaunches,
    quitAndInstalls: () => quitAndInstallCount,
    installSteps,
    updateRestartMarkers,
    updateInProgressMarker: () =>
      [...updateMarkerContents].find(([path]) => path.endsWith("/desktop-update-in-progress"))?.[1],
    installRecords,
    /** Contents of the other files the updater reads and writes. */
    files: updateMarkerContents,
    /** Paths removed behind the app's back, as by a cache cleaner. */
    deletedFiles,
    previousInstallRecord: () => previousInstallRecord,
    // SCIENT-FORK:START — the ready record.
    readyRecord: () => readyRecord,
    readyRecordTemps: () => readyRecordTemps.size,
    // SCIENT-FORK:END
    downloadCount: () => downloadCount,
    feedUrls: (): ElectronUpdater.ElectronUpdaterFeedUrl[] => feedUrls,
    fullChangelog: () => fullChangelog,
    /** Whether each feed check could offer an older release, and the flag now. */
    checkAllowedDowngrade,
    allowDowngrade: () => allowDowngrade,
    listenerCount: () =>
      Array.from(listeners.values()).reduce(
        (total, eventListeners) => total + eventListeners.size,
        0,
      ),
    sentStates,
    emit: (eventName: string, payload?: unknown) => {
      for (const listener of listeners.get(eventName) ?? []) {
        listener(payload);
      }
    },
  };
}
