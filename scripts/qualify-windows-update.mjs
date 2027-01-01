// Windows runner check of updates to an installed Scient, with the real installer: one that finds a
// file in use must leave the old app as it was, and one of an app that has run must leave its
// shortcuts leading to the launcher and open the app again.
// Usage: qualify-windows-update.mjs <installer> <folder that installer installed into>
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

// eslint-disable-next-line t3code/no-global-process-runtime -- Standalone target-host probe runs outside the Effect application runtime.
NodeAssert.equal(process.platform, "win32", "Run this probe on the target Windows host");
const [installer, installDir] = process.argv.slice(2).map((path) => NodePath.resolve(path));
NodeAssert.ok(installer && installDir, "Usage: <installer> <install folder>");
const launcher = NodePath.join(installDir, "Scient.exe");
const releases = NodePath.join(installDir, "releases");
const readPointer = () =>
  JSON.parse(NodeFS.readFileSync(NodePath.join(installDir, "current.json"), "utf8"));
// A pwsh step's module path keeps Windows PowerShell from loading its own modules.
const windowsPowerShellEnv = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => name.toUpperCase() !== "PSMODULEPATH"),
);
const powershell = (script, env = {}) =>
  NodeChildProcess.execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", `$ErrorActionPreference = 'Stop'; ${script}`],
    { encoding: "utf8", env: { ...windowsPowerShellEnv, ...env }, maxBuffer: 64 * 1024 * 1024 },
  ).trim();

/** Every installed file with its size. */
const installedFiles = () =>
  NodeFS.readdirSync(installDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const path = NodePath.join(entry.parentPath, entry.name);
      return `${NodePath.relative(installDir, path)} ${NodeFS.statSync(path).size}`;
    })
    .toSorted();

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

async function blockedUpdate() {
  const { activeVersion } = readPointer();
  const before = installedFiles();
  const unchanged = (what) =>
    NodeAssert.deepEqual(installedFiles(), before, `${what} changed the app it could not replace`);
  const spawn = (executable, args) =>
    NodeChildProcess.spawnSync(executable, args, { env: windowsPowerShellEnv, timeout: 120_000 });
  await whileHeld(NodePath.join(releases, `app-${activeVersion}`, "resources", "app.asar"), () => {
    // The installer looks for a held file first. Its uninstaller, which a later version runs,
    // must also put everything back if a file is taken after that look.
    const uninstaller = NodePath.join(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-uninstaller-")),
      "old-uninstaller.exe",
    );
    NodeFS.copyFileSync(NodePath.join(installDir, "Uninstall Scient.exe"), uninstaller);
    const removal = spawn(uninstaller, [
      "/S",
      "/KEEP_APP_DATA",
      "/currentuser",
      "--keep-shortcuts",
      "--updated",
      `_?=${installDir}`,
    ]);
    NodeAssert.ok(removal.status, `The blocked uninstaller exited ${removal.status}`);
    unchanged("The uninstaller");
    const update = spawn(installer, ["--updated", "/S"]);
    NodeAssert.equal(update.status, 2, `The blocked installer exited ${update.status}`);
    unchanged("The installer");
  });
  console.log(`An update with a file in use left all ${before.length} files as they were.`);
}

const programs = NodePath.join(
  powershell("[Environment]::GetFolderPath('Programs')"),
  "Scient.lnk",
);
const pin = NodePath.join(
  powershell("[Environment]::GetFolderPath('ApplicationData')"),
  "Microsoft/Internet Explorer/Quick Launch/User Pinned/TaskBar/Scient.lnk",
);
const shortcutTarget = (path) =>
  powershell("(New-Object -ComObject WScript.Shell).CreateShortcut($env:SCIENT_LINK).TargetPath", {
    SCIENT_LINK: path,
  });
const running = () =>
  powershell(
    "@(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like \"$env:SCIENT_RELEASES\\*\" }).ProcessId -join ' '",
    { SCIENT_RELEASES: releases },
  );
const stopApp = () => {
  for (const pid of running().split(" ").filter(Boolean))
    NodeChildProcess.spawnSync("taskkill.exe", ["/F", "/T", "/PID", pid]);
};

/** An update as the app's updater runs it, after Electron and a pin took the release's own path. */
async function reopeningUpdate() {
  NodeFS.mkdirSync(NodePath.dirname(pin), { recursive: true });
  NodeFS.copyFileSync(programs, pin);
  // A release folder that the update deletes, as an older version's is.
  const gone = NodePath.join(releases, "app-0.0.1", "Scient.exe");
  for (const link of [programs, pin])
    powershell(
      "$link = (New-Object -ComObject WScript.Shell).CreateShortcut($env:SCIENT_LINK); $link.TargetPath = $env:SCIENT_TARGET; $link.Save()",
      { SCIENT_LINK: link, SCIENT_TARGET: gone },
    );
  const update = NodeChildProcess.spawn(installer, ["--updated", "/S", "--force-run"], {
    env: windowsPowerShellEnv,
    stdio: "ignore",
  });
  const [code] = await NodeEvents.once(update, "exit", { signal: AbortSignal.timeout(240_000) });
  NodeAssert.equal(code, 0, `The installer exited ${code}`);
  // Electron may already have changed the Start Menu shortcut again; the pin is the installer's.
  NodeAssert.equal(shortcutTarget(pin).toLowerCase(), launcher.toLowerCase());
  NodeAssert.ok(NodeFS.existsSync(shortcutTarget(programs)), "The Start Menu shortcut is dead");
  const deadline = Date.now() + 60_000;
  while (!running()) {
    NodeAssert.ok(Date.now() < deadline, "The installer did not open the app again");
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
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

launcherIcon();
await blockedUpdate();
await reopeningUpdate();
