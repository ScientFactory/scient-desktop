import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { unwrapBracketedIpv6Host } from "@t3tools/shared/Net";

import {
  desktopDir,
  resolveDevProtocolClient,
  resolveElectronLaunchCommand,
} from "./electron-launcher.mjs";
// SCIENT-DEV-APP: runner-only settings must not reach the app or its shells.
import {
  SCIENT_DEV_APP_BACKGROUND_SERVICE_ENV,
  SCIENT_DEV_APP_FAILURE_FILE_ENV,
} from "./dev-app-bundle.mjs";
import {
  createCoalescedRestartScheduler,
  createWatchedFileStamps,
  developmentLauncherIsActive,
  findOwnedDevelopmentProcesses,
  inspectProcessCommand,
  inspectProcesses,
  makeMacDevelopmentAppLaunchCommand,
  readOwnedDevelopmentAppProcess,
  removeDevelopmentLaunchFiles,
  waitForOwnedDevelopmentChildProcess,
  waitForOwnedDevelopmentAppProcess,
  writeDevelopmentProcessPid,
  writeMacLaunchEnvironment,
} from "./dev-app-process.mjs";
import { waitForResources } from "./wait-for-resources.mjs";
import { takeApprovedHandoff, writeApprovedHandoff } from "./dev-cold-handoff.mjs";

const devServerUrl = process.env.VITE_DEV_SERVER_URL?.trim();
if (!devServerUrl) {
  throw new Error("VITE_DEV_SERVER_URL is required for desktop development.");
}

const devServer = new URL(devServerUrl);
const port = Number.parseInt(devServer.port, 10);
if (!Number.isInteger(port) || port <= 0) {
  throw new Error(`VITE_DEV_SERVER_URL must include an explicit port: ${devServerUrl}`);
}

const requiredFiles = [
  "dist-electron/main.cjs",
  "dist-electron/electron/WindowsForegroundFocusWorker.cjs",
  "dist-electron/preload.cjs",
  "dist-electron/conversation-review-preload.cjs",
  "dist-electron/snapShot/GlobalShiftShortcutWorker.cjs",
  "dist-electron/snapShot/RegionSnapShotWorker.cjs",
  "dist-electron/snapShot/SnapShotAccessibilityWorker.cjs",
  "../server/dist/bin.mjs",
];
const watchedDirectories = [
  {
    directory: "dist-electron",
    files: new Set(["main.cjs", "preload.cjs", "conversation-review-preload.cjs"]),
  },
  {
    directory: "dist-electron/electron",
    files: new Set(["WindowsForegroundFocusWorker.cjs"]),
  },
  {
    directory: "dist-electron/snapShot",
    files: new Set([
      "GlobalShiftShortcutWorker.cjs",
      "RegionSnapShotWorker.cjs",
      "SnapShotAccessibilityWorker.cjs",
    ]),
  },
  { directory: "../server/dist", files: new Set(["bin.mjs"]) },
];
const forcedShutdownTimeoutMs = 10_000;
const restartDebounceMs = 120;
const remoteDebuggingPort = process.env.T3CODE_DESKTOP_REMOTE_DEBUGGING_PORT?.trim();
// oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone dev script has no Effect runtime.
const hostPlatform = NodeOS.platform();
const managedByLocalDevApp = process.env.SCIENT_LOCAL_DEV_APP_MANAGED === "1";
const coldApprovedPath = process.env.SCIENT_DEV_COLD_APPROVED_PATH;
// The stable app's receipts live in its management root; SCIENT_NEXT_HOME is
// the reviewed reference's profile there.
const coldStateRoot =
  (process.env.SCIENT_DEV_APP_ROLE === "stable" ? process.env.SCIENT_DEV_STABLE_ROOT : undefined) ??
  process.env.SCIENT_NEXT_HOME ??
  NodePath.resolve(desktopDir, "..", "..", ".scient-next");
const coldRole = process.env.SCIENT_DEV_APP_ROLE === "stable" ? "stable" : "candidate";
const coldFiles = coldApprovedPath
  ? takeApprovedHandoff({
      path: coldApprovedPath,
      stateRoot: coldStateRoot,
      root: NodePath.resolve(desktopDir, "..", ".."),
      role: coldRole,
    })
  : [];
const parentPid = process.ppid;
const parentWatchIntervalMs = 1_000;

