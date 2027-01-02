import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeVM from "node:vm";

import { assert, it } from "vite-plus/test";

// SCIENT-FORK:START scient-dev-app
import { unwrapBracketedIpv6Host } from "@t3tools/shared/Net";
import {
  SCIENT_DEV_APP_BACKGROUND_SERVICE_ENV,
  SCIENT_DEV_APP_FAILURE_FILE_ENV,
} from "./dev-app-bundle.mjs";
import {
  developmentLauncherIsActive,
  findOwnedDevelopmentProcesses,
  makeMacDevelopmentAppLaunchCommand,
} from "./dev-app-process.mjs";

// Supply inert imports so the real startup runs without launching Electron or signalling processes.
// Scient's launcher owns processes by command prefix, not pkill, so its stubs differ from T3's.
async function runDevElectronStartup({
  desktopDir = "/repo/apps/desktop",
  processes = [],
  signals = [],
  environment = {},
  spawn,
  ...context
}) {
  const source = NodeFS.readFileSync(new URL("./dev-electron.mjs", import.meta.url), "utf8");
  return await NodeVM.runInNewContext(
    `(async () => { ${source.replace(/^import\s[\s\S]*?;\n/gm, "")}
      return { startApp, stopApp };
    })()`,
    {
      NodeChildProcess: {
        execFileSync: () => undefined,
        spawn: spawn ?? (() => new NodeEvents.EventEmitter()),
      },
      NodeFS: {
        readFileSync: () => {
          throw Object.assign(new Error("No pending conversation"), { code: "ENOENT" });
        },
        writeFileSync: () => undefined,
        watch: () => ({ close: () => undefined }),
      },
      NodeOS: { platform: () => "darwin" },
      NodePath,
      desktopDir,
      SCIENT_DEV_APP_BACKGROUND_SERVICE_ENV,
      SCIENT_DEV_APP_FAILURE_FILE_ENV,
      createCoalescedRestartScheduler: () => ({ request: () => undefined }),
      createWatchedFileStamps: () => ({
        changed: () => false,
        contentChanged: () => true,
        markLaunched: () => {},
      }),
      developmentLauncherIsActive,
      findOwnedDevelopmentProcesses: (input) =>
        findOwnedDevelopmentProcesses({
          ...input,
          inspectAllProcesses: () =>
            processes.filter(({ pid }) => !signals.some((sent) => sent.pid === pid)),
        }),
      inspectProcessCommand: () => null,
      inspectProcesses: () => [],
      makeMacDevelopmentAppLaunchCommand,
      readOwnedDevelopmentAppProcess: () => null,
      removeDevelopmentLaunchFiles: () => undefined,
      waitForOwnedDevelopmentAppProcess: async () => ({ pid: 300 }),
      waitForOwnedDevelopmentChildProcess: async () => ({ pid: 301 }),
      writeDevelopmentProcessPid: () => undefined,
      writeMacLaunchEnvironment: () => undefined,
      resolveDevProtocolClient: () => ({ appBundlePath: "/tmp/Scient (Dev).app" }),
      resolveElectronLaunchCommand: (args) => ({ electronPath: "electron", args }),
      waitForResources: async () => undefined,
      unwrapBracketedIpv6Host,
      URL,
      ...makeFakeClock(),
      process: {
        env: {
          VITE_DEV_SERVER_URL: "http://localhost:1234",
          SCIENT_LOCAL_DEV_APP_MANAGED: "1",
          ...environment,
        },
        execPath: "node",
        pid: 1,
        ppid: 1,
        once: () => undefined,
        kill: (pid, signal) => signals.push({ pid, signal }),
      },
      ...context,
    },
  );
}

it.each([
  ["darwin", {}, true],
  ["darwin", { SCIENT_DEV_APP_ROLE: "stable" }, false],
  ["darwin", { SCIENT_DEV_FOREGROUND: "1" }, false],
  ["win32", {}, true],
  ["linux", {}, true],
  ["win32", { SCIENT_DEV_FOREGROUND: "1" }, false],
])(
  "passes the candidate focus policy through %s launch with %o",
  async (platform, environment, quiet) => {
    const launches = [];
    let bundleEnv;
    const lifecycle = await runDevElectronStartup({
      environment: { ...environment, T3CODE_DESKTOP_REMOTE_DEBUGGING_PORT: "9088" },
      NodeOS: { platform: () => platform },
      resolveDevProtocolClient: () =>
        platform === "darwin" ? { appBundlePath: "/tmp/Scient.app" } : null,
      writeMacLaunchEnvironment: (_, env) => {
        bundleEnv = env;
      },
      spawn: (command, args, options) => {
        launches.push({ command, args, env: options.env });
        return new NodeEvents.EventEmitter();
      },
    });
    await lifecycle.startApp();
    const [launch] = launches;
    assert.include(launch.args, "--remote-debugging-port=9088");
    assert.equal((bundleEnv ?? launch.env).SCIENT_DEV_QUIET_LAUNCH, quiet ? "1" : "0");
    if (platform === "darwin") {
      assert.equal(launch.command, "/usr/bin/open");
      assert.equal(launch.args.includes("-g"), quiet);
      assert.include(launch.args, "-W");
    }
  },
);

