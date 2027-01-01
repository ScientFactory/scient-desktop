import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, assert, describe, it } from "vite-plus/test";
import { writeColdHandoff } from "../apps/desktop/scripts/dev-cold-handoff.mjs";

import {
  acquireRunner,
  installDevelopmentAppBundle,
  LOCAL_DEV_APP_NAME,
  LOCAL_DEV_APP_SERVICE_LABEL_PREFIX,
  LOCAL_DEV_APP_SCHEMA,
  makeLocalDevAppLaunchAgentPlist,
  readLocalDevAppMarker,
  resolveLocalDevAppPaths,
  resolveLocalDevAppServiceLabel,
  startAppInBackground,
  stopApp,
  uninstallDevelopmentAppBundle,
  shareDevelopmentIdentity,
  configureFreshUser,
} from "./local-dev-app.mjs";

const roots = [];

function fixture() {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-next-local-dev-test-"));
  roots.push(root);
  const homeDir = NodePath.join(root, "home");
  const repoRoot = NodePath.join(root, "repo");
  const sourceAppBundlePath = NodePath.join(root, "source", `${LOCAL_DEV_APP_NAME}.app`);
  NodeFS.mkdirSync(NodePath.join(sourceAppBundlePath, "Contents", "Resources"), {
    recursive: true,
  });
  NodeFS.writeFileSync(NodePath.join(sourceAppBundlePath, "Contents", "Info.plist"), "fixture");
  return {
    sourceAppBundlePath,
    paths: resolveLocalDevAppPaths({ root: repoRoot, homeDir }),
  };
}

