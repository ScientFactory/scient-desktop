import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export const SCIENT_DEV_APP_ENV_FILE_ENV = "SCIENT_DEV_APP_ENV_FILE";
export const SCIENT_DEV_APP_PID_FILE_ENV = "SCIENT_DEV_APP_PID_FILE";

/**
 * What a candidate is called, from the folder of its worktree. Worktrees that Scient makes hold the
 * repository in a folder of its own name, so theirs is the folder above, without its generated end.
 * The main checkout has no label.
 */
export function resolveDevelopmentAppLabel(root) {
  const managed = /^(.+)-[0-9a-f]{16}$/u.exec(NodePath.basename(NodePath.dirname(root)))?.[1];
  const label = (managed ?? NodePath.basename(root))
    .replace(/^scient-desktop(?:-next)?(?:-|$)/u, "")
    .replace(/-\d{8}$/u, "")
    .trim();
  return label || undefined;
}

export function resolveDevelopmentAppDisplayName(environment, root) {
  if (environment.SCIENT_DEV_APP_ROLE === "stable") return "Scient (Dev) Stable";
  const label = environment.SCIENT_DEV_APP_LABEL?.trim() || resolveDevelopmentAppLabel(root);
  return label ? `Scient (Dev) · ${label}` : "Scient (Dev)";
}

export function writeMacLaunchEnvironment(filePath, environment) {
  NodeFS.writeFileSync(filePath, `${JSON.stringify(environment)}\n`, { flag: "wx", mode: 0o600 });
}

export function makeMacDevelopmentAppLaunchCommand({
  appBundlePath,
  args,
  environmentFilePath,
  pidFilePath,
  quiet = false,
}) {
  return {
    command: "/usr/bin/open",
    args: [
      "-W",
      ...(quiet ? ["-g"] : []),
      "--env",
      `SCIENT_NEXT_DEV_RUNNER_ACTIVE=1`,
      "--env",
      `${SCIENT_DEV_APP_ENV_FILE_ENV}=${environmentFilePath}`,
      "--env",
      `${SCIENT_DEV_APP_PID_FILE_ENV}=${pidFilePath}`,
      appBundlePath,
      "--args",
      ...args,
    ],
  };
}

