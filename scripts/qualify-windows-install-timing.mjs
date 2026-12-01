// Windows runner checks of the installer's times against the real installer and app: `written`
// reads the file a silent install just left, with the app's own decoder; `consumed` launches the
// installed app and waits until it has deleted the file, which it does once its workspace is
// usable. Analytics stays off, so nothing is sent.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as Option from "effect/Option";

import {
  decodeInstallerTimes,
  installerDurations,
  WINDOWS_INSTALL_TIMING_FILE,
} from "../packages/shared/src/scientInstallerTimes.ts";

const CONSUME_LIMIT_MS = 3 * 60_000;

// eslint-disable-next-line t3code/no-global-process-runtime -- Standalone target-host probe runs outside the Effect application runtime.
NodeAssert.equal(process.platform, "win32", "Run this probe on the target Windows host");
const [command, target] = process.argv.slice(2);
NodeAssert.ok(target, "Usage: <written fresh|update> | <consumed install folder>");
const file = NodePath.join(process.env.LOCALAPPDATA, WINDOWS_INSTALL_TIMING_FILE);

if (command === "written") {
  const text = NodeFS.readFileSync(file, "utf8");
  console.log(`Installer wrote ${text}`);
  const times = Option.getOrUndefined(decodeInstallerTimes(text));
  NodeAssert.ok(times, "The app cannot read the installer's file");
  NodeAssert.equal(times.kind, target);
  const durations = installerDurations({
    times,
    restartConfirmedAt: undefined,
    processStartedAt: Date.now(),
  });
  console.log(`Read as ${JSON.stringify(durations)}`);
  NodeAssert.ok(durations.installerRunMs > 0, "The install took no time");
  NodeAssert.ok(durations.installerToLaunchMs < 5 * 60_000, "The install did not just end");
} else if (command === "consumed") {
  NodeAssert.ok(NodeFS.existsSync(file), "There is no file to consume");
  const profile = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-install-timing-"));
  const env = {
    ...process.env,
    SCIENT_NEXT_HOME: NodePath.join(profile, "state"),
    APPDATA: NodePath.join(profile, "appdata"),
    SCIENT_ANALYTICS_ENABLED: "false",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const startedAt = Date.now();
  const app = NodeChildProcess.spawn(NodePath.join(target, "Scient.exe"), [], {
    cwd: target,
    env,
    stdio: "ignore",
  });
  while (NodeFS.existsSync(file) && Date.now() - startedAt < CONSUME_LIMIT_MS)
    await new Promise((resolve) => setTimeout(resolve, 250));
  const consumed = !NodeFS.existsSync(file);
  const running = app.exitCode === null;
  NodeChildProcess.spawnSync("taskkill.exe", ["/PID", String(app.pid), "/T", "/F"]);
  NodeFS.rmSync(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
  NodeAssert.ok(consumed, "The launched app did not delete the installer's file");
  NodeAssert.ok(running, "The app exited while its file was checked");
  console.log(`The app deleted the file ${Date.now() - startedAt} ms after its launch.`);
} else {
  NodeAssert.fail(`Unknown command ${command}`);
}