NodeChildProcess.execFileSync(
  process.execPath,
  [NodePath.join(desktopDir, "scripts/build-browser-secret.mjs")],
  { stdio: "inherit" },
);
NodeChildProcess.execFileSync(
  process.execPath,
  [NodePath.join(desktopDir, "scripts/build-apple-speech.mjs")],
  { stdio: "inherit" },
);
NodeChildProcess.execFileSync(
  process.execPath,
  [NodePath.join(desktopDir, "scripts/build-mac-modifier-pair.ts")],
  { stdio: "inherit" },
);

await waitForResources({
  baseDir: desktopDir,
  files: requiredFiles,
  tcpHost: unwrapBracketedIpv6Host(devServer.hostname),
  tcpPort: port,
});

const childEnv = { ...process.env };
delete childEnv.ELECTRON_RUN_AS_NODE;
// A build started from a terminal inside the app must neither refuse to sign
// nor report its failure as this runner's. `open` hands its own environment to
// the app, so the managed launch gets the same filtered copy.
delete childEnv[SCIENT_DEV_APP_BACKGROUND_SERVICE_ENV];
delete childEnv[SCIENT_DEV_APP_FAILURE_FILE_ENV];
delete childEnv.SCIENT_DEV_COLD_APPROVED_PATH;
delete childEnv.SCIENT_DEV_FOREGROUND;
const macOpenEnv = { ...process.env };
delete macOpenEnv[SCIENT_DEV_APP_BACKGROUND_SERVICE_ENV];
delete macOpenEnv[SCIENT_DEV_APP_FAILURE_FILE_ENV];
delete macOpenEnv.SCIENT_DEV_COLD_APPROVED_PATH;
delete macOpenEnv.SCIENT_DEV_FOREGROUND;
childEnv.SCIENT_NEXT_SAFETY_ENVELOPE = "true";
childEnv.SCIENT_NEXT_DEV_RUNNER_ACTIVE = "1";
const devProtocolClient = resolveDevProtocolClient();
if (devProtocolClient) {
  childEnv.T3CODE_DESKTOP_APP_USER_MODEL_ID = devProtocolClient.appBundleId;
  childEnv.T3CODE_DESKTOP_PROTOCOL_REGISTRATION_MANAGED = "1";
}
if (managedByLocalDevApp && hostPlatform === "darwin" && !devProtocolClient) {
  throw new Error("The managed macOS development app requires a generated app bundle.");
}

const appPidFilePath =
  process.env.SCIENT_DEV_APP_PID_FILE?.trim() ||
  NodePath.join(
    childEnv.SCIENT_NEXT_HOME ?? NodePath.resolve(desktopDir, "..", "..", ".scient-next"),
    "local-dev-app-runtime",
    "electron.pid",
  );
const launchStateDir = NodePath.dirname(appPidFilePath);
const backendPidFilePath = NodePath.join(launchStateDir, "backend.pid");
const backendEntryPath = NodePath.resolve(desktopDir, "..", "server", "dist", "bin.mjs");
const conversationOpenArgumentsPath = NodePath.join(
  launchStateDir,
  "conversation-open-arguments.bin",
);

