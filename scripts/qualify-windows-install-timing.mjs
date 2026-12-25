// Windows runner check of the installer's times on installs of its own: a first install, despite the
// registration a deleted one left, then an update as the app's updater runs it, whose app must
// delete the file. `written` and `consumed` check that file around an install made elsewhere.
// Unit tests cover what this cannot see: that the app waits for a usable workspace to do it.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as Option from "effect/Option";

import {
  decodeInstallerTimes,
  WINDOWS_INSTALL_TIMING_FILE,
} from "../packages/shared/src/scientInstallerTimes.ts";

const INSTALL_LIMIT_MS = 4 * 60_000;
const CONSUME_LIMIT_MS = 3 * 60_000;

// eslint-disable-next-line t3code/no-global-process-runtime -- Standalone target-host probe runs outside the Effect application runtime.
NodeAssert.equal(process.platform, "win32", "Run this probe on the target Windows host");
const args = process.argv.slice(2);
const file = NodePath.join(process.env.LOCALAPPDATA, WINDOWS_INSTALL_TIMING_FILE);

/** The times the installer of this version left for the app, which must be able to read them. */
function writtenTimes(appVersion) {
  const text = NodeFS.readFileSync(file, "utf8");
  console.log(`The installer wrote ${text}`);
  const times = Option.getOrUndefined(decodeInstallerTimes(text));
  NodeAssert.ok(times, "The app cannot read the installer's file");
  NodeAssert.equal(times.appVersion, appVersion);
  return times;
}

/** Launches the app and requires it to delete the file, which it does once its workspace is usable. */
async function requireConsumed(target) {
  const profile = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-install-timing-"));
  const env = {
    ...process.env,
    SCIENT_NEXT_HOME: NodePath.join(profile, "state"),
    APPDATA: NodePath.join(profile, "appdata"),
    SCIENT_ANALYTICS_ENABLED: "false",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const launchedAt = Date.now();
  const app = NodeChildProcess.spawn(NodePath.join(target, "Scient.exe"), [], {
    cwd: target,
    env,
    stdio: "ignore",
  });
  while (
    NodeFS.existsSync(file) &&
    app.exitCode === null &&
    Date.now() - launchedAt < CONSUME_LIMIT_MS
  )
    await new Promise((resolve) => setTimeout(resolve, 250));
  const consumedMs = NodeFS.existsSync(file) ? undefined : Date.now() - launchedAt;
  const running = app.exitCode === null;
  NodeChildProcess.spawnSync("taskkill.exe", ["/PID", String(app.pid), "/T", "/F"], {
    timeout: 60_000,
  });
  NodeFS.rmSync(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
  NodeAssert.ok(running, "The app exited while its file was checked");
  NodeAssert.ok(consumedMs !== undefined, "The launched app did not delete the installer's file");
  console.log(`The app deleted the file ${consumedMs} ms after its launch.`);
}

if (args[0] === "written") {
  NodeAssert.ok(args[1], "Usage: written <installed version>");
  writtenTimes(args[1]);
  process.exit(0);
}
if (args[0] === "consumed") {
  NodeAssert.ok(args[1], "Usage: consumed <install folder>");
  // An earlier launch of this install normally had time to delete it.
  if (NodeFS.existsSync(file)) await requireConsumed(args[1]);
  else console.log("An earlier launch deleted the file.");
  process.exit(0);
}

const [installer, appVersion, registered] = args;
NodeAssert.ok(registered, "Usage: <installer> <its version> <registered install folder to delete>");
const root = NodeFS.mkdtempSync(
  NodePath.join(`${process.env.SystemDrive}\\`, "scient-install-timing-"),
);
const target = NodePath.join(root, "app");

/** Installs, then requires the file this run wrote: an earlier one is gone, and its times are ours. */
function install(flags, expected) {
  NodeFS.rmSync(file, { force: true });
  const startedAt = Date.now();
  const result = NodeChildProcess.spawnSync(installer, flags, { timeout: INSTALL_LIMIT_MS });
  const endedAt = Date.now();
  NodeAssert.equal(result.status, 0, `The installer exited ${result.status} ${result.error ?? ""}`);
  NodeAssert.ok(NodeFS.existsSync(NodePath.join(target, "Scient.exe")), "Scient.exe missing");
  console.log(`Ran the installer with ${flags.join(" ")}`);
  const { startedAt: from, endedAt: to, ...rest } = writtenTimes(appVersion);
  NodeAssert.deepEqual(rest, { version: 1, appVersion, ...expected });
  // Date.now() and the installer's clock can differ by a tick.
  NodeAssert.ok(Number(from) >= startedAt - 100, "The install started before this run");
  NodeAssert.ok(Number(to) > Number(from), "The install took no time");
  NodeAssert.ok(Number(to) <= endedAt + 100, "The install ended after this run");
}

// Its registration stays, as when someone deletes the folder by hand.
NodeAssert.ok(NodeFS.existsSync(NodePath.join(registered, "Scient.exe")), "Nothing registered");
NodeFS.rmSync(registered, { recursive: true, maxRetries: 20, retryDelay: 500 });
install(["/S", `/D=${target}`], { kind: "fresh", fromUpdater: false });
// No /D=: an update finds the registered install itself.
install(["--updated", "/S"], { kind: "update", fromUpdater: true });
await requireConsumed(target);
