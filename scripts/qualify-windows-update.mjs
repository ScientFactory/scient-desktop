// Windows runner check of updates to an installed Scient, with the real installer: one that finds a
// file in use must leave the old app as it was, and one of an app that has run must leave its
// shortcuts leading to the launcher and open the app again.
// Usage: qualify-windows-update.mjs <installer> <folder that installer installed into>
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

// eslint-disable-next-line t3code/no-global-process-runtime -- Standalone target-host probe runs outside the Effect application runtime.
NodeAssert.equal(process.platform, "win32", "Run this probe on the target Windows host");
const [installer, installDir] = process.argv.slice(2).map((path) => NodePath.resolve(path));
NodeAssert.ok(installer && installDir, "Usage: <installer> <install folder>");
const launcher = NodePath.join(installDir, "Scient.exe");

const readPointer = () =>
  JSON.parse(NodeFS.readFileSync(NodePath.join(installDir, "current.json"), "utf8"));
// A pwsh step's module path keeps Windows PowerShell from loading its own modules.
const windowsPowerShellEnv = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => name.toUpperCase() !== "PSMODULEPATH"),
);
windowsPowerShellEnv.SCIENT_NEXT_HOME = NodeFS.mkdtempSync(
  NodePath.join(process.env.RUNNER_TEMP, "update-"),
);
windowsPowerShellEnv.T3CODE_DISABLE_AUTO_UPDATE = "true";
const powershell = (script, env = {}) =>
  NodeChildProcess.execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", `$ErrorActionPreference = 'Stop'; ${script}`],
    { encoding: "utf8", env: { ...windowsPowerShellEnv, ...env }, maxBuffer: 64 * 1024 * 1024 },
  ).trim();

