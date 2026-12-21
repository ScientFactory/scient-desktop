import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "vite-plus/test";

import {
  hasValidDevelopmentCodeIdentity,
  verifyDevelopmentCredentials,
  developmentBootstrapEnvironment,
  developmentBootstrapConfig,
  developmentBootstrapPackageName,
  resolveDevelopmentCodeSigningIdentity,
  writeDevelopmentLauncherScript,
} from "./electron-launcher.mjs";

describe("Scient development app launcher", () => {
  it("distinguishes a team-less development signature from an invalid XPC peer", () => {
    const app = "/runtime/Scient.app";
    const id = "com.scientfactory.scient.next.dev.test";
    const inspect = (team) => ({ status: 0, stdout: "", stderr: "TeamIdentifier=" + team + "\n" });
    assert.isFalse(verifyDevelopmentCredentials(app, id, () => inspect("not set")));
    const calls = [];
    const check = (_command, args) => {
      if (args[0] === "-dv") return inspect("TESTTEAM");
      calls.push(args);
      return { status: 0 };
    };
    assert.isTrue(verifyDevelopmentCredentials(app, id, check));
    assert.equal(calls.length, 2);
    assert.include(calls[0][3], `identifier "${id}"`);
    assert.include(calls[1][3], `identifier "${id}.credentials"`);
    assert.include(calls[1][3], 'certificate leaf[subject.OU] = "TESTTEAM"');
    assert.throws(
      () =>
        verifyDevelopmentCredentials(app, id, (command, args) =>
          args.at(-1).endsWith(".xpc") ? { status: 1 } : check(command, args),
        ),
      /Unexpected Scient Credentials/,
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
        T3CODE_DESKTOP_USER_DATA_DIR: "/tmp/side-by-side-profile",
        SECRET_TOKEN: "not copied",
      }),
      {
        VITE_DEV_SERVER_URL: "http://127.0.0.1:5733",
        T3CODE_DESKTOP_USER_DATA_DIR: "/tmp/side-by-side-profile",
      },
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
