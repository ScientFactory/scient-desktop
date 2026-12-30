import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, assert, describe, it } from "vite-plus/test";

import {
  createWatchedFileStamps,
  findOwnedDevelopmentChildProcess,
  findOwnedDevelopmentProcesses,
  makeMacDevelopmentAppLaunchCommand,
  readOwnedDevelopmentAppProcess,
  resolveDevelopmentAppDisplayName,
  writeMacLaunchEnvironment,
  writeDevelopmentProcessPid,
} from "./dev-app-process.mjs";

const roots = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

describe("the name of a development candidate", () => {
  it.each([
    ["/repos/worktrees/scient-desktop-sessions-1228", "Scient (Dev) · sessions-1228"],
    ["/repos/worktrees/scient-desktop-office-20261230", "Scient (Dev) · office"],
    ["/repos/worktrees/whatsapp-connections", "Scient (Dev) · whatsapp-connections"],
    [
      "/worktrees/ScientFactory/claude-office-excel-202-9c288bdd8efb957a/scient-desktop",
      "Scient (Dev) · claude-office-excel-202",
    ],
    ["/repos/ScientFactory/scient-desktop", "Scient (Dev)"],
  ])("comes from its worktree: %s", (root, name) => {
    assert.equal(resolveDevelopmentAppDisplayName({}, root), name);
  });
});

describe("macOS development app process ownership", () => {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Windows has no ps.
  it.skipIf(process.platform === "win32")("reads an app's name whatever the locale", () => {
    // The locale is read when the module loads, so another process does it.
    const module = JSON.stringify(new URL("./dev-app-process.mjs", import.meta.url).href);
    const script = `const m = await import(${module});
      const own = m.inspectProcesses().find(({ pid }) => pid === process.pid);
      console.log(JSON.stringify([m.inspectProcessCommand(process.pid), own.command]));`;
    const { stdout } = NodeChildProcess.spawnSync(
      process.execPath,
      ["--input-type=module", "-e", script, "Scient (Dev) · office"],
      { encoding: "utf8", env: { PATH: process.env.PATH, LC_ALL: "C" } },
    );
    for (const command of JSON.parse(stdout)) assert.include(command, "Scient (Dev) · office");
  });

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