function takeConversationOpenArguments() {
  try {
    const data = NodeFS.readFileSync(conversationOpenArgumentsPath);
    NodeFS.rmSync(conversationOpenArgumentsPath);
    return data.toString("utf8").split("\0").filter(Boolean);
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

let pendingConversationOpenArguments = takeConversationOpenArguments();
let pendingColdFiles = coldFiles;

let shuttingDown = false;
// Scient already tracks both LaunchServices and direct launches. Bound retries on
// that owned launcher only, without sweeping another app's processes.
let quickExits = 0;
let retryTimer;
const quickExitWindowMs = 10_000;
const maxQuickExits = 3;
const quickExitBackoffMs = 1_000;
let currentApp = null;
const expectedExits = new WeakSet();
const watchers = [];
let launchSequence = 0;

function cleanupLaunchFiles(app) {
  removeDevelopmentLaunchFiles(app.environmentFilePath);
  if (app.approvedPath) removeDevelopmentLaunchFiles(app.approvedPath);
  const owned = app.electronBinaryPath
    ? readOwnedDevelopmentAppProcess({
        pidFilePath: appPidFilePath,
        electronBinaryPath: app.electronBinaryPath,
      })
    : null;
  if (!owned) removeDevelopmentLaunchFiles(appPidFilePath);
  const ownedBackend = app.backendCommandPrefix
    ? readOwnedDevelopmentAppProcess({
        pidFilePath: backendPidFilePath,
        electronBinaryPath: app.backendCommandPrefix,
      })
    : null;
  if (!ownedBackend) removeDevelopmentLaunchFiles(backendPidFilePath);
}

function signalOwnedProcesses(commandPrefix, signal) {
  if (!commandPrefix) return;
  for (const owned of findOwnedDevelopmentProcesses({ commandPrefix })) {
    try {
      process.kill(owned.pid, signal);
    } catch (error) {
      if (error?.code !== "ESRCH") throw error;
    }
  }
}

function signalCapturedBackend(app, signal) {
  const backend = app.ownedBackend;
  if (!backend || !app.backendCommandPrefix) return;
  const command = inspectProcessCommand(backend.pid);
  if (
    command === null ||
    (command !== app.backendCommandPrefix && !command.startsWith(`${app.backendCommandPrefix} `))
  ) {
    return;
  }
  try {
    process.kill(backend.pid, signal);
  } catch (error) {
    if (error?.code !== "ESRCH") throw error;
  }
}

async function waitForManagedProcessesToExit(app, timeoutMs) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    // One blocking `ps` listing per check answers all four questions.
    const processes = inspectProcesses();
    const inspectAllProcesses = () => processes;
    const inspectCommand = (pid) =>
      processes.find((entry) => entry.pid === pid)?.command.trim() || null;
    const ownedApp = readOwnedDevelopmentAppProcess({
      pidFilePath: appPidFilePath,
      electronBinaryPath: app.electronBinaryPath,
      inspectCommand,
    });
    const ownedBackend = readOwnedDevelopmentAppProcess({
      pidFilePath: backendPidFilePath,
      electronBinaryPath: app.backendCommandPrefix,
      inspectCommand,
    });
    const ownedApps = app.mainCommandPrefix
      ? findOwnedDevelopmentProcesses({
          commandPrefix: app.mainCommandPrefix,
          inspectAllProcesses,
        })
      : [];
    const ownedBackends = app.backendCommandPrefix
      ? findOwnedDevelopmentProcesses({
          commandPrefix: app.backendCommandPrefix,
          inspectAllProcesses,
        })
      : [];
    if (
      !ownedApp &&
      !ownedBackend &&
      ownedApps.length === 0 &&
      ownedBackends.length === 0 &&
      !developmentLauncherIsActive(app.launcher)
    )
      return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return false;
}

async function startApp() {
  if (shuttingDown || currentApp !== null) {
    return;
  }

  const conversationOpenArguments = pendingConversationOpenArguments;
  pendingConversationOpenArguments = [];
  const coldFiles = pendingColdFiles;
  pendingColdFiles = [];
  const approvedPath =
    coldFiles.length > 0
      ? writeApprovedHandoff({
          stateRoot: coldStateRoot,
          root: NodePath.resolve(desktopDir, "..", ".."),
          role: coldRole,
          files: coldFiles,
        })
      : null;
  // A Finder handoff or a file to open is an explicit request for this launch only.
  const quiet =
    coldRole === "candidate" &&
    process.env.SCIENT_DEV_FOREGROUND !== "1" &&
    !(launchSequence === 0 && (process.env.SCIENT_DEV_FOREGROUND === "once" || coldApprovedPath)) &&
    !approvedPath &&
    conversationOpenArguments.length === 0;
  const launchEnv = {
    ...childEnv,
    SCIENT_DEV_QUIET_LAUNCH: quiet ? "1" : "0",
    ...(approvedPath ? { SCIENT_DEV_APPROVED_HANDOFF_PATH: approvedPath } : {}),
  };
  const electronArgs = devProtocolClient ? [`--t3code-dev-root=${desktopDir}`] : [];
  if (remoteDebuggingPort) electronArgs.push(`--remote-debugging-port=${remoteDebuggingPort}`);
  // e.g. --use-mock-keychain, so a test instance never touches the login keychain.
  electronArgs.push(
    ...(process.env.T3CODE_DESKTOP_EXTRA_ELECTRON_ARGS?.trim().split(/\s+/).filter(Boolean) ?? []),
  );
  electronArgs.push(...conversationOpenArguments);
  const launchArgs = devProtocolClient
    ? electronArgs
    : [...electronArgs, `--t3code-dev-root=${desktopDir}`, "dist-electron/main.cjs"];
  launchSequence += 1;
  const environmentFilePath = NodePath.join(
    launchStateDir,
    `electron-environment-${String(process.pid)}-${String(launchSequence)}.json`,
  );
  const managedMacLaunch = managedByLocalDevApp && hostPlatform === "darwin";
  let electronCommand;
  let pidPromise;
  let backendPidPromise = Promise.resolve(null);
  let electronBinaryPath;
  let mainCommandPrefix;
  let backendCommandPrefix;
  if (managedMacLaunch && devProtocolClient) {
    removeDevelopmentLaunchFiles(appPidFilePath, backendPidFilePath, environmentFilePath);
    writeMacLaunchEnvironment(environmentFilePath, launchEnv);
    electronBinaryPath = NodePath.join(
      devProtocolClient.appBundlePath,
      "Contents",
      "MacOS",
      "Electron",
    );
    mainCommandPrefix = `${electronBinaryPath} --t3code-dev-root=${desktopDir}`;
    electronCommand = makeMacDevelopmentAppLaunchCommand({
      appBundlePath: devProtocolClient.appBundlePath,
      args: electronArgs,
      quiet,
      environmentFilePath,
      pidFilePath: appPidFilePath,
    });
    pidPromise = waitForOwnedDevelopmentAppProcess({
      pidFilePath: appPidFilePath,
      electronBinaryPath,
    });
    backendCommandPrefix = `${electronBinaryPath} ${backendEntryPath}`;
    backendPidPromise = pidPromise.then((ownedApp) =>
      waitForOwnedDevelopmentChildProcess({
        parentPid: ownedApp.pid,
        commandPrefix: backendCommandPrefix,
      }).then((ownedBackend) => {
        writeDevelopmentProcessPid(backendPidFilePath, ownedBackend.pid);
        return ownedBackend;
      }),
    );
  } else {
    electronCommand = resolveElectronLaunchCommand(launchArgs);
    removeDevelopmentLaunchFiles(environmentFilePath);
    pidPromise = Promise.resolve(null);
  }
  const launcher = NodeChildProcess.spawn(
    electronCommand.command ?? electronCommand.electronPath,
    electronCommand.args,
    {
      cwd: desktopDir,
      env: managedMacLaunch ? macOpenEnv : launchEnv,
      stdio: "inherit",
    },
  );
  if (!managedMacLaunch && hostPlatform !== "win32" && typeof launcher.pid === "number") {
    backendCommandPrefix = `${electronCommand.electronPath} ${backendEntryPath}`;
    backendPidPromise = waitForOwnedDevelopmentChildProcess({
      parentPid: launcher.pid,
      commandPrefix: backendCommandPrefix,
    });
  }

  const app = {
    launcher,
    managedMacLaunch,
    environmentFilePath,
    approvedPath,
    electronBinaryPath,
    mainCommandPrefix,
    backendCommandPrefix,
    pidPromise,
    backendPidPromise,
    ownedBackend: null,
  };
  currentApp = app;

  if (managedMacLaunch) {
    void pidPromise
      .then((owned) => {
        if (owned) {
          console.log(
            `[desktop-launcher] appPid=${String(owned.pid)} bundle=${devProtocolClient?.appBundlePath ?? "unknown"}`,
          );
        }
      })
      .catch((error) => {
        if (currentApp === app && !shuttingDown) {
          console.error(error instanceof Error ? error.message : String(error));
        }
      });
    void backendPidPromise
      .then((owned) => {
        app.ownedBackend = owned;
        if (owned) console.log(`[desktop-launcher] backendPid=${String(owned.pid)}`);
      })
      .catch((error) => {
        if (currentApp === app && !shuttingDown) {
          console.error(error instanceof Error ? error.message : String(error));
        }
      });
  } else {
    void backendPidPromise
      .then((owned) => {
        app.ownedBackend = owned;
      })
      .catch(() => undefined);
  }

  const startedAt = Date.now();
  let recoveryScheduled = false;
  function recoverLaunch() {
    if (shuttingDown || expectedExits.has(launcher) || recoveryScheduled || currentApp) return;
    recoveryScheduled = true;
    if (Date.now() - startedAt >= quickExitWindowMs) quickExits = 0;
    quickExits += 1;
    if (quickExits >= maxQuickExits) {
      console.error(
        "[dev-electron] Scient (Dev) repeatedly exited during startup. Waiting for a rebuild.",
      );
      return;
    }
    retryTimer = setTimeout(
      () => {
        if (!shuttingDown && !currentApp) restartScheduler.request();
      },
      quickExitBackoffMs * 2 ** (quickExits - 1),
    );
  }
  launcher.once("error", () => {
    cleanupLaunchFiles(app);
    if (currentApp === app) {
      currentApp = null;
    }

    recoverLaunch();
  });

  launcher.once("exit", (code, signal) => {
    if (!app.managedMacLaunch) {
      signalCapturedBackend(app, "SIGTERM");
    }
    cleanupLaunchFiles(app);
    if (currentApp === app) {
      currentApp = null;
    }

    const exitedAbnormally = signal !== null || code !== 0;
    if (exitedAbnormally) recoverLaunch();
  });

  // LaunchServices returns before Electron publishes its identity. Keep the
  // restart scheduler occupied until that launch and its backend are owned,
  // otherwise a second rebuild can stop and replace a still-pending launch.
  if (managedMacLaunch) await Promise.all([pidPromise, backendPidPromise]);
}

async function stopApp() {
  const app = currentApp;
  if (!app) {
    return;
  }

  currentApp = null;
  expectedExits.add(app.launcher);

  if (app.managedMacLaunch && app.electronBinaryPath && app.backendCommandPrefix) {
    await app.pidPromise.catch(() => null);
    signalOwnedProcesses(app.mainCommandPrefix, "SIGTERM");
    signalOwnedProcesses(app.backendCommandPrefix, "SIGTERM");
    if (!(await waitForManagedProcessesToExit(app, forcedShutdownTimeoutMs))) {
      signalOwnedProcesses(app.mainCommandPrefix, "SIGKILL");
      signalOwnedProcesses(app.backendCommandPrefix, "SIGKILL");
      if (developmentLauncherIsActive(app.launcher)) app.launcher.kill("SIGKILL");
      if (!(await waitForManagedProcessesToExit(app, 2_000))) {
        currentApp = app;
        throw new Error("The previous development app has not stopped; refusing a replacement.");
      }
    }
    cleanupLaunchFiles(app);
    return;
  }

  await new Promise((resolve) => {
    let settled = false;

    const finish = () => {
      if (settled) {
        return;
      }

      settled = true;
      resolve();
    };

    app.launcher.once("exit", finish);
    app.launcher.kill("SIGTERM");
    signalCapturedBackend(app, "SIGTERM");

    setTimeout(() => {
      if (settled) {
        return;
      }

      if (developmentLauncherIsActive(app.launcher)) app.launcher.kill("SIGKILL");
      signalCapturedBackend(app, "SIGKILL");
      finish();
    }, forcedShutdownTimeoutMs).unref();
  }).finally(() => cleanupLaunchFiles(app));
}

// SCIENT-FORK:START — restart only for real rewrites; see createWatchedFileStamps.
const watchedFileStamps = createWatchedFileStamps(
  watchedDirectories.flatMap(({ directory, files }) =>
    [...files].map((file) => NodePath.join(desktopDir, directory, file)),
  ),
);
// SCIENT-FORK:END

const restartScheduler = createCoalescedRestartScheduler({
  debounceMs: restartDebounceMs,
  restart: async () => {
    // SCIENT-FORK:START — a running app restarts only when a bundle's bytes changed.
    if (currentApp && !watchedFileStamps.contentChanged()) return;
    // SCIENT-FORK:END
    await stopApp();
    if (!shuttingDown) {
      // SCIENT-FORK:START
      watchedFileStamps.markLaunched();
      // SCIENT-FORK:END
      await startApp();
    }
  },
});

function startWatchers() {
  for (const { directory, files } of watchedDirectories) {
    const watcher = NodeFS.watch(
      NodePath.join(desktopDir, directory),
      { persistent: true },
      (_eventType, filename) => {
        if (typeof filename !== "string" || !files.has(filename)) {
          return;
        }
        // SCIENT-FORK:START
        if (!watchedFileStamps.changed(NodePath.join(desktopDir, directory, filename))) return;
        // SCIENT-FORK:END

        quickExits = 0;
        clearTimeout(retryTimer);
        restartScheduler.request();
      },
    );

    watchers.push(watcher);
  }
}

async function shutdown(exitCode) {
  if (shuttingDown) return;
  shuttingDown = true;
  clearTimeout(retryTimer);

  for (const watcher of watchers) {
    watcher.close();
  }

  // A restart may still be stopping the previous app. stopApp() alone would
  // see no current app and exit before that stop (and its SIGKILL fallback)
  // finished, leaving the app or backend running.
  await restartScheduler.close();
  await stopApp();

  process.exit(exitCode);
}

startWatchers();
restartScheduler.request();

process.once("SIGINT", () => {
  void shutdown(130);
});
process.once("SIGTERM", () => {
  void shutdown(143);
});
process.once("SIGHUP", () => {
  void shutdown(129);
});
// A parent killed without forwarding a signal leaves us reparented (to a subreaper on Linux, not
// necessarily PID 1), and nothing else would ever stop the restart loop. This only notices the
// death of our direct parent, so vite.config.ts launches us without a shell in between. Windows
// never reparents, and reading process.ppid there snapshots the process table.
if (hostPlatform !== "win32") {
  setInterval(() => {
    if (process.ppid !== parentPid) {
      void shutdown(129);
    }
  }, parentWatchIntervalMs).unref();
}
