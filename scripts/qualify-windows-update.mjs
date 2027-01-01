// Windows runner check of updates to an installed Scient, with the real installer: one that finds a
// file in use must leave the old app as it was, and one of an app that has run must leave its
// shortcuts leading to the launcher and open the app again. Then the faster way: the app prepares the
// published release in the background, the launcher starts it, and a release that cannot start
// brings the previous one back.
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
// A pwsh step's module path keeps Windows PowerShell from loading its own modules. It stays for
// the app, whose signature check must work when it is started from such a terminal.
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
async function until(what, limitMs, check) {
  const deadline = Date.now() + limitMs;
  for (;;) {
    const value = check();
    if (value) return value;
    NodeAssert.ok(Date.now() < deadline, `${what} within ${limitMs / 1000} s`);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}

const stopApp = async () => {
  for (const pid of running().split(" ").filter(Boolean))
    NodeChildProcess.spawnSync("taskkill.exe", ["/F", "/T", "/PID", pid]);
  await until("The app's processes end", 30_000, () => !running());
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
  await until("The installer opens the app again", 60_000, running);
  await stopApp();
  console.log("An update kept the shortcuts working and opened the app again.");
}

/** A data folder of its own for each launched app: releases do not share a database here. */
function profile(name) {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), `scient-update-${name}-`));
  const env = {
    ...process.env,
    SCIENT_NEXT_HOME: NodePath.join(root, "state"),
    APPDATA: NodePath.join(root, "appdata"),
    SCIENT_ANALYTICS_ENABLED: "false",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  return { home: env.SCIENT_NEXT_HOME, env };
}

/** Runs the launcher as the app does when a person restarts to update. */
async function activate(version, fromVersion, name) {
  const { home, env } = profile(name);
  const session = NodePath.join(home, "runtime", "desktop-update-session.json");
  NodeFS.mkdirSync(NodePath.dirname(session), { recursive: true });
  const now = Date.now();
  NodeFS.writeFileSync(
    session,
    JSON.stringify({
      schemaVersion: 1,
      attemptId: `qualification-${name}`,
      fromVersion,
      targetVersion: version,
      installMode: "click",
      stage: "installing",
      reopenAfterInstall: true,
      visibleProgress: false,
      preserveQuietRelaunch: false,
      startedAt: now,
      stageStartedAt: now,
      updatedAt: now,
      expiresAt: now + 600_000,
      // A process that has ended, as the old app has by now.
      ownerPid: NodeChildProcess.spawnSync("cmd.exe", ["/c", "exit"]).pid,
      pendingActivations: [],
    }),
  );
  const helper = NodeChildProcess.spawn(
    launcher,
    [
      `--scient-activate-update=${session}`,
      `--target-version=${version}`,
      "--old-pid=0",
      `--install-dir=${installDir}`,
    ],
    { env, stdio: "ignore" },
  );
  const [code] = await NodeEvents.once(helper, "exit", { signal: AbortSignal.timeout(180_000) });
  return code;
}

async function preparedUpdate() {
  const installed = readPointer().activeVersion;
  const { home, env } = profile("prepare");
  NodeChildProcess.spawn(launcher, [], { cwd: installDir, env, stdio: "ignore" });
  const logs = NodePath.join(home, "userdata", "logs");
  const log = () =>
    NodeFS.existsSync(logs)
      ? NodeFS.readdirSync(logs, { recursive: true })
          .filter((name) => /desktop.*\.log$|desktop.*\.ndjson$/u.test(name))
          .map((name) => NodeFS.readFileSync(NodePath.join(logs, name), "utf8"))
          .join("\n")
      : "";
  // The app finds, downloads, checks and unpacks the published release by itself.
  const version = await until("The app prepares the published update", 6 * 60_000, () => {
    const refusal = /staging deferred to NSIS fallback[\s\S]{0,600}/u.exec(log());
    NodeAssert.equal(refusal, null, `The app refused the published update: ${refusal?.[0]}`);
    return NodeFS.readdirSync(releases)
      .filter((name) => NodeFS.existsSync(NodePath.join(releases, name, "stage-receipt.json")))
      .map((name) => name.slice("app-".length))
      .find((name) => name !== installed);
  });
  NodeAssert.equal(readPointer().activeVersion, installed, "Preparing an update activated it");
  await stopApp();
  console.log(`The app prepared ${version} beside ${installed}.`);

  NodeAssert.equal(await activate(version, installed, "activate"), 0, "Activation failed");
  // The new app clears this once its workspace is usable.
  const pointer = await until("The updated app confirms that it works", 120_000, () => {
    const current = readPointer();
    return current.pendingHealthVersion === undefined && current;
  });
  NodeAssert.deepEqual([pointer.activeVersion, pointer.previousVersion], [version, installed]);
  NodeAssert.equal(
    powershell(
      '(Get-ItemProperty HKCU:/Software/Microsoft/Windows/CurrentVersion/Uninstall/* | Where-Object { $_.UninstallString -like "*$env:SCIENT_INSTALL*" }).DisplayVersion',
      { SCIENT_INSTALL: installDir },
    ),
    version,
    "The installed apps list shows another version",
  );
  await stopApp();
  console.log(`The launcher started ${version}, which confirmed that it works.`);
  return version;
}

async function brokenUpdate(working) {
  const broken = "99.0.0";
  const release = NodePath.join(releases, `app-${broken}`);
  NodeFS.mkdirSync(NodePath.join(release, "resources"), { recursive: true });
  for (const file of ["Scient.exe", "resources/app.asar", "resources/app-update.yml"])
    NodeFS.writeFileSync(NodePath.join(release, file), "damaged");
  NodeAssert.equal(await activate(broken, working, "rollback"), 1);
  const pointer = readPointer();
  NodeAssert.deepEqual([pointer.activeVersion, pointer.rolledBackFrom], [working, broken]);
  await until("The previous release starts again", 60_000, running);
  await stopApp();
  console.log(`A release that cannot start brought back ${working}.`);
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
await brokenUpdate(await preparedUpdate());
