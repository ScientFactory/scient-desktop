import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, assert, describe, it } from "vite-plus/test";

import {
  createCoalescedRestartScheduler,
  createWatchedFileStamps,
  developmentLauncherIsActive,
  findOwnedDevelopmentChildProcess,
  findOwnedDevelopmentProcesses,
  makeMacDevelopmentAppLaunchCommand,
  readOwnedDevelopmentAppProcess,
  resolveDevelopmentAppDisplayName,
  writeMacLaunchEnvironment,
  writeDevelopmentProcessPid,
} from "./dev-app-process.mjs";

const roots = [];

function makeManualTimers() {
  const timers = [];
  let scheduled = Promise.withResolvers();
  return {
    set: (callback) => {
      const timer = { callback, cancelled: false, fired: false };
      timers.push(timer);
      scheduled.resolve(timer);
      scheduled = Promise.withResolvers();
      return timer;
    },
    clear: (timer) => {
      timer.cancelled = true;
    },
    pending: () => timers.filter((timer) => !timer.cancelled && !timer.fired).length,
    nextScheduled: () => scheduled.promise,
    fireNext: () => {
      const timer = timers.find((candidate) => !candidate.cancelled && !candidate.fired);
      assert.isDefined(timer);
      timer.fired = true;
      timer.callback();
    },
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

describe("macOS development app process ownership", () => {
  it("keeps launch environment values out of the open command line", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-dev-env-"));
    roots.push(root);
    const environmentFilePath = NodePath.join(root, "environment.json");
    const environment = { PATH: "/usr/bin:/bin", PROVIDER_TOKEN: "secret with 'quotes'" };
    writeMacLaunchEnvironment(environmentFilePath, environment);
    assert.deepEqual(JSON.parse(NodeFS.readFileSync(environmentFilePath, "utf8")), environment);
    assert.throws(() => writeMacLaunchEnvironment(environmentFilePath, {}), /EEXIST/);
    assert.equal(NodeFS.statSync(environmentFilePath).mode & 0o777, 0o600);

    const command = makeMacDevelopmentAppLaunchCommand({
      appBundlePath: "/repo/Scient (Dev).app",
      args: ["--remote-debugging-port=9000"],
      environmentFilePath,
      pidFilePath: "/tmp/electron.pid",
    });
    assert.equal(command.command, "/usr/bin/open");
    assert.equal(command.args[0], "-W");
    assert.notInclude(command.args, "-n");
    assert.include(command.args, "SCIENT_NEXT_DEV_RUNNER_ACTIVE=1");
    assert.include(command.args, "SCIENT_DEV_APP_PID_FILE=/tmp/electron.pid");
    assert.include(command.args, `SCIENT_DEV_APP_ENV_FILE=${environmentFilePath}`);
    assert.notInclude(command.args.join(" "), "PROVIDER_TOKEN");
    assert.notInclude(command.args.join(" "), environment.PROVIDER_TOKEN);
  });

  it("accepts only the PID whose command uses the exact generated Electron binary", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-dev-pid-"));
    roots.push(root);
    const pidFilePath = NodePath.join(root, "electron.pid");
    NodeFS.writeFileSync(pidFilePath, "4321\n");
    const electronBinaryPath = "/repo/Scient (Dev).app/Contents/MacOS/Electron";

    assert.deepEqual(
      readOwnedDevelopmentAppProcess({
        pidFilePath,
        electronBinaryPath,
        inspectCommand: () => `${electronBinaryPath} --flag`,
      }),
      { pid: 4321, command: `${electronBinaryPath} --flag` },
    );
    assert.isNull(
      readOwnedDevelopmentAppProcess({
        pidFilePath,
        electronBinaryPath,
        inspectCommand: () => "/another/worktree/Electron --flag",
      }),
    );
  });

  it("records and resolves only the exact backend child of the owned app", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-dev-backend-pid-"));
    roots.push(root);
    const pidFilePath = NodePath.join(root, "backend.pid");
    writeDevelopmentProcessPid(pidFilePath, 5432);
    assert.equal(NodeFS.readFileSync(pidFilePath, "utf8"), "5432\n");
    assert.equal(NodeFS.statSync(pidFilePath).mode & 0o777, 0o600);

    const commandPrefix = "/repo/Scient.app/Contents/MacOS/Electron /repo/server/dist/bin.mjs";
    const child = findOwnedDevelopmentChildProcess({
      parentPid: 4321,
      commandPrefix,
      inspectChildren: (parentPid) =>
        [
          { pid: 1111, command: `${commandPrefix} --bootstrap-fd 3`, parentPid: 9999 },
          { pid: 5432, command: `${commandPrefix} --bootstrap-fd 3`, parentPid },
        ].filter((candidate) => candidate.parentPid === parentPid),
    });

    assert.deepEqual(child, {
      pid: 5432,
      command: `${commandPrefix} --bootstrap-fd 3`,
      parentPid: 4321,
    });
  });

  it("discovers every process with the exact worktree-owned command prefix", () => {
    const commandPrefix =
      "/repo/apps/desktop/.electron-runtime/Scient.app/Contents/MacOS/Electron --t3code-dev-root=/repo/apps/desktop /repo/apps/desktop/dist-electron/main.cjs";

    assert.deepEqual(
      findOwnedDevelopmentProcesses({
        commandPrefix,
        inspectAllProcesses: () => [
          { pid: 101, command: commandPrefix },
          { pid: 102, command: `${commandPrefix} --remote-debugging-port=9000` },
          {
            pid: 103,
            command:
              "/repo/apps/desktop/.electron-runtime/Scient.app/Contents/MacOS/Electron /repo/apps/server/dist/bin.mjs",
          },
          { pid: 104, command: `/other${commandPrefix}` },
        ],
      }),
      [
        { pid: 101, command: commandPrefix },
        { pid: 102, command: `${commandPrefix} --remote-debugging-port=9000` },
      ],
    );
  });

  it("treats a launcher terminated by a signal as no longer active", () => {
    assert.isTrue(developmentLauncherIsActive({ pid: 7654, exitCode: null, signalCode: null }));
    assert.isFalse(developmentLauncherIsActive({ pid: 7654, exitCode: 0, signalCode: null }));
    assert.isFalse(
      developmentLauncherIsActive({ pid: 7654, exitCode: null, signalCode: "SIGINT" }),
    );
    assert.isFalse(
      developmentLauncherIsActive({ pid: undefined, exitCode: null, signalCode: null }),
    );
  });

  it("coalesces restart requests made during an active restart into one follow-up", async () => {
    const timers = makeManualTimers();
    const releases = [];
    const started = [Promise.withResolvers(), Promise.withResolvers()];
    let restarts = 0;
    const scheduler = createCoalescedRestartScheduler({
      debounceMs: 120,
      setTimer: timers.set,
      clearTimer: timers.clear,
      restart: () => {
        restarts += 1;
        const completion = new Promise((resolve) => releases.push(resolve));
        started[restarts - 1].resolve();
        return completion;
      },
    });

    scheduler.request();
    scheduler.request();
    scheduler.request();
    assert.equal(timers.pending(), 1);
    timers.fireNext();
    await started[0].promise;
    assert.equal(restarts, 1);

    scheduler.request();
    scheduler.request();
    assert.equal(timers.pending(), 0);
    const followUpArmed = timers.nextScheduled();
    releases.shift()();
    await followUpArmed;
    assert.equal(timers.pending(), 1);
    timers.fireNext();
    await started[1].promise;
    assert.equal(restarts, 2);

    releases.shift()();
    await scheduler.close();
    assert.equal(restarts, 2);
  });

  it("waits for an in-flight restart on close and drops pending requests", async () => {
    const timers = makeManualTimers();
    const started = Promise.withResolvers();
    let release;
    let finished = false;
    let restarts = 0;
    let closed = false;
    const scheduler = createCoalescedRestartScheduler({
      debounceMs: 120,
      setTimer: timers.set,
      clearTimer: timers.clear,
      restart: () => {
        restarts += 1;
        return new Promise((resolve) => {
          release = resolve;
          started.resolve();
        }).then(() => {
          // A close that resolves before this real completion violates the scheduler contract.
          assert.isFalse(closed);
          finished = true;
        });
      },
    });

    scheduler.request();
    timers.fireNext();
    await started.promise;
    scheduler.request();

    const closing = scheduler.close().then(() => {
      closed = true;
    });
    assert.isFalse(closed);

    release();
    await closing;
    assert.isTrue(finished);
    assert.equal(timers.pending(), 0);
    scheduler.request();
    assert.equal(timers.pending(), 0);
    assert.equal(restarts, 1);
  });

  it("uses a concise automatic label while keeping stable canonical", () => {
    assert.equal(
      resolveDevelopmentAppDisplayName({}, "/repo/scient-desktop-dev-app-lifecycle-20260824"),
      "Scient (Dev) · dev-app-lifecycle",
    );
    assert.equal(
      resolveDevelopmentAppDisplayName(
        { SCIENT_DEV_APP_ROLE: "stable" },
        "/repo/scient-desktop-main",
      ),
      "Scient (Dev) Stable",
    );
  });
});