it.each([
  ["once", [false, true]],
  ["1", [false, false]],
])("applies SCIENT_DEV_FOREGROUND=%s across a rebuild", async (value, expected) => {
  const quiet = [];
  const lifecycle = await runDevElectronStartup({
    environment: { SCIENT_DEV_FOREGROUND: value },
    spawn: (_, args) => {
      quiet.push(args.includes("-g"));
      return new NodeEvents.EventEmitter();
    },
  });
  await lifecycle.startApp();
  await lifecycle.stopApp();
  await lifecycle.startApp();
  assert.deepEqual(quiet, expected);
});

async function developmentCleanupSignals(desktopDir, argvCases) {
  const appBundlePath = "/tmp/Scient (Dev).app";
  const electronBinaryPath = NodePath.join(appBundlePath, "Contents", "MacOS", "Electron");
  const processes = argvCases.map((args, index) => ({
    pid: 100 + index,
    command: `${electronBinaryPath} ${args.join(" ")}`,
  }));
  processes.push({ pid: 200, command: `/other/Electron ${argvCases[0].join(" ")}` });
  const signals = [];
  // Run the live lifecycle and ownership matcher, but keep all I/O and signals synthetic.
  const lifecycle = await runDevElectronStartup({ desktopDir, processes, signals });
  await lifecycle.startApp();
  await lifecycle.stopApp();
  return signals;
}
// SCIENT-FORK:END scient-dev-app

function makeFakeClock() {
  let now = 0;
  let timers = [];
  const schedule = (callback, delay, repeat) => {
    const timer = { callback, due: now + (delay ?? 0), repeat: repeat ? (delay ?? 0) : null };
    timer.handle = { unref: () => timer.handle, ref: () => timer.handle };
    timers.push(timer);
    return timer.handle;
  };
  const clear = (handle) => {
    timers = timers.filter((timer) => timer.handle !== handle);
  };
  const flushMicrotasks = async () => {
    for (let index = 0; index < 50; index += 1) await Promise.resolve();
  };
  return {
    setTimeout: (callback, delay) => schedule(callback, delay, false),
    setInterval: (callback, delay) => schedule(callback, delay, true),
    clearTimeout: clear,
    clearInterval: clear,
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        await flushMicrotasks();
        const next = timers
          .filter((timer) => timer.due <= end)
          .toSorted((a, b) => a.due - b.due)[0];
        if (!next) break;
        now = next.due;
        if (next.repeat === null) clear(next.handle);
        else next.due = now + Math.max(next.repeat, 1);
        next.callback();
      }
      now = end;
      await flushMicrotasks();
    },
  };
}

// SCIENT-FORK:START scient-dev-app
it.each([
  "/tmp/t3-feature.one/apps/desktop",
  "/tmp/t3-feature.one [two](three)+?^${four}|back\\slash*/apps/desktop",
])("dev cleanup matches only the literal root argument: %s", async (desktopDir) => {
  // SCIENT-FORK:END scient-dev-app
  const flag = `--t3code-dev-root=${desktopDir}`;
  const argvCases = [
    [flag],
    [flag, "main.cjs"],
    [flag.replace(".one", "Xone")],
    [`${flag}-two`],
    [`prefix${flag}`],
    [`--t3code-dev-root=/other${desktopDir}`],
  ];
  // SCIENT-FORK:START scient-dev-app
  const signals = await developmentCleanupSignals(desktopDir, argvCases);
  assert.sameMembers(
    signals.map(({ pid }) => pid),
    [100, 101],
  );
  assert.deepEqual(
    signals.map(({ signal }) => signal),
    ["SIGTERM", "SIGTERM"],
  );
  // SCIENT-FORK:END scient-dev-app
});
