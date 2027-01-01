import { qualifyPackagedSpeech } from "./qualify-packaged-speech.mjs";
import { qualifyPackagedOverleaf } from "./qualify-overleaf-packaged.mjs";
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import { resolveWindowsActiveExecutable } from "./scient/windowsActiveExecutable.mjs";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import { runDesktopSmokeWithOutputFiles } from "../apps/desktop/scripts/smoke-test.mjs";

const installRoot = NodePath.resolve(process.argv[2] ?? "");
const launcher = NodePath.join(installRoot, "Scient.exe");
const active = resolveWindowsActiveExecutable(launcher);
const packageRoot = NodePath.dirname(active.executable);
// eslint-disable-next-line t3code/no-global-process-runtime -- Standalone target-host probe runs outside the Effect application runtime.
NodeAssert.equal(process.platform, "win32", "Run this probe on the target Windows host");
NodeAssert.ok(process.argv[2], "Pass the isolated packaged app directory");
const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1", NODE_PATH: "" };
delete env.ELECTRON_NO_ASAR;
delete env.NODE_OPTIONS;
const source = `
const assert = require('node:assert/strict');
const { join } = require('node:path');
const { createRequire } = require('node:module');
const { spawnSync } = require('node:child_process');
const resources = process.argv[1];
assert.equal(process.execPath.toLowerCase(), process.argv[2].toLowerCase(), "Launcher selected the wrong Electron release");
const serverRequire = createRequire(join(resources, 'server.asar/node_modules/node-pty/package.json'));
const { spawn } = serverRequire('node-pty');
const cursor = join(resources, 'node_modules/@cursor/sdk-win32-x64');
for (const file of ['vendor/tree-sitter/binding.node', 'vendor/tree-sitter-bash/binding.node']) {
  assert.ok(require(join(cursor, file)), file);
}
const rg = spawnSync(join(cursor, 'bin/rg.exe'), ['--version'], { encoding: 'utf8', timeout: 10000 });
assert.equal(rg.status, 0, rg.stderr);
assert.match(rg.stdout, /ripgrep/);
let finished = 0;
for (let i = 0; i < 10; i++) {
  const token = 'scient-packaged-pty-' + i;
  const terminal = spawn('cmd.exe', ['/d', '/c', 'echo ' + token], { cwd: resources, cols: 80, rows: 24 });
  let output = '';
  terminal.onData(data => { output += data; });
  terminal.onExit(({ exitCode }) => {
    assert.equal(exitCode, 0);
    assert.ok(output.includes(token), output);
    // Raw node-pty retains its Windows connection workers after shell exit.
    // Release this probe's terminal resources; the installed-app smoke below
    // checks the actual application's shutdown independently.
    terminal.kill();
    if (++finished === 10) {
      process.stdout.write('Packaged Windows runtime: 10 concurrent terminals, Cursor rg and tree-sitter passed.\\n', () => process.exit(0));
    }
  });
}
setTimeout(() => { assert.equal(finished, 10, 'All packaged terminals must finish'); }, 15000).unref();
`;
const probe = NodeChildProcess.spawnSync(
  launcher,
  [
    "--no-global-search-paths",
    "--eval",
    source,
    NodePath.join(packageRoot, "resources"),
    active.executable,
  ],
  { cwd: packageRoot, env, encoding: "utf8", timeout: 30000 },
);
process.stdout.write(probe.stdout ?? "");
process.stderr.write(probe.stderr ?? "");
NodeAssert.equal(probe.status, 0, probe.error?.message ?? "Packaged runtime probe failed");
NodeAssert.match(probe.stdout, /10 concurrent terminals.*passed/);