function readPid(filePath) {
  try {
    const pid = Number.parseInt(NodeFS.readFileSync(filePath, "utf8").trim(), 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

export function writeDevelopmentProcessPid(filePath, pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    throw new Error(`Cannot record invalid development process PID: ${String(pid)}`);
  }
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.tmp-${String(process.pid)}`;
  NodeFS.writeFileSync(temporaryPath, `${String(pid)}\n`, { mode: 0o600 });
  NodeFS.renameSync(temporaryPath, filePath);
}

// The app's name has a "·", which ps escapes unless the locale is UTF-8. Agent shells and
// launchd often have none, and the app would then not be recognised as this checkout's.
// oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone launcher CLI has no Effect runtime.
const UTF8_LOCALE = process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8";
export const PS_OPTIONS = {
  encoding: "utf8",
  env: { ...process.env, LC_ALL: UTF8_LOCALE },
};

export function inspectProcessCommand(pid, { spawnSync = NodeChildProcess.spawnSync } = {}) {
  const result = spawnSync("ps", ["-p", String(pid), "-o", "command="], PS_OPTIONS);
  if (result.status !== 0) return null;
  const command = result.stdout.trim();
  return command.length > 0 ? command : null;
}

export function readOwnedDevelopmentAppProcess({
  pidFilePath,
  electronBinaryPath,
  inspectCommand = inspectProcessCommand,
}) {
  const pid = readPid(pidFilePath);
  if (pid === null) return null;
  const command = inspectCommand(pid);
  if (
    command === null ||
    (command !== electronBinaryPath && !command.startsWith(`${electronBinaryPath} `))
  ) {
    return null;
  }
  return { pid, command };
}

function inspectChildProcesses(parentPid, { spawnSync = NodeChildProcess.spawnSync } = {}) {
  const result = spawnSync("ps", ["-axo", "pid=,ppid=,command="], PS_OPTIONS);
  if (result.status !== 0) return [];
  return result.stdout.split(/\r?\n/u).flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/u.exec(line);
    if (!match || Number.parseInt(match[2], 10) !== parentPid) return [];
    return [{ pid: Number.parseInt(match[1], 10), command: match[3] }];
  });
}

export function inspectProcesses({ spawnSync = NodeChildProcess.spawnSync } = {}) {
  const result = spawnSync("ps", ["-axo", "pid=,command="], PS_OPTIONS);
  if (result.status !== 0) return [];
  return result.stdout.split(/\r?\n/u).flatMap((line) => {
    const match = /^\s*(\d+)\s+(.+)$/u.exec(line);
    if (!match) return [];
    return [{ pid: Number.parseInt(match[1], 10), command: match[2] }];
  });
}

export function findOwnedDevelopmentProcesses({
  commandPrefix,
  inspectAllProcesses = inspectProcesses,
}) {
  return inspectAllProcesses().filter(
    ({ command }) => command === commandPrefix || command.startsWith(`${commandPrefix} `),
  );
}

export function findOwnedDevelopmentChildProcess({
  parentPid,
  commandPrefix,
  inspectChildren = inspectChildProcesses,
}) {
  return (
    inspectChildren(parentPid).find(
      ({ command }) => command === commandPrefix || command.startsWith(`${commandPrefix} `),
    ) ?? null
  );
}

// Resolves with the first truthy `find()` result, checking every `intervalMs` until `timeoutMs`.
function pollUntilPublished(find, published, { timeoutMs, intervalMs, setTimer }) {
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      const found = find();
      if (found) {
        resolve(found);
        return;
      }
      if (Date.now() - startedAt >= timeoutMs) {
        reject(
          new Error(
            `The macOS development app did not publish ${published} within ${String(timeoutMs)}ms.`,
          ),
        );
        return;
      }
      setTimer(check, intervalMs)?.unref?.();
    };
    check();
  });
}

// Each check lists every process (tens of milliseconds of blocking `ps` on a
// busy Mac), so it polls less often than the cheap PID-file wait below.
export function waitForOwnedDevelopmentChildProcess(
  input,
  { timeoutMs = 30_000, intervalMs = 100, setTimer = setTimeout } = {},
) {
  return pollUntilPublished(() => findOwnedDevelopmentChildProcess(input), "its owned backend", {
    timeoutMs,
    intervalMs,
    setTimer,
  });
}

export function waitForOwnedDevelopmentAppProcess(
  input,
  { timeoutMs = 10_000, intervalMs = 25, setTimer = setTimeout } = {},
) {
  return pollUntilPublished(() => readOwnedDevelopmentAppProcess(input), "an owned process", {
    timeoutMs,
    intervalMs,
    setTimer,
  });
}

export function removeDevelopmentLaunchFiles(...filePaths) {
  for (const filePath of filePaths) {
    if (filePath) NodeFS.rmSync(filePath, { force: true });
  }
}

// A launcher terminated by a signal keeps exitCode null and sets signalCode,
// so exitCode alone would report it as still running forever.
export function developmentLauncherIsActive(launcher) {
  return (
    typeof launcher.pid === "number" &&
    launcher.exitCode === null &&
    (launcher.signalCode === null || launcher.signalCode === undefined)
  );
}

// Debounces restart requests and never overlaps restarts: requests made while
// a restart is running collapse into one follow-up restart. close() cancels
// pending requests and resolves once any running restart has finished, so a
// shutdown never races a half-finished stop/start.
export function createCoalescedRestartScheduler({
  restart,
  debounceMs,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  onError = (error) => console.error(error instanceof Error ? error.message : String(error)),
}) {
  let closed = false;
  let requested = false;
  let timer = null;
  let activeRestart = null;

  const arm = () => {
    if (closed || activeRestart || !requested) return;
    if (timer) clearTimer(timer);
    timer = setTimer(() => {
      timer = null;
      if (closed || activeRestart || !requested) return;
      requested = false;
      const running = Promise.resolve()
        .then(restart)
        .catch(onError)
        .finally(() => {
          activeRestart = null;
          arm();
        });
      activeRestart = running;
    }, debounceMs);
  };

  return {
    request() {
      if (closed) return;
      requested = true;
      arm();
    },
    async close() {
      closed = true;
      requested = false;
      if (timer) {
        clearTimer(timer);
        timer = null;
      }
      await activeRestart;
    },
  };
}

// fs.watch also reports reads (Windows) and identical rewrites (bundler config
// reloads). `changed` filters events by size and mtime; after the debounce,
// `contentChanged` compares bytes with the last launch. Unreadable means changed.
export function createWatchedFileStamps(
  filePaths,
  { stat = NodeFS.statSync, readFile = NodeFS.readFileSync } = {},
) {
  const stampOf = (filePath) => {
    try {
      const stats = stat(filePath);
      return `${String(stats.size)}:${String(stats.mtimeMs)}`;
    } catch (error) {
      return error?.code === "ENOENT" ? "missing" : `unreadable:${String(error?.code)}`;
    }
  };
  const digestOf = (filePath) => {
    try {
      return NodeCrypto.createHash("sha256").update(readFile(filePath)).digest("hex");
    } catch (error) {
      return error?.code === "ENOENT" ? "missing" : null;
    }
  };
  const digestAll = () => new Map(filePaths.map((filePath) => [filePath, digestOf(filePath)]));
  const stamps = new Map(filePaths.map((filePath) => [filePath, stampOf(filePath)]));
  let launched = digestAll();
  return {
    changed(filePath) {
      const next = stampOf(filePath);
      if (stamps.get(filePath) === next) return false;
      stamps.set(filePath, next);
      return true;
    },
    contentChanged() {
      const current = digestAll();
      return filePaths.some(
        (filePath) =>
          current.get(filePath) === null || current.get(filePath) !== launched.get(filePath),
      );
    },
    markLaunched() {
      launched = digestAll();
    },
  };
}