function writeRunnerState(paths, pid = 1234) {
  NodeFS.mkdirSync(paths.runnerDir, { recursive: true });
  NodeFS.writeFileSync(
    paths.runnerStatePath,
    `${JSON.stringify({ schema: LOCAL_DEV_APP_SCHEMA, repoRoot: paths.root, pid })}\n`,
  );
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

describe("local dev app declared Node runtime", () => {
  function runRuntimeCheck(requiredVersion, command) {
    const { paths } = fixture();
    NodeFS.mkdirSync(paths.root, { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(paths.root, "package.json"),
      JSON.stringify({ engines: { node: requiredVersion } }),
    );
    const result = NodeChildProcess.spawnSync(
      process.execPath,
      [NodePath.join(import.meta.dirname, "local-dev-app.mjs"), command],
      {
        encoding: "utf8",
        env: {
          HOME: NodePath.dirname(paths.applicationsDir),
          PATH: process.env.PATH,
          SCIENT_DEV_APP_CHECKOUT: paths.root,
        },
      },
    );
    return { paths, result };
  }

  it("rejects a different runtime before starting anything", () => {
    const { paths, result } = runRuntimeCheck("0.0.0", "start");

    assert.equal(result.status, 1);
    assert.include(result.stderr, "Node 0.0.0");
    assert.include(result.stderr, process.version);
    assert.isFalse(NodeFS.existsSync(paths.runnerDir));
    assert.isFalse(NodeFS.existsSync(paths.appBundlePath));
  });
});

describe("local dev app installation", () => {
  it("restores the previous owned app when registration fails", () => {
    const { sourceAppBundlePath, paths } = fixture();
    installDevelopmentAppBundle({ sourceAppBundlePath, paths });
    const infoPath = NodePath.join(sourceAppBundlePath, "Contents", "Info.plist");
    NodeFS.writeFileSync(infoPath, "replacement");

    assert.throws(
      () =>
        installDevelopmentAppBundle({
          sourceAppBundlePath,
          paths,
          register: () => {
            throw new Error("registration failed");
          },
        }),
      /registration failed/,
    );
    assert.equal(
      NodeFS.readFileSync(NodePath.join(paths.appBundlePath, "Contents", "Info.plist"), "utf8"),
      "fixture",
    );
  });

  it("never deletes an unexpected app that races the staged commit", () => {
    const { sourceAppBundlePath, paths } = fixture();
    installDevelopmentAppBundle({ sourceAppBundlePath, paths });

    assert.throws(() =>
      installDevelopmentAppBundle({
        sourceAppBundlePath,
        paths,
        commitStagedApp: (_source, target) => {
          NodeFS.mkdirSync(target, { recursive: true });
          NodeFS.writeFileSync(NodePath.join(target, "unexpected"), "preserve me");
          const error = new Error("target raced");
          error.code = "EEXIST";
          throw error;
        },
      }),
    );

    assert.equal(
      NodeFS.readFileSync(NodePath.join(paths.appBundlePath, "unexpected"), "utf8"),
      "preserve me",
    );
    const backupName = NodeFS.readdirSync(paths.applicationsDir).find((name) =>
      name.startsWith(`${LOCAL_DEV_APP_NAME}.app.backup-`),
    );
    assert.isDefined(backupName);
    assert.equal(
      NodeFS.readFileSync(
        NodePath.join(paths.applicationsDir, backupName, "Contents", "Info.plist"),
        "utf8",
      ),
      "fixture",
    );
  });

  it("refuses to overwrite an unrecognized application", () => {
    const { sourceAppBundlePath, paths } = fixture();
    NodeFS.mkdirSync(paths.appBundlePath, { recursive: true });

    assert.throws(
      () => installDevelopmentAppBundle({ sourceAppBundlePath, paths }),
      /Refusing to replace unrecognized application/,
    );
  });

  it("requires explicit replacement when another checkout owns the launcher", () => {
    const first = fixture();
    installDevelopmentAppBundle(first);
    const secondPaths = resolveLocalDevAppPaths({
      root: `${first.paths.root}-other`,
      homeDir: NodePath.dirname(first.paths.applicationsDir),
    });

    assert.throws(
      () =>
        installDevelopmentAppBundle({
          sourceAppBundlePath: first.sourceAppBundlePath,
          paths: secondPaths,
        }),
      /belongs to/,
    );

    installDevelopmentAppBundle({
      sourceAppBundlePath: first.sourceAppBundlePath,
      paths: secondPaths,
      replace: true,
    });
    assert.equal(readLocalDevAppMarker(secondPaths)?.repoRoot, secondPaths.root);
  });

  it("uninstalls only the launcher owned by the current checkout", () => {
    const { sourceAppBundlePath, paths } = fixture();
    installDevelopmentAppBundle({ sourceAppBundlePath, paths });

    assert.isTrue(uninstallDevelopmentAppBundle(paths));
    assert.isFalse(NodeFS.existsSync(paths.appBundlePath));
    assert.isFalse(uninstallDevelopmentAppBundle(paths));
  });
});

describe("local dev app background service", () => {
  it("gives every checkout and role a deterministic distinct service label", () => {
    const first = resolveLocalDevAppServiceLabel("/tmp/one", "candidate");
    const repeated = resolveLocalDevAppServiceLabel("/tmp/one", "candidate");
    const second = resolveLocalDevAppServiceLabel("/tmp/two", "candidate");
    const stable = resolveLocalDevAppServiceLabel("/tmp/one", "stable");

    assert.equal(first, repeated);
    assert.notEqual(first, second);
    assert.notEqual(first, stable);
    assert.isTrue(first.startsWith(`${LOCAL_DEV_APP_SERVICE_LABEL_PREFIX}.candidate.`));
  });

  it("launches the exact Node runner with only required non-secret environment", () => {
    const { paths } = fixture();
    const plist = makeLocalDevAppLaunchAgentPlist({
      paths,
      nodePath: "/opt/scient/node",
      environment: {
        HOME: "/Users/tester",
        PATH: "/opt/scient/bin:/usr/bin",
        npm_execpath: "/opt/scient/pnpm.cjs",
        SECRET_TOKEN: "must-not-be-persisted",
      },
    });

    assert.include(plist, `<string>${paths.serviceLabel}</string>`);
    assert.include(plist, "<string>/opt/scient/node</string>");
    assert.include(plist, `<string>${paths.root}/scripts/local-dev-app.mjs</string>`);
    assert.include(plist, "<string>run</string>");
    assert.include(plist, "<key>npm_execpath</key>");
    assert.notInclude(plist, "SECRET_TOKEN");
    assert.notInclude(plist, "must-not-be-persisted");
    assert.include(plist, "<string>Interactive</string>");
    assert.include(plist, "<key>SCIENT_DEV_APP_BACKGROUND_SERVICE</key>\n    <string>1</string>");
  });

  it("excludes only the validated cold receiver when taking managed ownership", async () => {
    const { paths } = fixture();
    NodeFS.mkdirSync(NodePath.dirname(paths.markerPath), { recursive: true });
    NodeFS.writeFileSync(
      paths.markerPath,
      JSON.stringify({ schema: LOCAL_DEV_APP_SCHEMA, repoRoot: paths.root }),
    );
    const coldStart = "Mon Sep 29 12:00:00 2026";
    const coldPid = 1234;
    const { path } = writeColdHandoff({
      stateRoot: paths.stateRoot,
      root: paths.root,
      role: paths.role,
      coldPid,
      coldStart,
      files: [],
    });
    const binary = NodePath.join(paths.appBundlePath, "Contents", "MacOS", "Electron");
    const spawnSync = (_command, args) => {
      if (args[0] === "-p")
        return { status: 0, stdout: args[3] === "command=" ? `${binary}\n` : `${coldStart}\n` };
      if (args[0] === "print") return { status: 1, stdout: "", stderr: "" };
      return { status: 0, stdout: "", stderr: "" };
    };
    const result = await startAppInBackground({
      paths,
      platform: "darwin",
      coldHandoffPath: path,
      spawnSync,
      clearRunner: () => null,
      resolveOwnedApp: () => ({ pid: coldPid }),
      resolveOwnedApps: () => [{ pid: coldPid }],
      prepareAppBundle: () => assert.fail("A running bundle must not be re-signed"),
      writeLine: () => undefined,
    });
    assert.deepEqual(result, { status: "started" });
    assert.include(
      NodeFS.readFileSync(paths.servicePlistPath, "utf8"),
      "SCIENT_DEV_COLD_CLAIM_PATH",
    );

    const second = writeColdHandoff({
      stateRoot: paths.stateRoot,
      root: paths.root,
      role: paths.role,
      coldPid,
      coldStart,
      files: [],
    });
    let failure;
    try {
      await startAppInBackground({
        paths,
        platform: "darwin",
        coldHandoffPath: second.path,
        spawnSync,
        clearRunner: () => null,
        resolveOwnedApp: () => ({ pid: coldPid }),
        resolveOwnedApps: () => [{ pid: coldPid }, { pid: 9999 }],
        prepareAppBundle: () => assert.fail("A second process must block handoff"),
        writeLine: () => undefined,
      });
    } catch (error) {
      failure = error;
    }
    assert.match(String(failure), /already running/u);
  });

  it("does not launch the service when the app bundle cannot be prepared", async () => {
    const { paths } = fixture();
    const calls = [];

    let failure;
    try {
      await startAppInBackground({
        paths,
        platform: "darwin",
        spawnSync: (command, args) => {
          calls.push(args[0]);
          return { status: args[0] === "print" ? 1 : 0, stdout: "", stderr: "" };
        },
        prepareAppBundle: () => {
          throw new Error("Signing failed: Operation not permitted");
        },
        writeLine: () => undefined,
      });
    } catch (error) {
      failure = error;
    }

    assert.match(String(failure), /Operation not permitted/u);
    assert.notInclude(calls, "bootstrap");
    assert.isFalse(NodeFS.existsSync(paths.servicePlistPath));
  });
});

describe("local dev app runner lifecycle", () => {
  it("does not acquire a second runner while the recorded runner matches", () => {
    const { paths } = fixture();
    writeRunnerState(paths);

    const result = acquireRunner(paths, { matchesRunner: () => true });

    assert.isFalse(result.acquired);
    assert.equal(result.state.pid, 1234);
  });

  it("returns the winning runner when stale-lock recovery races", () => {
    const { paths } = fixture();
    writeRunnerState(paths, 1234);
    let attempts = 0;

    const result = acquireRunner(paths, {
      matchesRunner: (pid) => pid === 5678,
      makeRunnerDirectory: () => {
        attempts += 1;
        if (attempts === 2) writeRunnerState(paths, 5678);
        const error = new Error("already exists");
        error.code = "EEXIST";
        throw error;
      },
    });

    assert.isFalse(result.acquired);
    assert.equal(result.state.pid, 5678);
    assert.equal(attempts, 2);
  });

  it("signals only the validated runner PID", async () => {
    const { paths } = fixture();
    writeRunnerState(paths);
    const signals = [];

    await stopApp({
      paths,
      matchesRunner: () => true,
      killProcess: (...args) => signals.push(args),
      waitUntilStopped: async () => true,
      unloadService: () => false,
      writeLine: () => {},
    });

    assert.deepEqual(signals, [[1234, "SIGTERM"]]);
  });

  it("stops every same-worktree app even when the shared PID file missed them", async () => {
    const { paths } = fixture();
    const signals = [];

    await stopApp({
      paths,
      matchesRunner: () => false,
      killProcess: (...args) => signals.push(args),
      resolveOwnedApp: () => null,
      resolveOwnedBackend: () => null,
      resolveOwnedApps: () => [
        { pid: 2222, command: "/owned/Electron --t3code-dev-root=/owned" },
        { pid: 4444, command: "/owned/Electron --t3code-dev-root=/owned" },
      ],
      resolveOwnedBackends: () => [{ pid: 3333, command: "/owned/Electron server/bin.mjs" }],
      waitUntilStopped: async () => true,
      unloadService: () => false,
      writeLine: () => {},
    });

    assert.deepEqual(signals, [
      [2222, "SIGTERM"],
      [4444, "SIGTERM"],
      [3333, "SIGTERM"],
    ]);
  });

  it("fails instead of reporting success when owned processes survive SIGKILL", async () => {
    const { paths } = fixture();
    writeRunnerState(paths);
    const signals = [];
    const lines = [];
    let unloads = 0;
    let failure;

    try {
      await stopApp({
        paths,
        matchesRunner: () => true,
        killProcess: (...args) => signals.push(args),
        resolveOwnedApp: () => ({ pid: 2222, command: "/owned/Electron" }),
        resolveOwnedBackend: () => null,
        resolveOwnedApps: () => [],
        resolveOwnedBackends: () => [],
        waitUntilStopped: async () => false,
        unloadService: () => {
          unloads += 1;
          return false;
        },
        writeLine: (line) => lines.push(line),
      });
    } catch (error) {
      failure = error;
    }

    assert.instanceOf(failure, Error);
    assert.equal(
      failure.message,
      `Could not stop every owned ${LOCAL_DEV_APP_NAME} process for ${paths.root}; some are still running.`,
    );
    assert.deepEqual(signals, [
      [2222, "SIGTERM"],
      [1234, "SIGTERM"],
      [2222, "SIGKILL"],
      [1234, "SIGKILL"],
    ]);
    assert.equal(unloads, 1);
    assert.deepEqual(lines, []);
  });
});

describe("local dev app identity", () => {
  const identity = (importDevIdentity) => async () => ({
    importDevIdentity,
    describeImport: (result) =>
      result.status === "imported" ? `copied ${String(result.secrets)}` : undefined,
  });

  it("copies into this checkout's dev state and never stops the app from starting", async () => {
    const lines = [];
    const targets = [];
    await shareDevelopmentIdentity(
      { stateRoot: "/repo/.scient-next" },
      {
        loadIdentity: identity(async ({ targetStateDir }) => {
          targets.push(targetStateDir);
          return { status: "imported", secrets: 3 };
        }),
        writeLine: (line) => lines.push(line),
      },
    );
    assert.deepEqual(targets, [NodePath.join("/repo/.scient-next", "scient-next-dev")]);
    assert.deepEqual(lines, ["copied 3"]);

    await shareDevelopmentIdentity(
      { stateRoot: "/repo/.scient-next" },
      {
        loadIdentity: identity(async () => {
          throw new Error("disk full");
        }),
        writeLine: (line) => lines.push(line),
      },
    );
    assert.match(lines[1], /Could not copy your dev identity \(disk full\)/u);

    // The stable controller's copy of this launcher has no identity module.
    await shareDevelopmentIdentity(
      { stateRoot: "/repo/.scient-next" },
      {
        loadIdentity: async () => {
          throw new Error("Cannot find module");
        },
        writeLine: (line) => lines.push(line),
      },
    );
    assert.equal(lines.length, 2);
  });

  it("reports drift for protected launches and respects the identity opt-out", async () => {
    const lines = [];
    for (const status of ["protected", "disabled"]) {
      await shareDevelopmentIdentity(
        { stateRoot: "/repo/.scient-next" },
        {
          loadIdentity: async () => ({
            importDevIdentity: async () => ({ status }),
            describeImport: () => undefined,
            identityUpdateNotice: async () => "Update available",
          }),
          writeLine: (line) => lines.push(line),
        },
      );
    }
    assert.deepEqual(lines, ["Update available"]);
  });

  it("shows on screen what needs the owner, once per change", async () => {
    const { paths } = fixture();
    NodeFS.mkdirSync(paths.stateRoot, { recursive: true });
    const shown = [];
    const start = (result, problem) =>
      shareDevelopmentIdentity(paths, {
        loadIdentity: async () => ({
          importDevIdentity: async () => ({ refreshNotice: "2 new connectors", ...result }),
          describeImport: () => undefined,
          sharedSignInProblem: async () => {
            if (problem instanceof Error) throw problem;
            return problem;
          },
        }),
        writeLine: () => {},
        notify: (message) => shown.push(message),
      });
    await start({ status: "imported", newNotice: true });
    await start({ status: "imported", newNotice: false });
    await start({ status: "imported", newNotice: false }, "Not running");
    await start({ status: "imported", newNotice: false }, "Not running");
    await start({ status: "disabled" }, "Not running");
    assert.equal(shown.length, 2);
    assert.match(shown[0], /2 new connectors.*refresh --apply/u);
    assert.equal(shown[1], "Not running");
    await start({ status: "imported" });
    await start({ status: "imported" }, "Not running");
    assert.deepEqual(shown.slice(2), ["Not running"]);
    await start({ status: "imported" }, new Error("Could not check"));
  });

  it("does not start the identity home while a seed fills it", async () => {
    let error;
    try {
      await shareDevelopmentIdentity(
        { stateRoot: "/home/.scient-next" },
        { loadIdentity: identity(async () => ({ status: "home-seeding" })), writeLine: () => {} },
      );
    } catch (cause) {
      error = cause;
    }
    assert.match(String(error), /seed is filling this identity home/u);
  });
});

describe("fresh development user", () => {
  it("keeps a fresh checkout separate on restart and leaves automatic Agent installation off", () => {
    const { paths } = fixture();
    const env = {};
    configureFreshUser(paths, true, env);
    assert.deepEqual(env, { SCIENT_DEV_FRESH_USER: "1", SCIENT_DEV_IDENTITY: "off" });
    const restart = {};
    configureFreshUser(paths, false, restart);
    assert.deepEqual(restart, env);
    assert.equal(
      JSON.parse(
        NodeFS.readFileSync(
          NodePath.join(paths.stateRoot, "provider-runtimes/.background/scient-agent.json"),
          "utf8",
        ),
      ).userStopped,
      true,
    );
    assert.throws(() => configureFreshUser(paths, true, {}), /unused checkout/);
  });
  it("refuses populated or stable profiles and leaves normal restarts alone", () => {
    const { paths } = fixture();
    NodeFS.mkdirSync(NodePath.join(paths.stateRoot, "scient-next-dev"), { recursive: true });
    assert.throws(() => configureFreshUser(paths, true, {}), /unused checkout/);
    assert.throws(() => configureFreshUser({ ...paths, role: "stable" }, true, {}), /candidate/);
    const env = {};
    configureFreshUser(paths, false, env);
    assert.deepEqual(env, {});
  });
});
