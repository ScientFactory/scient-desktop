import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeVM from "node:vm";

import { assert, describe, it } from "vite-plus/test";
// SCIENT-FORK:START scient-dev-app
import {
  CONVERSATION_FILE_TYPE,
  macConversationDocumentTypes,
  macConversationExportedTypes,
} from "./conversation-file-type.mjs";
import {
  SCIENT_DEV_APP_BACKGROUND_SERVICE_ENV,
  SCIENT_DEV_APP_FAILURE_FILE_ENV,
} from "./dev-app-bundle.mjs";
import {
  createCoalescedRestartScheduler,
  developmentLauncherIsActive,
  findOwnedDevelopmentProcesses,
  makeMacDevelopmentAppLaunchCommand,
} from "./dev-app-process.mjs";

import {
  makeDevelopmentCommandScript,
  makeDevelopmentCodeSigningCommand,
  hasValidDevelopmentCodeIdentity,
  makeDevelopmentEnvironmentScript,
  makeDevelopmentLauncherScript,
  developmentBootstrapConfig,
  developmentBootstrapEnvironment,
  developmentBootstrapPackageName,
  resolveDevelopmentCodeSigningIdentity,
  resolveElectronBinaryPath,
  resolveDevelopmentAppDisplayName,
  resolveMacBundleInfoPlistStrings,
  resolveMacLauncherPaths,
  resolveMacDevelopmentBundleExecutable,
  writeDevelopmentLauncherScript,
} from "./electron-launcher.mjs";