/** What a virus scanner or backup does: reads a file and lets nobody move or delete it. */
async function whileHeld(path, run) {
  const holder = NodeChildProcess.spawn(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "$file = [IO.File]::Open($env:SCIENT_HELD_FILE, 'Open', 'Read', 'Read'); 'held'; Start-Sleep 600",
    ],
    {
      env: { ...windowsPowerShellEnv, SCIENT_HELD_FILE: path },
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  try {
    await NodeEvents.once(holder.stdout, "data", { signal: AbortSignal.timeout(60_000) });
    run();
  } finally {
    holder.kill();
    await NodeEvents.once(holder, "exit");
  }
}

const quietUpdate = () =>
  NodeChildProcess.spawnSync(installer, ["--updated", "/S"], {
    env: windowsPowerShellEnv,
    timeout: 180_000,
  }).status;

async function blockedUpdate(file) {
  const { activeVersion } = readPointer();
  await whileHeld(file, () => {
    NodeAssert.equal(quietUpdate(), 2, "Expected a bounded failure");
    NodeAssert.equal(readPointer().activeVersion, activeVersion);
    const start = NodeChildProcess.spawnSync(launcher, ["-p", "process.execPath"], {
      env: { ...windowsPowerShellEnv, ELECTRON_RUN_AS_NODE: "1" },
      encoding: "utf8",
      timeout: 30_000,
    });
    NodeAssert.equal(start.status, 0, start.stderr);
    NodeAssert.equal(start.stdout.trim().toLowerCase(), active().toLowerCase());
  });
  console.log(`The installed app still starts with ${file} locked.`);
}

const active = () => NodePath.join(installDir, `app-${readPointer().activeVersion}`, "Scient.exe");
const programs = NodePath.join(
  powershell("[Environment]::GetFolderPath('Programs')"),
  "Scient.lnk",
);
const pin = NodePath.join(
  powershell("[Environment]::GetFolderPath('ApplicationData')"),
  "Microsoft/Internet Explorer/Quick Launch/User Pinned/TaskBar/Scient.lnk",
);
// Electron rewrites Start on launch. During IPersistFile::Save the link
// can be empty for a few milliseconds. Never retry a nonempty wrong target.
const shortcutTarget = (path) =>
  powershell(
    `$shell = New-Object -ComObject WScript.Shell
    for ($i = 0; $i -lt 20; $i++) {
      $target = $shell.CreateShortcut($env:SCIENT_LINK).TargetPath
      if ($target) { return $target }
      Start-Sleep -Milliseconds 100
    }
    throw "No target in $env:SCIENT_LINK"`,
    { SCIENT_LINK: path },
  );
const running = () =>
  powershell(
    "@(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like \"$env:SCIENT_RELEASES\\*\" }).ProcessId -join ' '",
    { SCIENT_RELEASES: NodePath.dirname(active()) },
  );
const stopApp = () => {
  for (const pid of running().split(" ").filter(Boolean))
    NodeChildProcess.spawnSync("taskkill.exe", ["/F", "/T", "/PID", pid]);
};

/** An update as the app's updater runs it, after Electron and a pin took the release's own path. */
async function reopeningUpdate() {
  NodeFS.copyFileSync(programs, pin);
  const missing = NodePath.join(releases, "app-0.6.45", "Scient.exe");
  for (const link of [programs, pin]) setLegacyTarget(link, missing);
  const update = NodeChildProcess.spawn(installer, ["--updated", "/S", "--force-run"], {
    env: windowsPowerShellEnv,
    stdio: "ignore",
  });
  const [code] = await NodeEvents.once(update, "exit", { signal: AbortSignal.timeout(240_000) });
  NodeAssert.equal(code, 0, `The installer exited ${code}`);
  // The pin is a separate copy that Electron never repairs.
  NodeAssert.equal(shortcutTarget(pin).toLowerCase(), launcher.toLowerCase());
  NodeAssert.ok(NodeFS.existsSync(shortcutTarget(programs)), "The Start Menu shortcut is dead");
  const deadline = Date.now() + 60_000;
  while (!running()) {
    NodeAssert.ok(Date.now() < deadline, "The installer did not open the app again");
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  NodeAssert.equal(shortcutTarget(programs).toLowerCase(), launcher.toLowerCase());
  stopApp();
  console.log("An update kept the shortcuts working and opened the app again.");
}

/** Shortcuts, `.scic` files and the installed apps list show the launcher's icon. */
function launcherIcon() {
  const icons = powershell(
    `Add-Type -Namespace Scient -Name Icons -MemberDefinition '[DllImport("shell32.dll", CharSet = CharSet.Unicode)] public static extern uint ExtractIconEx(string file, int index, IntPtr[] large, IntPtr[] small, uint count);'; [Scient.Icons]::ExtractIconEx($env:SCIENT_LAUNCHER, -1, $null, $null, 0)`,
    { SCIENT_LAUNCHER: launcher },
  );
  NodeAssert.ok(Number(icons) > 0, "The launcher has no icon");
}

NodeAssert.equal(NodeFS.existsSync(NodePath.join(installDir, "resources")), false);
launcherIcon();
// A stopped extraction may still have a file open when cleanup begins.
const staging = NodePath.join(installDir, ".scient-installing");
const partial = NodePath.join(staging, "stage-interrupted", "partial");
NodeFS.mkdirSync(NodePath.dirname(partial), { recursive: true });
NodeFS.writeFileSync(NodePath.join(staging, ".scient-installing"), "");
NodeFS.writeFileSync(partial, "");
await blockedUpdate(partial);
await blockedUpdate(launcher);
NodeAssert.equal(NodeFS.existsSync(staging), false, "Retry left an interrupted extraction");
// 0.6.46 could leave ASARs behind after every download. Its pins can still
// reference an old release even when another program prevents editing one.
const releases = NodePath.join(installDir, "releases");
const debris = NodePath.join(releases, "staging", "app-0.6.47-0123456789ab");
const stale = NodePath.join(debris, "payload", "resources");
NodeFS.mkdirSync(stale, { recursive: true });
NodeFS.writeFileSync(NodePath.join(stale, "app.asar"), "old");
const older = NodePath.join(releases, "app-0.6.46");
const target = NodePath.join(older, "Scient.exe");
NodeFS.mkdirSync(older);
NodeFS.writeFileSync(NodePath.join(older, ".scient-activated"), "0.6.46");
NodeFS.writeFileSync(target, "old");
const heldPin = NodePath.join(NodePath.dirname(pin), "Scient locked.lnk");
NodeFS.mkdirSync(NodePath.dirname(pin), { recursive: true });
const setLegacyTarget = (link, path) =>
  powershell(
    "$link = (New-Object -ComObject WScript.Shell).CreateShortcut($env:SCIENT_LINK); $link.TargetPath = $env:SCIENT_TARGET; $link.Save()",
    { SCIENT_LINK: link, SCIENT_TARGET: path },
  );
setLegacyTarget(heldPin, target);
// Reopen only on the last install. Otherwise the next repair can race the
// shutdown of the app the test just launched.
await whileHeld(heldPin, () =>
  NodeAssert.equal(quietUpdate(), 0, "A locked pin blocked the update"),
);
NodeAssert.ok(NodeFS.existsSync(target), "Retired the target of a locked pin");
NodeAssert.ok(!NodeFS.existsSync(debris), "Left the failed background extraction");
await reopeningUpdate();
NodeAssert.equal(shortcutTarget(heldPin).toLowerCase(), launcher.toLowerCase());
NodeAssert.ok(!NodeFS.existsSync(older), "Left an obsolete release after repairing the pin");