describe("createWatchedFileStamps", () => {
  it("ignores events that leave a watched file's size and mtime unchanged", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "watched-stamps-"));
    roots.push(root);
    const bundlePath = NodePath.join(root, "main.cjs");
    NodeFS.writeFileSync(bundlePath, "first");
    const stamps = createWatchedFileStamps([bundlePath]);

    NodeFS.readFileSync(bundlePath);
    assert.isFalse(stamps.changed(bundlePath));

    NodeFS.writeFileSync(bundlePath, "second build");
    assert.isTrue(stamps.changed(bundlePath));
    assert.isFalse(stamps.changed(bundlePath));

    NodeFS.rmSync(bundlePath);
    assert.isTrue(stamps.changed(bundlePath));
  });

  it("compares bytes with the last launch, not with the previous event", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "watched-stamps-"));
    roots.push(root);
    const bundlePath = NodePath.join(root, "main.cjs");
    NodeFS.writeFileSync(bundlePath, "same build");
    const stamps = createWatchedFileStamps([bundlePath]);

    // A bundler rewrite: truncate, then the same bytes with a new mtime.
    NodeFS.writeFileSync(bundlePath, "");
    assert.isTrue(stamps.changed(bundlePath));
    const later = new Date("2030-01-01T00:00:00Z");
    NodeFS.writeFileSync(bundlePath, "same build");
    NodeFS.utimesSync(bundlePath, later, later);
    assert.isTrue(stamps.changed(bundlePath));
    assert.isFalse(stamps.contentChanged());

    NodeFS.writeFileSync(bundlePath, "next build");
    assert.isTrue(stamps.contentChanged());
    stamps.markLaunched();
    assert.isFalse(stamps.contentChanged());

    NodeFS.rmSync(bundlePath);
    assert.isTrue(stamps.contentChanged());
  });

  it("treats a file it cannot read as changed instead of throwing", () => {
    const busy = Object.assign(new Error("busy"), { code: "EBUSY" });
    let failing = false;
    const stamps = createWatchedFileStamps(["/bundle.cjs"], {
      stat: () => {
        if (failing) throw busy;
        return { size: 1, mtimeMs: 1 };
      },
      readFile: () => {
        if (failing) throw busy;
        return Buffer.from("x");
      },
    });
    assert.isFalse(stamps.contentChanged());
    failing = true;
    assert.isTrue(stamps.changed("/bundle.cjs"));
    assert.isTrue(stamps.contentChanged());
    failing = false;
    assert.isTrue(stamps.changed("/bundle.cjs"));
    assert.isFalse(stamps.contentChanged());
  });
});