describe("electron development launcher", () => {
  it("gives the canonical launcher a distinct stable display name", () => {
    assert.equal(resolveDevelopmentAppDisplayName({}, "/repo/scient-desktop"), "Scient (Dev)");
    assert.equal(
      resolveDevelopmentAppDisplayName({}, "/repo/scient-desktop-voice-model-management-20260824"),
      "Scient (Dev) · voice-model-management",
    );
    assert.equal(
      resolveDevelopmentAppDisplayName({ SCIENT_DEV_APP_ROLE: "stable" }),
      "Scient (Dev) Stable",
    );
  });
  // SCIENT-FORK:END scient-dev-app

  it("uses captured values only as fallbacks for a live runner environment", () => {
    const environmentScript = makeDevelopmentEnvironmentScript({
      VITE_DEV_SERVER_URL: "http://127.0.0.1:8526",
      T3CODE_PORT: "16566",
      T3CODE_HOME: "/tmp/t3",
      T3CODE_OTLP_PROTOCOL: "http/protobuf",
    });

    assert.include(
      environmentScript,
      "if [ -z \"${VITE_DEV_SERVER_URL:-}\" ]; then export VITE_DEV_SERVER_URL='http://127.0.0.1:8526'; fi",
    );
    assert.include(
      environmentScript,
      "if [ -z \"${T3CODE_OTLP_PROTOCOL:-}\" ]; then export T3CODE_OTLP_PROTOCOL='http/protobuf'; fi",
    );
    assert.notInclude(environmentScript, "\nexport VITE_DEV_SERVER_URL=");
  });

  it("keeps the launcher script free of volatile environment values", () => {
    const script = makeDevelopmentLauncherScript({
      electronBinaryPath: "/repo/node_modules/electron/Electron",
      mainEntryPath: "/repo/apps/desktop/dist-electron/main.cjs",
      desktopRoot: "/repo/apps/desktop",
      environmentFilePath: "/repo/apps/desktop/.electron-runtime/dev-environment.sh",
    });

    assert.include(
      script,
      "if [ -f '/repo/apps/desktop/.electron-runtime/dev-environment.sh' ]; then . '/repo/apps/desktop/.electron-runtime/dev-environment.sh'; fi",
    );
    // SCIENT-FORK:START scient-dev-app
    assert.notInclude(script, "\nexport VITE_DEV_SERVER_URL=");
    assert.include(script, 'if [ "${SCIENT_NEXT_DEV_RUNNER_ACTIVE:-}" != "1" ]; then');
    assert.include(script, 'run-scient-next-dev.command" "$@"');
    assert.include(script, 'if [ -n "${SCIENT_DEV_APP_ENV_FILE:-}" ]; then');
    assert.include(script, '. "$SCIENT_DEV_APP_ENV_FILE"');
    assert.include(script, 'mv -f "$dev_pid_file_tmp" "$SCIENT_DEV_APP_PID_FILE"');
    assert.notInclude(script, "osascript");
    assert.notInclude(script, "open -a Terminal");
    assert.include(script, "run-scient-next-dev.command");
    assert.notInclude(script, "VITE_DEV_SERVER_URL");
    assert.include(
      script,
      "exec '/repo/node_modules/electron/Electron' --t3code-dev-root='/repo/apps/desktop' '/repo/apps/desktop/dist-electron/main.cjs' \"$@\"",
    );
  });

  it("uses an explicit development signing identity before the first available certificate", () => {
    assert.equal(
      resolveDevelopmentCodeSigningIdentity({
        environment: { SCIENT_DEV_CODESIGN_IDENTITY: "EXPLICIT" },
        spawnSync: () => assert.fail("security should not be called"),
      }),
      "EXPLICIT",
    );
    assert.equal(
      resolveDevelopmentCodeSigningIdentity({
        environment: {},
        spawnSync: () => ({
          status: 0,
          stdout: '  1) 0123456789ABCDEF0123456789ABCDEF01234567 "Apple Development: Example"\n',
        }),
      }),
      "0123456789ABCDEF0123456789ABCDEF01234567",
    );
  });

  it("delegates complete bundle signing to Electron's maintained macOS signer", () => {
    assert.deepEqual(
      makeDevelopmentCodeSigningCommand({
        appBundlePath: "/runtime/Scient (Dev).app",
        identity: "APPLE-DEVELOPMENT-IDENTITY",
        signerScriptPath: "/repo/apps/desktop/scripts/sign-development-app.mjs",
      }),
      {
        command: process.execPath,
        args: [
          "/repo/apps/desktop/scripts/sign-development-app.mjs",
          "/runtime/Scient (Dev).app",
          "APPLE-DEVELOPMENT-IDENTITY",
        ],
      },
    );
  });

  it("verifies deep strict seals and the expected signed identifier with codesign", () => {
    assert.isTrue(
      hasValidDevelopmentCodeIdentity("/runtime/Scient (Dev).app", {
        bundleId: "com.scientfactory.scient.next.dev.controlled",
        spawnSync: (command, args, options) => {
          assert.equal(command, "/usr/bin/codesign");
          assert.deepEqual(args, [
            "--verify",
            "--deep",
            "--strict",
            "--test-requirement",
            '=identifier "com.scientfactory.scient.next.dev.controlled"',
            "/runtime/Scient (Dev).app",
          ]);
          assert.deepEqual(options, { encoding: "utf8" });
          return { status: 0, stdout: "", stderr: "" };
        },
      }),
    );
  });

  it("refuses failed or uncompleted native identity verification", () => {
    for (const status of [1, null]) {
      assert.isFalse(
        hasValidDevelopmentCodeIdentity("/runtime/Scient (Dev).app", {
          spawnSync: () => ({ status, stdout: "", stderr: "" }),
        }),
      );
    }
  });

  it("retains ad hoc fallback when no development signing certificate exists", () => {
    assert.equal(
      resolveDevelopmentCodeSigningIdentity({
        environment: {},
        spawnSync: () => ({ status: 0, stdout: "  0 valid identities found\n" }),
      }),
      "-",
    );
  });

  it("pins the clickable launcher to its checkout and installation runtime", () => {
    const script = makeDevelopmentCommandScript({
      desktopRoot: "/repo/apps/desktop",
      environment: {
        npm_execpath: "/tool/pnpm.cjs",
        SCIENT_DEV_APP_ROLE: "stable",
        SCIENT_NEXT_HOME: "/tmp/scient-dev-stable",
      },
    });

    assert.include(script, "cd '/repo'");
    assert.include(script, process.execPath);
    assert.include(script, `export PATH='${NodePath.dirname(process.execPath)}':"$PATH"`);
    assert.include(script, "export SCIENT_DEV_APP_ROLE='stable'");
    assert.include(
      script,
      "'/tmp/scient-dev-stable/controller/scripts/dev-app/controller.mjs' open",
    );
    assert.notInclude(script, "dev:app:start");
    assert.include(script, "export SCIENT_NEXT_HOME='/tmp/scient-dev-stable'");
    assert.include(script, "/tmp/scient-dev-stable/local-dev-app.log");
    assert.include(
      script,
      "/tmp/scient-dev-stable/local-dev-app-runtime/conversation-open-arguments.bin",
    );
    assert.include(script, 'printf \'%s\\0\' "$@" > "$conversation_args_tmp"');
    assert.include(script, "2>&1");
  });

  it("starts a candidate through its own checkout's pnpm script", () => {
    const script = makeDevelopmentCommandScript({
      desktopRoot: "/repo/apps/desktop",
      environment: { npm_execpath: "/tool/pnpm.cjs" },
    });

    assert.include(script, "'/tool/pnpm.cjs' dev:app:start");
    assert.include(script, NodePath.resolve("/repo", ".scient-next", "local-dev-app.log"));
  });
  // SCIENT-FORK:END scient-dev-app

  it("repairs Electron before loading the package entrypoint", () => {
    const calls = [];
    const electronPath = resolveElectronBinaryPath({
      ensureRuntime: () => {
        calls.push("ensure");
      },
      createRequire: () => (specifier) => {
        calls.push(`require:${specifier}`);
        return "/repo/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron";
      },
      moduleUrl: import.meta.url,
    });

    assert.equal(
      electronPath,
      "/repo/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron",
    );
    assert.deepEqual(calls, ["ensure", "require:electron"]);
  });

  it("keeps the native Electron executable name inside the branded macOS bundle", () => {
    const paths = resolveMacLauncherPaths(
      // SCIENT-FORK:START scient-dev-app
      "/repo/apps/desktop/.electron-runtime/Scient (Dev).app",
      "Scient (Dev)",
    );

    assert.equal(paths.launcherExecutableName, "Scient (Dev) Launcher");
    assert.equal(
      paths.launcherBinaryPath,
      "/repo/apps/desktop/.electron-runtime/Scient (Dev).app/Contents/MacOS/Scient (Dev) Launcher",
    );
    assert.equal(
      paths.runtimeElectronBinaryPath,
      "/repo/apps/desktop/.electron-runtime/Scient (Dev).app/Contents/MacOS/Electron",
      // SCIENT-FORK:END scient-dev-app
    );

    const script = makeDevelopmentLauncherScript({
      electronBinaryPath: paths.runtimeElectronBinaryPath,
      mainEntryPath: "/repo/apps/desktop/dist-electron/main.cjs",
      desktopRoot: "/repo/apps/desktop",
      environmentFilePath: "/repo/apps/desktop/.electron-runtime/dev-environment.sh",
    });
    assert.include(
      script,
      // SCIENT-FORK:START scient-dev-app
      "exec '/repo/apps/desktop/.electron-runtime/Scient (Dev).app/Contents/MacOS/Electron'",
    );
    assert.notInclude(script, "node_modules/electron");
    assert.equal(
      resolveMacDevelopmentBundleExecutable("/repo/Scient (Dev).app"),
      "/repo/Scient (Dev).app/Contents/MacOS/Electron",
    );
    assert.equal(resolveMacBundleInfoPlistStrings("Electron").CFBundleExecutable, "Electron");
  });

  it("keeps the signed native bootstrap static and the launch environment private outside it", () => {
    assert.deepEqual(
      developmentBootstrapConfig({
        desktopRoot: "/repo/apps/desktop",
        role: "candidate",
        stateRoot: "/repo/.scient-next",
        nodePath: "/opt/node",
        fallbackEnvironmentPath: "/repo/apps/desktop/.electron-runtime/dev-environment.json",
      }),
      {
        repoRoot: "/repo",
        mainEntryPath: "/repo/apps/desktop/dist-electron/main.cjs",
        role: "candidate",
        stateRoot: "/repo/.scient-next",
        nodePath: "/opt/node",
        fallbackEnvironmentPath: "/repo/apps/desktop/.electron-runtime/dev-environment.json",
      },
    );
    assert.deepEqual(
      developmentBootstrapEnvironment({
        VITE_DEV_SERVER_URL: "http://127.0.0.1:5733",
        SECRET_TOKEN: "not copied",
      }),
      { VITE_DEV_SERVER_URL: "http://127.0.0.1:5733" },
    );
  });

  it("names each bundle identity's keychain entry separately", () => {
    // macOS asks for the login password when an app reads a keychain entry
    // another app created, so candidates must not share one.
    const first = developmentBootstrapPackageName("scientdesktopfeaturea20261002");
    const second = developmentBootstrapPackageName("scientdesktopfeatureb20261002");
    assert.equal(first, "scient-next-dev-scientdesktopfeaturea20261002");
    assert.notEqual(first, second);
    assert.equal(developmentBootstrapPackageName(""), "scient-next-dev-local");
    // The same checkout keeps its entry, and with it what it encrypted, across rebuilds.
    assert.equal(developmentBootstrapPackageName("scientdesktopfeaturea20261002"), first);
  });

  it("gives each macOS bundle its own .scic document type with the shared MIME identity", () => {
    assert.deepEqual(macConversationDocumentTypes({ isDevelopment: true }), [
      {
        CFBundleTypeName: "Scient Conversation",
        CFBundleTypeExtensions: ["scic"],
        CFBundleTypeRole: "Viewer",
        CFBundleTypeIconFile: "icon.icns",
        LSItemContentTypes: [CONVERSATION_FILE_TYPE.macUti],
        LSHandlerRank: "Alternate",
      },
    ]);
    assert.equal(macConversationDocumentTypes()[0].LSHandlerRank, "Default");
    assert.equal(
      macConversationExportedTypes()[0].UTTypeIdentifier,
      "com.scientfactory.scient.conversation",
    );
    assert.deepEqual(macConversationExportedTypes()[0].UTTypeTagSpecification, {
      "public.filename-extension": ["scic"],
      "public.mime-type": [CONVERSATION_FILE_TYPE.mediaType],
    });
  });

  it("restores execute permissions on an unchanged launcher", () => {
    const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-launcher-"));
    const launcherPath = NodePath.join(directory, "Scient.app", "Contents", "MacOS", "Launcher");
    const startCommandPath = NodePath.join(directory, "Scient.app.start.command");
    try {
      writeDevelopmentLauncherScript(launcherPath, "/runtime/Electron", { startCommandPath });
      NodeFS.chmodSync(launcherPath, 0o644);

      assert.isFalse(
        writeDevelopmentLauncherScript(launcherPath, "/runtime/Electron", { startCommandPath }),
      );
      assert.equal(NodeFS.statSync(launcherPath).mode & 0o777, 0o755);
    } finally {
      NodeFS.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("keeps launch-dependent start details outside the signed bundle", () => {
    const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-launcher-"));
    const appBundlePath = NodePath.join(directory, "Scient.app");
    const launcherPath = NodePath.join(appBundlePath, "Contents", "MacOS", "Launcher");
    const startCommandPath = NodePath.join(directory, "Scient.app.start.command");
    const previousExecPath = process.env.npm_execpath;
    try {
      process.env.npm_execpath = "/tool/pnpm-a.cjs";
      writeDevelopmentLauncherScript(launcherPath, "/runtime/Electron", { startCommandPath });
      // A launch from another shell or pnpm install must not touch the bundle.
      process.env.npm_execpath = "/tool/pnpm-b.cjs";
      assert.isFalse(
        writeDevelopmentLauncherScript(launcherPath, "/runtime/Electron", { startCommandPath }),
      );

      assert.include(NodeFS.readFileSync(startCommandPath, "utf8"), "/tool/pnpm-b.cjs");
      const bundledCommand = NodeFS.readFileSync(
        NodePath.join(appBundlePath, "Contents", "Resources", "run-scient-next-dev.command"),
        "utf8",
      );
      assert.notInclude(bundledCommand, "pnpm-");
      assert.include(bundledCommand, startCommandPath);
    } finally {
      if (previousExecPath === undefined) delete process.env.npm_execpath;
      else process.env.npm_execpath = previousExecPath;
      NodeFS.rmSync(directory, { recursive: true, force: true });
    }
  });
});

// Supply inert imports so the real startup runs without launching Electron or signalling processes.
// Scient's launcher owns processes by command prefix, not pkill, so its stubs differ from T3's.
async function runDevElectronStartup({
  desktopDir = "/repo/apps/desktop",
  processes = [],
  signals = [],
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
      URL,
      ...makeFakeClock(),
      process: {
        env: {
          VITE_DEV_SERVER_URL: "http://localhost:1234",
          SCIENT_LOCAL_DEV_APP_MANAGED: "1",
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

it("dev supervisor stops Electron and exits once its parent process goes away", async () => {
  const clock = makeFakeClock();
  let ppid = 4242;
  const exitCodes = [];
  const appSignals = [];
  await runDevElectronStartup({
    ...clock,
    // SCIENT-FORK:START scient-dev-app — run Scient's real restart scheduler on the fake clock.
    NodeOS: { platform: () => "linux" },
    resolveDevProtocolClient: () => null,
    createCoalescedRestartScheduler: (input) =>
      createCoalescedRestartScheduler({
        ...input,
        setTimer: clock.setTimeout,
        clearTimer: clock.clearTimeout,
      }),
    // SCIENT-FORK:END scient-dev-app
    spawn: () => {
      const app = new NodeEvents.EventEmitter();
      app.pid = 5151;
      app.kill = (signal) => {
        appSignals.push(signal);
        app.emit("exit", null, signal);
      };
      return app;
    },
    process: {
      env: { VITE_DEV_SERVER_URL: "http://localhost:1234" },
      execPath: "node",
      pid: 4343,
      get ppid() {
        return ppid;
      },
      once: () => undefined,
      exit: (code) => {
        exitCodes.push(code);
      },
    },
  });

  await clock.advance(5_000);
  assert.deepEqual(appSignals, [], "supervisor stopped Electron while its parent was alive");

  // The launching process died without signalling us; the OS reparented the supervisor.
  ppid = 1;
  await clock.advance(5_000);

  assert.include(
    appSignals,
    "SIGTERM",
    "supervisor kept Electron running after its parent process went away",
  );
  assert.lengthOf(exitCodes, 1, "supervisor did not exit after its parent process went away");
});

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