if (process.argv.includes("--launch-smoke")) {
  NodeAssert.ok(active.versioned, "The installer did not activate a versioned release");
  NodeAssert.deepEqual(
    NodeFS.readFileSync(launcher),
    NodeFS.readFileSync(
      NodePath.join(packageRoot, "resources", "windows-launcher", "scient-win-launcher.exe"),
    ),
    "Installed launcher differs from the packaged launcher",
  );
  qualifyPackagedOverleaf({
    executable: NodePath.join(packageRoot, "Scient.exe"),
    electron: true,
    entry: NodePath.join(
      packageRoot,
      "resources/server.asar/apps/server/dist/overleaf-packaging-probe.mjs",
    ),
    helper: NodePath.join(packageRoot, "resources/file-exchange/scient-file-publication.exe"),
  });
  const executable = NodePath.join(packageRoot, "Scient.exe");
  qualifyPackagedSpeech(executable, NodePath.join(packageRoot, "resources"));
  // The app's own processes: everything started from its install folder (main, renderer, GPU,
  // utility, backend, resource monitor). Helpers it started from elsewhere, such as Azure CLI's
  // Python for source control discovery, are not the app and may finish in their own time.
  const appProcesses = () => {
    const script =
      "Get-CimInstance Win32_Process | Select-Object ProcessId,Name,ExecutablePath | ConvertTo-Json -Compress";
    const out = NodeChildProcess.execFileSync(
      "powershell.exe",
      ["-NoProfile", "-Command", script],
      {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      },
    );
    const rows = out.trim() ? JSON.parse(out) : [];
    const root = `${installRoot.toLowerCase()}${NodePath.sep}`;
    return (Array.isArray(rows) ? rows : [rows]).filter((row) =>
      (row.ExecutablePath ?? "").toLowerCase().startsWith(root),
    );
  };
  const waitForAppProcessesToExit = async (deadlineMs) => {
    const deadline = Date.now() + deadlineMs;
    let remaining = appProcesses();
    while (remaining.length > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      remaining = appProcesses();
    }
    return remaining;
  };
  const describe = (result) =>
    JSON.stringify({
      code: result.code,
      signal: result.signal,
      shutdownRequested: result.shutdownRequested,
      forcedKill: result.forcedKill,
      error: result.error,
      failures: result.failures,
    });
  // `desktopSettings`, when given, is the stored desktop-settings.json the launch starts with.
  const launch = async (name, { desktopSettings, ...options }) => {
    const profileRoot = NodeFS.mkdtempSync(
      NodePath.join(NodeOS.tmpdir(), `scient-packaged-${name}-`),
    );
    const home = NodePath.join(profileRoot, "state");
    if (desktopSettings) {
      NodeFS.mkdirSync(NodePath.join(home, "userdata"), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(home, "userdata", "desktop-settings.json"),
        JSON.stringify(desktopSettings),
      );
    }
    const smokeEnv = {
      ...process.env,
      SCIENT_NEXT_HOME: home,
      SCIENT_INSTALL_DIR: installRoot,
      SCIENT_LAUNCHER_PATH: launcher,
      SCIENT_ACTIVE_VERSION: active.activeVersion,
      APPDATA: NodePath.join(profileRoot, "appdata"),
      ELECTRON_ENABLE_LOGGING: "1",
    };
    delete smokeEnv.ELECTRON_RUN_AS_NODE;
    delete smokeEnv.ELECTRON_NO_ASAR;
    delete smokeEnv.NODE_OPTIONS;
    // Output goes to files: helpers the app started inherit its handles, and a pipe would wait
    // for the last of them, not for the app.
    // The scan waits until the app's processes are gone, so their last output is in it.
    let remaining = [];
    const result = await runDesktopSmokeWithOutputFiles({
      executable,
      cwd: packageRoot,
      env: smokeEnv,
      outputDirectory: NodePath.join(profileRoot, "output"),
      beforeScan: async () => {
        remaining = await waitForAppProcessesToExit(15_000);
      },
      ...options,
    });
    process.stdout.write(result.output);
    // Windows can hold the profile's database files briefly after the app exits.
    NodeFS.rmSync(profileRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
    // The app restarts a crashed backend, so a launch can pass after one.
    NodeAssert.doesNotMatch(
      result.output,
      /backend exited unexpectedly/u,
      `The backend must not crash during the ${name} launch, even if it recovers`,
    );
    return { result, remaining };
  };

  // A forced stop, as from a crash or Task Manager: Node's SIGTERM is TerminateProcess here. The
  // next launch starts, survives and is stopped the same way, but with its windows closed first;
  // only the full qualification tier stops the app with a window open.
  if (!process.argv.includes("--skip-forced-stop")) {
    const forced = await launch("forced-stop", {});
    NodeAssert.ok(
      forced.result.passed,
      `Installed desktop must survive the smoke interval and stop without fatal output: ${describe(forced.result)}`,
    );
    NodeAssert.deepEqual(forced.remaining, [], "The app's processes must end after a forced stop");
  }

  // Close its windows the way a person does (taskkill without /F sends WM_CLOSE).
  const closeWindows = (child) =>
    NodeChildProcess.spawnSync("taskkill.exe", ["/PID", String(child.pid)], { windowsHide: true })
      .status === 0;

  // Nothing stored: background running is on by default on Windows, so closing the windows
  // leaves Scient running until it is stopped.
  let windowsClosed = false;
  const background = await launch("background", {
    shutdownGraceMs: 15_000,
    requestShutdown: (child) => (windowsClosed = closeWindows(child)),
  });
  NodeAssert.ok(windowsClosed, "Closing the installed desktop's windows must be delivered");
  NodeAssert.ok(
    background.result.forcedKill && background.result.failures.length === 0,
    `Installed desktop must keep running after its windows close by default: ${describe(background.result)}`,
  );
  NodeAssert.deepEqual(
    background.remaining,
    [],
    "The app's processes must end after it is stopped while running in the background",
  );

  // A normal quit with the switch off: the same shutdown a tray Quit completely starts.
  const quit = await launch("quit", {
    desktopSettings: { keepRunningInBackground: false },
    shutdownGraceMs: 15_000,
    requestShutdown: closeWindows,
  });
  NodeAssert.ok(
    quit.result.passed,
    `Installed desktop must quit when its windows are closed: ${describe(quit.result)}`,
  );
  NodeAssert.deepEqual(quit.remaining, [], "The app's processes must end after it quits");
  console.log("Installed Windows desktop launch smoke passed.");
}
