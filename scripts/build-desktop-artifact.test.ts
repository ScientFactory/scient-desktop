// SCIENT-FORK:START
import {
  createStagePatchedDependencies,
  resolveFffNativeDependencies,
  InvalidMockUpdateServerPortError,
  resolveDesktopRuntimeDependencies,
  resolveGitHubPublishConfig,
  resolveMockUpdateServerPort,
} from "./build-desktop-artifact.ts";
// SCIENT-FORK:END
// @effect-diagnostics nodeBuiltinImport:off - Tests use Node's glob matcher to verify electron-builder exclusions.
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { listPackage, uncache } from "@electron/asar";
import { createPackageWithOptions, extractFile } from "@electron/asar";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { windowsSystemTar } from "./lib/windows-tar.ts";

import {
  buildDesktopBundles,
  BundleNotSelfContainedError,
  BuildCommandFailedError,
  parseWslRuntimeArchiveMembers,
  readWorkspaceConfig,
  createBuildConfig,
  createStageWorkspaceConfig,
  DESKTOP_EXTRA_RESOURCES,
  DesktopBuildPackageVersionMismatchError,
  DESKTOP_FILE_EXCLUSIONS,
  InvalidDesktopBuildVersionError,
  packWindowsServerAsar,
  validatePackagedComputeBridges,
  validatePackagedDesktopRuntimeResources,
  renderMacPasskeyEntitlements,
  resolveMacFileExclusions,
  resolveMacWebAuthnEntitlements,
  resolveMacPasskeySigningConfiguration,
  resolveServerRuntimeDependencies,
  resolveMergedStageDependencies,
  resolveBuildOptions,
  resolveDesktopUpdateChannel,
  stageWslRuntimeArchive,
  validateDesktopBuildPackageVersions,
  validateLinuxPackagedPayload,
  validateMacPackagedPayload,
  validateWindowsPackagedPayload,
  verifyPackagedBundleIsSelfContained,
  WindowsPackagedPayloadValidationError,
  WindowsPrimaryNativeProbeError,
  UnsupportedDesktopBuildArchitectureError,
  renderWindowsConversationAssociationInclude,
  WINDOWS_NATIVE_ASAR_UNPACK_GLOB,
  COMPUTE_BRIDGE_ASAR_UNPACK_DIR,
  stageCursorSdkPlatformPackages,
  stageAndPackWindowsServerAsar,
  CursorSdkPlatformPackagesMissingError,
  WINDOWS_PACKAGED_PAYLOAD_FILE_LIMIT,
  WINDOWS_SERVER_ASAR_IGNORE_GLOBS,
  WINDOWS_SERVER_ASAR_RESOURCE,
  WINDOWS_NATIVE_RESOURCE_FILES,
  stageWindowsNativeResources,
  WSL_RUNTIME_ARCHIVE_EXTRA_RESOURCE,
  WSL_RUNTIME_ARCHIVE_HASH_EXTRA_RESOURCE,
  WSL_RUNTIME_ARCHIVE_HASH_NAME,
  WSL_RUNTIME_ARCHIVE_NAME,
  wslRuntimeArchiveTarTarget,
} from "./build-desktop-artifact.ts";
import { windowsCursorFiles, windowsTranscribeFiles } from "./lib/windows-payload.ts";
import {
  ReleasePackageManifestError,
  releasePackageFiles,
} from "./update-release-package-versions.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";

// Keeps pnpm from auto-installing TypeScript, a types-only peer, into the app.
const stagePackageExtensions = {
  "electron-webauthn": { peerDependenciesMeta: { typescript: { optional: true } } },
  "@electron-webauthn/macos": { peerDependenciesMeta: { typescript: { optional: true } } },
};

/** The patch suffix belongs to pnpm's approval identity, not the tarball filename. */
function workspaceAllowBuildTarballPath(key: string): string | undefined {
  const identity = /(?:^|@)file:(.*)$/u.exec(key)?.[1];
  if (identity === undefined) return undefined;
  const patchStart = identity.indexOf("(patch_hash");
  const tarball = patchStart < 0 ? identity : identity.slice(0, patchStart);
  if (patchStart >= 0) {
    assert.match(
      identity.slice(patchStart),
      /^\(patch_hash=[a-f0-9]{64}\)$/u,
      `allowBuilds names a malformed patch identity: ${key}`,
    );
  }
  assert.isNotEmpty(tarball, `allowBuilds names an empty tarball: ${key}`);
  return tarball;
}

// A minimal stand-in for the staged sidecar roots packed into the WSL archive.
const stageWslRuntimeTreeFixture = Effect.fn("stageWslRuntimeTreeFixture")(function* (
  root: string,
  serverSource: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(path.join(root, "apps/server/dist"), { recursive: true });
  yield* fs.writeFileString(path.join(root, "apps/server/dist/bin.mjs"), serverSource);
  yield* fs.makeDirectory(path.join(root, "node_modules/node-pty/prebuilds/linux-x64"), {
    recursive: true,
  });
  yield* fs.writeFileString(
    path.join(root, "node_modules/node-pty/package.json"),
    '{"name":"node-pty"}\n',
  );
  yield* fs.writeFileString(
    path.join(root, "node_modules/node-pty/prebuilds/linux-x64/pty.node"),
    "pty",
  );
});

function mockProcess(exitCode: number, stdout = "") {
  const encodedStdout = new TextEncoder().encode(stdout);
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(1),
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(exitCode)),
    exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(exitCode) }),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    stdin: Sink.drain,
    stdout: stdout ? Stream.make(encodedStdout) : Stream.empty,
    stderr: Stream.empty,
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });
}

const makeWindowsPayloadFixture = Effect.fn("test.makeWindowsPayloadFixture")(function* (input: {
  readonly copyUnpackedNatives: boolean;
  readonly serverEntrySource?: string;
  readonly wslRuntime?: "valid" | "forbidden" | "source-map" | "bad-digest" | "missing-pty";
  readonly targetArch?: "x64" | "arm64";
  readonly ptyPrebuildArch?: "x64" | "arm64";
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const tempDir = yield* fs.makeTempDirectoryScoped({
    prefix: "t3-windows-payload-test-",
  });
  const sourceDir = path.join(tempDir, "server-source");
  const serverEntryPath = path.join(sourceDir, "apps/server/dist/bin.mjs");
  const nativePath = path.join(sourceDir, "node_modules/native/addon.node");
  const wslSyncTexDirectory = path.join(sourceDir, "apps/server/dist/synctex-runtime/linux-x64");
  yield* fs.makeDirectory(path.dirname(serverEntryPath), { recursive: true });
  yield* fs.makeDirectory(path.dirname(nativePath), { recursive: true });
  yield* fs.writeFileString(serverEntryPath, input.serverEntrySource ?? "console.log('server');\n");
  yield* fs.writeFileString(nativePath, "MZ native-binary");
  yield* fs.makeDirectory(wslSyncTexDirectory, { recursive: true });
  yield* fs.writeFileString(path.join(wslSyncTexDirectory, "synctex"), "synctex");
  yield* fs.writeFileString(path.join(wslSyncTexDirectory, "provenance.json"), "{}");

  const generatedAsarPath = path.join(tempDir, WINDOWS_SERVER_ASAR_RESOURCE);
  yield* packWindowsServerAsar({ sourceDir, asarPath: generatedAsarPath, arch: "x64" });

  const stageDistDir = path.join(tempDir, "dist");
  const packagedAppDir = path.join(stageDistDir, "win-unpacked");
  const resourcesDir = path.join(packagedAppDir, "resources");
  yield* fs.makeDirectory(path.join(resourcesDir, "resource-monitor"), { recursive: true });
  yield* fs.makeDirectory(path.join(resourcesDir, "file-exchange"), { recursive: true });
  yield* fs.makeDirectory(path.join(resourcesDir, "synctex-runtime"), { recursive: true });
  yield* fs.copyFile(generatedAsarPath, path.join(resourcesDir, WINDOWS_SERVER_ASAR_RESOURCE));
  if (input.copyUnpackedNatives) {
    yield* fs.copy(
      `${generatedAsarPath}.unpacked`,
      path.join(resourcesDir, `${WINDOWS_SERVER_ASAR_RESOURCE}.unpacked`),
    );
  }
  yield* fs.writeFileString(
    path.join(resourcesDir, "resource-monitor/scient-resource-monitor.exe"),
    "monitor",
  );
  yield* fs.writeFileString(
    path.join(resourcesDir, "file-exchange/scient-file-publication.exe"),
    "publication",
  );
  for (const file of ["synctex.exe", "provenance.json", "LICENSE.synctex", "LICENSE.zlib"]) {
    yield* fs.writeFileString(path.join(resourcesDir, "synctex-runtime", file), file);
  }
  for (const file of windowsCursorFiles(input.targetArch ?? "x64").map(
    (name) => `node_modules/@cursor/${name}`,
  )) {
    const target = path.join(resourcesDir, file);
    yield* fs.makeDirectory(path.dirname(target), { recursive: true });
    yield* fs.writeFileString(target, "component fixture");
  }
  for (const file of windowsTranscribeFiles(input.targetArch ?? "x64")) {
    const target = path.join(
      resourcesDir,
      "server.asar.unpacked/node_modules/@transcribe-cpp/win32-x64-cpu-vulkan",
      file,
    );
    yield* fs.makeDirectory(path.dirname(target), { recursive: true });
    yield* fs.writeFileString(target, "speech fixture");
  }
  const appExecutableName = "t3code.exe";
  yield* fs.writeFileString(path.join(packagedAppDir, appExecutableName), "electron");
  yield* fs.writeFileString(path.join(packagedAppDir, "chrome_crashpad_handler.exe"), "crashpad");

  if (input.wslRuntime !== undefined) {
    const wslSourceDir = path.join(tempDir, "wsl-source");
    const linuxPrebuildDir = path.join(
      wslSourceDir,
      `node_modules/node-pty/prebuilds/linux-${input.ptyPrebuildArch ?? "x64"}`,
    );
    yield* fs.makeDirectory(path.join(wslSourceDir, "apps/server/dist"), { recursive: true });
    yield* fs.makeDirectory(linuxPrebuildDir, { recursive: true });
    yield* fs.writeFileString(
      path.join(wslSourceDir, "apps/server/dist/bin.mjs"),
      "console.log('wsl server');\n",
    );
    yield* fs.writeFileString(
      path.join(wslSourceDir, "node_modules/node-pty/package.json"),
      '{"name":"node-pty"}',
    );
    if (input.wslRuntime !== "missing-pty") {
      yield* fs.writeFileString(path.join(linuxPrebuildDir, "pty.node"), "linux-pty");
    }
    yield* fs.writeFileString(
      path.join(linuxPrebuildDir, "t3code-wsl-node-pty.json"),
      JSON.stringify({ arch: input.ptyPrebuildArch ?? "x64" }),
    );
    if (input.wslRuntime === "forbidden") {
      const windowsPrebuildDir = path.join(
        wslSourceDir,
        "node_modules/node-pty/prebuilds/win32-x64",
      );
      yield* fs.makeDirectory(windowsPrebuildDir, { recursive: true });
      yield* fs.writeFileString(path.join(windowsPrebuildDir, "pty.node"), "windows-pty");
    }
    if (input.wslRuntime === "source-map") {
      yield* fs.writeFileString(path.join(wslSourceDir, "apps/server/dist/bin.mjs.map"), "{}");
    }

    const archivePath = path.join(resourcesDir, WSL_RUNTIME_ARCHIVE_NAME);
    const hashPath = path.join(resourcesDir, WSL_RUNTIME_ARCHIVE_HASH_NAME);
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const tar = yield* spawner.spawn(
      ChildProcess.make(
        "tar",
        [
          "-czf",
          wslRuntimeArchiveTarTarget(path.relative(wslSourceDir, archivePath)),
          "apps/server/dist",
          "node_modules",
        ],
        { cwd: wslSourceDir, stdin: "ignore", stdout: "ignore", stderr: "pipe" },
      ),
    );
    assert.equal(Number(yield* tar.exitCode), 0);
    const archiveDigest = NodeCrypto.createHash("sha256");
    yield* fs
      .stream(archivePath)
      .pipe(Stream.runForEach((chunk) => Effect.sync(() => archiveDigest.update(chunk))));
    yield* fs.writeFileString(
      hashPath,
      input.wslRuntime === "bad-digest"
        ? `${"0".repeat(64)}\n`
        : `${archiveDigest.digest("hex")}\n`,
    );
  }

  return {
    stageDistDir,
    packagedAppDir,
    sourceDir,
    generatedAsarPath,
    appExecutableName,
  } as const;
});

const isCursorSdkPlatformPackagesMissingError = Schema.is(CursorSdkPlatformPackagesMissingError);

const makePackagedAppFixture = Effect.fn("test.makePackagedAppFixture")(function* (input: {
  readonly serverEntrySource?: string;
  readonly resourcesPath?: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mac-payload-test-" });
  const sourceDir = path.join(tempDir, "app-source");
  const serverEntryPath = path.join(sourceDir, "apps/server/dist/bin.mjs");
  yield* fs.makeDirectory(path.dirname(serverEntryPath), { recursive: true });
  yield* fs.writeFileString(serverEntryPath, input.serverEntrySource ?? "console.log('server');\n");

  const stageDistDir = path.join(tempDir, "dist");
  const resourcesDir = path.join(
    stageDistDir,
    input.resourcesPath ?? "mac-arm64/T3 Code.app/Contents/Resources",
  );
  yield* fs.makeDirectory(resourcesDir, { recursive: true });
  yield* Effect.promise(() =>
    createPackageWithOptions(sourceDir, path.join(resourcesDir, "app.asar"), {}),
  );
  return { stageDistDir } as const;
});

// regression: 3405a64dd8 bump effect to latest beta (#1866)
const elfHeader = (machine: number) => {
  const header = new Uint8Array(64);
  header.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]);
  header[16] = 3;
  header[18] = machine & 0xff;
  header[19] = machine >> 8;
  return header;
};
const ELF_MACHINE_AARCH64 = 0xb7;

const makeLinuxPackagedAppFixture = Effect.fn("test.makeLinuxPackagedAppFixture")(
  function* (input: { readonly nativeElfMachine: number }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-linux-payload-test-" });
    const sourceDir = path.join(tempDir, "app-source");
    const serverEntryPath = path.join(sourceDir, "apps/server/dist/bin.mjs");
    yield* fs.makeDirectory(path.dirname(serverEntryPath), { recursive: true });
    yield* fs.writeFileString(serverEntryPath, "console.log('server');\n");
    const nativePath = path.join(sourceDir, "node_modules/native/addon.node");
    yield* fs.makeDirectory(path.dirname(nativePath), { recursive: true });
    yield* fs.writeFile(nativePath, elfHeader(input.nativeElfMachine));

    // x64 is electron-builder's default Linux arch, staged as plain linux-unpacked.
    const stageDistDir = path.join(tempDir, "dist");
    const resourcesDir = path.join(stageDistDir, "linux-unpacked/resources");
    yield* fs.makeDirectory(resourcesDir, { recursive: true });
    const asarPath = path.join(resourcesDir, "app.asar");
    yield* Effect.promise(() =>
      createPackageWithOptions(sourceDir, asarPath, { unpack: "*.node" }),
    );
    return { stageDistDir } as const;
  },
);

it.layer(NodeServices.layer)("build-desktop-artifact", (it) => {
  it.effect(
    "builds web, server and desktop with the resolved version, restores changed manifests and preserves edits to matching ones",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-desktop-build-version-" });
        const packageJson = `{
          "name": "desktop-version-fixture",
          "version": "0.0.42",
          "scripts": { "build:desktop": "node build.cjs" }
        }`;
        yield* fs.writeFileString(path.join(root, "package.json"), packageJson);
        const version = "0.0.43-nightly.20260920.2018";
        const matchingPath = "packages/contracts/package.json";
        const originals = releasePackageFiles.map((relativePath, index) => ({
          relativePath,
          contents: `{ "version": "${relativePath === matchingPath ? version : `0.0.${index + 1}`}", "name": "${relativePath}" }\r\n`,
        }));
        const afterBuild = originals.map(({ relativePath, contents }) => ({
          relativePath,
          contents:
            relativePath === matchingPath
              ? `${JSON.stringify({ version, name: matchingPath, description: "edited during compilation" })}\n`
              : contents,
        }));
        for (const { relativePath, contents } of originals) {
          const filePath = path.join(root, relativePath);
          yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
          yield* fs.writeFileString(filePath, contents);
        }
        yield* fs.writeFileString(
          path.join(root, "build.cjs"),
          `require("node:fs").writeFileSync("version.txt", [
            process.env.APP_VERSION,
            require("./apps/web/package.json").version,
            require("./apps/server/package.json").version,
            require("./apps/desktop/package.json").version
          ].join("\\n"));
          const manifest = require("./${matchingPath}");
          manifest.description = "edited during compilation";
          require("node:fs").writeFileSync("${matchingPath}", JSON.stringify(manifest) + "\\n");`,
        );
        yield* buildDesktopBundles(root, version, false);
        assert.equal(
          yield* fs.readFileString(path.join(root, "version.txt")),
          [version, version, version, version].join("\n"),
        );
        for (const { relativePath, contents } of afterBuild) {
          assert.equal(yield* fs.readFileString(path.join(root, relativePath)), contents);
        }
        assert.equal(yield* fs.readFileString(path.join(root, "package.json")), packageJson);
        yield* fs.writeFileString(path.join(root, "build.cjs"), "process.exit(1);");
        const failure = yield* Effect.flip(buildDesktopBundles(root, "0.0.44", false));
        assert.instanceOf(failure, BuildCommandFailedError);
        for (const { relativePath, contents } of afterBuild) {
          assert.equal(yield* fs.readFileString(path.join(root, relativePath)), contents);
        }
        const invalidPath = releasePackageFiles[releasePackageFiles.length - 1]!;
        yield* fs.writeFileString(path.join(root, invalidPath), "invalid manifest");
        // A successful child would leave a marker if partial alignment accidentally starts it.
        yield* fs.writeFileString(
          path.join(root, "build.cjs"),
          'require("node:fs").writeFileSync("unexpected-build.txt", "started");',
        );
        const alignmentFailure = yield* Effect.flip(buildDesktopBundles(root, "0.0.44", false));
        assert.instanceOf(alignmentFailure, ReleasePackageManifestError);
        for (const { relativePath, contents } of afterBuild) {
          assert.equal(
            yield* fs.readFileString(path.join(root, relativePath)),
            relativePath === invalidPath ? "invalid manifest" : contents,
          );
        }
        assert.isFalse(yield* fs.exists(path.join(root, "unexpected-build.txt")));
        assert.isFalse(yield* fs.exists(path.join(root, ".desktop-build.lock")));
        assert.equal(yield* fs.readFileString(path.join(root, "package.json")), packageJson);
      }),
  );

  // SCIENT-FORK:START
  // regression: daac13c872 feat(desktop): add isolated Beta release channel
  it("resolves the dedicated nightly updater channel from nightly versions", () => {
    assert.equal(resolveDesktopUpdateChannel("0.0.17-nightly.20260413.42"), "nightly");
    assert.equal(resolveDesktopUpdateChannel("0.0.17"), "latest");
  });
  // SCIENT-FORK:END

  it.effect("packages real Beta with the isolated feed and the existing app identity", () =>
    Effect.gen(function* () {
      const version = "0.6.23-beta.20261010.1";
      assert.equal(resolveDesktopUpdateChannel(version), "beta");
      const beta = yield* createBuildConfig(
        "mac",
        "dmg",
        version,
        false,
        false,
        undefined,
        undefined,
      );
      const stable = yield* createBuildConfig(
        "mac",
        "dmg",
        "0.6.22",
        false,
        false,
        undefined,
        undefined,
      );
      assert.equal(beta.appId, stable.appId);
      assert.equal(beta.productName, stable.productName);
      assert.deepEqual(beta.publish, [
        {
          provider: "github",
          owner: "ScientFactory",
          repo: "scient-desktop-beta",
          releaseType: "prerelease",
          channel: "beta",
        },
      ]);
    }).pipe(
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({
            env: {
              GITHUB_REPOSITORY: "ScientFactory/scient-desktop",
              T3CODE_DESKTOP_UPDATE_REPOSITORY: "ScientFactory/scient-desktop",
            },
          }),
        ),
      ),
    ),
  );

  it.effect("rejects invalid or mismatched package versions before packaging", () =>
    Effect.gen(function* () {
      const invalid = yield* validateDesktopBuildPackageVersions({
        buildVersion: "",
        serverVersion: "",
        desktopVersion: "",
      }).pipe(Effect.flip);
      assert.instanceOf(invalid, InvalidDesktopBuildVersionError);

      for (const mismatch of [
        {
          manifestPath: "apps/server/package.json",
          serverVersion: "",
          desktopVersion: "0.6.0",
        },
        {
          manifestPath: "apps/desktop/package.json",
          serverVersion: "0.6.0",
          desktopVersion: "",
        },
      ] as const) {
        const error = yield* validateDesktopBuildPackageVersions({
          buildVersion: "0.6.0",
          serverVersion: mismatch.serverVersion,
          desktopVersion: mismatch.desktopVersion,
        }).pipe(Effect.flip);

        assert.instanceOf(error, DesktopBuildPackageVersionMismatchError);
        assert.equal(error.manifestPath, mismatch.manifestPath);
        assert.equal(error.expectedVersion, "0.6.0");
        assert.equal(error.actualVersion, "");
      }
    }),
  );

  // SCIENT-FORK:START

  // regression: 477795697d refactor: resolve host process state through Effect (#2959)
  it.effect("resolves GitHub desktop publish config from Effect config", () =>
    Effect.gen(function* () {
      const latestConfig = yield* resolveGitHubPublishConfig("latest").pipe(
        Effect.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnv({
              env: {
                T3CODE_DESKTOP_UPDATE_REPOSITORY: "pingdotgg/t3code",
              },
            }),
          ),
        ),
      );
      const nightlyConfig = yield* resolveGitHubPublishConfig("nightly").pipe(
        Effect.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnv({
              env: {
                GITHUB_REPOSITORY: "pingdotgg/t3code",
              },
            }),
          ),
        ),
      );

      assert.deepStrictEqual(latestConfig, {
        provider: "github",
        owner: "pingdotgg",
        repo: "t3code",
        releaseType: "release",
      });
      assert.deepStrictEqual(nightlyConfig, {
        provider: "github",
        owner: "pingdotgg",
        repo: "t3code",
        releaseType: "prerelease",
        channel: "nightly",
      });
    }),
  );
  // SCIENT-FORK:END

  it.effect("omits update feeds for pull request preview builds", () =>
    Effect.gen(function* () {
      const preview = yield* createBuildConfig(
        "mac",
        "dmg",
        "0.0.33-pr.8182.1",
        false,
        false,
        undefined,
        undefined,
      );
      const release = yield* createBuildConfig(
        "mac",
        "dmg",
        "0.0.33",
        false,
        false,
        undefined,
        undefined,
      );

      const previewChannel = yield* createBuildConfig(
        "mac",
        "dmg",
        "0.0.41-preview.20260912.1589",
        false,
        false,
        undefined,
        undefined,
      );

      assert.isNull(preview.publish);
      assert.isNull(previewChannel.publish);
      assert.deepStrictEqual(release.publish, [
        {
          provider: "github",
          owner: "pingdotgg",
          repo: "t3code",
          releaseType: "release",
        },
      ]);
    }).pipe(
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({ env: { GITHUB_REPOSITORY: "pingdotgg/t3code" } }),
        ),
      ),
    ),
  );

  // SCIENT-FORK:START

  // regression: 37a08d3121 fix(desktop): local desktop builds no longer crash when a GitHub token is in the shell (#19277)
  it.effect("disables electron-builder publish detection for local builds", () =>
    Effect.gen(function* () {
      const local = yield* createBuildConfig(
        "mac",
        "dmg",
        "0.0.33",
        false,
        false,
        undefined,
        undefined,
      );

      assert.isNull(local.publish);
    }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })))),
  );
  // SCIENT-FORK:END

  // SCIENT-FORK:START

  // regression: 683aa87096 build(desktop): bundle the main process and stage only its native externals (#11410)
  it("stages only the desktop main-process externals", () => {
    assert.deepStrictEqual(
      resolveDesktopRuntimeDependencies(
        {
          "@clerk/electron": "catalog:",
          "@clerk/electron-passkeys": "catalog:",
          "@crowecawcaw/xa11y": "0.13.0",
          "@effect/platform-node": "catalog:",
          "@napi-rs/keyring": "^1.3.0",
          "@t3tools/contracts": "workspace:*",
          "@t3tools/shared": "workspace:*",
          "dbus-next": "0.10.2",
          effect: "catalog:",
          electron: "41.5.0",
          "electron-updater": "^6.6.2",
          "ffi-rs": "1.3.2",
          "playwright-core": "1.60.0",
        },
        {
          "@clerk/electron": "0.0.37",
          "@clerk/electron-passkeys": "0.0.3",
          "@effect/platform-node": "4.0.0-beta.59",
          effect: "4.0.0-beta.59",
        },
      ),
      {
        "@clerk/electron-passkeys": "0.0.3",
        "@crowecawcaw/xa11y": "0.13.0",
        "@napi-rs/keyring": "^1.3.0",
        "ffi-rs": "1.3.2",
      },
    );
  });
  // SCIENT-FORK:END

  it("omits bundled workspace packages from staged server dependencies", () => {
    assert.deepStrictEqual(
      resolveServerRuntimeDependencies(
        {
          "@effect/platform-node": "catalog:",
          "@scientfactory/analytics": "workspace:*",
          "@scientfactory/project-init": "workspace:*",
          "@scientfactory/provider-runtime": "workspace:*",
          effect: "catalog:",
        },
        {
          "@effect/platform-node": "4.0.0-beta.59",
          effect: "4.0.0-beta.59",
        },
      ),
      {
        "@effect/platform-node": "4.0.0-beta.59",
        effect: "4.0.0-beta.59",
      },
    );
  });

  // SCIENT-FORK:START

  // regression: a6edad1974 [codex] Filter staged desktop patched dependencies (#2945)
  it("carries only staged dependency patch metadata into staged desktop installs", () => {
    assert.deepStrictEqual(
      createStagePatchedDependencies(
        {
          "@expo/metro-config@56.0.13": "patches/@expo%2Fmetro-config@56.0.13.patch",
          "@ff-labs/fff-node@0.10.3": "patches/@ff-labs__fff-node@0.10.3.patch",
          "@pierre/diffs@1.1.20": "patches/@pierre%2Fdiffs@1.1.20.patch",
          "alchemy@2.0.0-beta.49": "patches/alchemy@2.0.0-beta.49.patch",
          "effect@4.0.0-beta.73": "patches/effect@4.0.0-beta.73.patch",
        },
        {
          "@ff-labs/fff-node": "0.10.3",
          "@pierre/diffs": "1.1.20",
          effect: "4.0.0-beta.73",
        },
      ),
      {
        "@ff-labs/fff-node@0.10.3": "patches/@ff-labs__fff-node@0.10.3.patch",
        "@pierre/diffs@1.1.20": "patches/@pierre%2Fdiffs@1.1.20.patch",
        "effect@4.0.0-beta.73": "patches/effect@4.0.0-beta.73.patch",
      },
    );

    assert.deepStrictEqual(
      createStagePatchedDependencies(
        {
          "@expo/metro-config@56.0.13": "patches/@expo%2Fmetro-config@56.0.13.patch",
        },
        { effect: "4.0.0-beta.73" },
      ),
      {},
    );
  });
  // SCIENT-FORK:END

  it.effect("packages every platform with Node inspector flags off and run-as-Node left on", () =>
    Effect.gen(function* () {
      const fuses = (platform: "mac" | "linux" | "win", target: string, signed: boolean) =>
        createBuildConfig(platform, target, "0.0.33", signed, false, undefined, undefined).pipe(
          Effect.map((config) => config.electronFuses),
        );

      // The desktop app starts its server and the `t3` shim by running its own binary as Node.
      // SCIENT-FORK: every build also keeps packaged browser cookies encrypted.
      assert.deepEqual(yield* fuses("linux", "AppImage", false), {
        enableCookieEncryption: true,
        enableNodeCliInspectArguments: false,
        resetAdHocDarwinSignature: false,
      });
      assert.deepEqual(yield* fuses("win", "nsis", false), {
        enableCookieEncryption: true,
        enableNodeCliInspectArguments: false,
        resetAdHocDarwinSignature: false,
      });
      // Nothing signs an unsigned macOS build after the flip, so the flip re-signs it ad hoc.
      assert.deepEqual(yield* fuses("mac", "dmg", false), {
        enableCookieEncryption: true,
        enableNodeCliInspectArguments: false,
        resetAdHocDarwinSignature: true,
      });
      assert.deepEqual(yield* fuses("mac", "dmg", true), {
        enableCookieEncryption: true,
        enableNodeCliInspectArguments: false,
        resetAdHocDarwinSignature: false,
      });
    }),
  );

  // SCIENT-FORK: AppImages keep Scient's versioned name (see createBuildConfig).

  // pnpm writes "set this to true or false" placeholders into allowBuilds when a
  // tarball changes. pnpm ignores them, but the release build decode rejects them.
  it("distinguishes file tarballs from exact pnpm patch approval suffixes", () => {
    const hash = "a".repeat(64);
    for (const key of [
      "file:deps/native.tgz",
      "native@file:deps/native.tgz",
      "@scope/native@file:deps/native.tgz",
      `native@file:deps/native.tgz(patch_hash=${hash})`,
      `@scope/native@file:deps/native.tgz(patch_hash=${hash})`,
    ]) {
      assert.equal(workspaceAllowBuildTarballPath(key), "deps/native.tgz");
    }
    assert.equal(workspaceAllowBuildTarballPath("native@1.2.3"), undefined);
    assert.equal(workspaceAllowBuildTarballPath("native"), undefined);
    assert.equal(
      workspaceAllowBuildTarballPath("file:deps/native(stable).tgz"),
      "deps/native(stable).tgz",
    );
    for (const key of [
      "native@file:",
      "native@file:deps/native.tgz(patch_hash=)",
      "native@file:deps/native.tgz(patch_hash=invalid)",
      "native@file:deps/native.tgz(patch_hash",
      `native@file:deps/native.tgz(patch_hash=${hash}`,
      `native@file:deps/native.tgz(patch_hash=${hash})(peer@1.2.3)`,
    ]) {
      assert.throws(() => workspaceAllowBuildTarballPath(key));
    }
  });

  it.effect("decodes the repo allowBuilds and every file: tarball it names exists", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { allowBuilds = {} } = yield* readWorkspaceConfig();
      const repoRoot = path.join(import.meta.dirname, "..");
      for (const key of Object.keys(allowBuilds)) {
        const tarball = workspaceAllowBuildTarballPath(key);
        if (tarball === undefined) continue;
        assert.isTrue(
          yield* fs.exists(path.join(repoRoot, tarball)),
          `allowBuilds names a missing tarball: ${key}`,
        );
      }
    }),
  );

  it("stages allowBuilds and patchedDependencies in the workspace yaml", () => {
    assert.deepStrictEqual(
      createStageWorkspaceConfig({
        platform: "linux",
        arch: "x64",
        allowBuilds: {
          electron: true,
          "node-pty": true,
          "browser-tabs-lock": false,
        },
        patchedDependencies: {
          "effect@4.0.0-beta.73": "patches/effect@4.0.0-beta.73.patch",
        },
        overrides: {
          effect: "4.0.0-beta.73",
        },
      }),
      {
        supportedArchitectures: {
          os: ["linux"],
          cpu: ["x64"],
          libc: ["glibc"],
        },
        packageExtensions: stagePackageExtensions,
        allowBuilds: {
          electron: true,
          "node-pty": true,
          "browser-tabs-lock": false,
        },
        patchedDependencies: {
          "effect@4.0.0-beta.73": "patches/effect@4.0.0-beta.73.patch",
        },
        overrides: {
          effect: "4.0.0-beta.73",
        },
      },
    );

    assert.deepStrictEqual(
      createStageWorkspaceConfig({
        platform: "mac",
        arch: "arm64",
        allowBuilds: {},
        patchedDependencies: {},
        overrides: {},
      }),
      {
        supportedArchitectures: {
          os: ["darwin"],
          cpu: ["arm64"],
        },
        packageExtensions: stagePackageExtensions,
      },
    );
  });

  it("registers channel-owned Windows Open With classes without changing defaults", () => {
    const stable = renderWindowsConversationAssociationInclude("latest");
    const nightly = renderWindowsConversationAssociationInclude("nightly");
    const preview = renderWindowsConversationAssociationInclude("preview");
    assert.include(stable, '"Software\\Classes\\.scic\\OpenWithProgids" "Scient.Conversation"');
    assert.include(
      nightly,
      '"Software\\Classes\\.scic\\OpenWithProgids" "Scient.Nightly.Conversation"',
    );
    assert.include(stable, 'DeleteRegKey SHELL_CONTEXT "Software\\Classes\\Scient.Conversation"');
    assert.include(
      preview,
      '"Software\\Classes\\.scic\\OpenWithProgids" "Scient.Preview.Conversation"',
    );
    assert.include(stable, 'StrCmp $R0 "Scient Conversation" 0 +2');
    assert.include(stable, 'StrCmp $R0 "Scient.Conversation" 0 +2');
    assert.equal(
      stable.split("\n").find((line) => line.includes("\\shell\\open\\command")),
      `  WriteRegStr SHELL_CONTEXT "Software\\Classes\\Scient.Conversation\\shell\\open\\command" "" '"$appExe" "%1"'`,
    );
    assert.equal(
      stable.split("\n").find((line) => line.includes("\\DefaultIcon")),
      `  WriteRegStr SHELL_CONTEXT "Software\\Classes\\Scient.Conversation\\DefaultIcon" "" '"$appExe",0'`,
    );
    assert.notInclude(stable, "UserChoice");
    assert.notInclude(stable, "InprocServer32");
    assert.notInclude(stable, "PreviewHandlers");
    const qualified = renderWindowsConversationAssociationInclude("nightly", true);
    assert.include(qualified, "{849DCD04-E8E2-4D76-95D9-65B8B389D51D}");
    assert.include(qualified, "InprocServer32");
    assert.include(qualified, "ThreadingModel");
    assert.include(qualified, "PreviewHandlers");
    assert.include(qualified, "DeleteRegKey SHELL_CONTEXT");
    assert.notInclude(qualified, "UserChoice");
  });

  it.effect.each(["mac", "linux"] as const)(
    "inspects %s ASAR contents and retained external runtime files",
    (platform) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* fs.makeTempDirectoryScoped({ prefix: "scient-runtime-payload-" });
          const source = path.join(root, "source");
          const stageResourcesDir = path.join(source, "apps/desktop/prod-resources");
          const resourcesDir = path.join(root, "resources");
          const trees = [
            "resource-monitor",
            "synctex-runtime",
            ...(platform === "linux" ? ["kde-capture", "hyprland-capture"] : []),
          ];
          const binaryNames: Record<string, string> = {
            "resource-monitor": "scient-resource-monitor",
            "synctex-runtime": "synctex",
            "kde-capture": "scient-kde-snap-shot",
            "hyprland-capture": "scient-hyprland-snap-shot",
          };
          for (const tree of trees) {
            const directory = path.join(stageResourcesDir, tree);
            const binaryName = binaryNames[tree]!;
            yield* fs.makeDirectory(directory, { recursive: true });
            yield* fs.writeFileString(path.join(directory, binaryName), `${tree} executable`);
            yield* fs.chmod(path.join(directory, binaryName), 0o755);
            yield* fs.writeFileString(path.join(directory, "library.so"), `${tree} library`);
            yield* fs.makeDirectory(path.join(resourcesDir, tree), { recursive: true });
            yield* fs.copy(
              path.join(directory, binaryName),
              path.join(resourcesDir, tree, binaryName),
            );
            yield* fs.copy(
              path.join(directory, "library.so"),
              path.join(resourcesDir, tree, "library.so"),
            );
          }
          yield* fs.writeFileString(path.join(stageResourcesDir, "icon.png"), "registration icon");
          yield* fs.writeFileString(path.join(stageResourcesDir, "icon.icns"), "macOS branding");
          const config = yield* createBuildConfig(
            platform,
            "dir",
            "1.2.3",
            false,
            false,
            undefined,
            undefined,
          );
          const ignore = (config.files as string[]).map((entry) => entry.slice(1));
          const asarPath = path.join(resourcesDir, "app.asar");
          const pack = (ignored: string[]) =>
            Effect.promise(async () => {
              await createPackageWithOptions(source, asarPath, {
                globOptions: { cwd: source, ignore: ignored },
              });
              uncache(asarPath);
            });
          const validate = () =>
            validatePackagedDesktopRuntimeResources({ platform, resourcesDir, stageResourcesDir });
          yield* pack(ignore);
          yield* validate();
          assert.equal(
            extractFile(asarPath, "apps/desktop/prod-resources/icon.png").toString(),
            "registration icon",
          );
          assert.equal(
            extractFile(asarPath, "apps/desktop/prod-resources/icon.icns").toString(),
            "macOS branding",
          );
          for (const tree of trees) {
            // Repack with one exclusion missing: inspecting app.asar must catch it.
            yield* pack(
              ignore.filter((entry) => !entry.startsWith(`apps/desktop/prod-resources/${tree}`)),
            );
            assert.include(
              (yield* validate().pipe(Effect.flip)).stderrTail,
              `Duplicate runtime staging tree`,
            );
          }
          yield* pack(ignore);
          const library = path.join(resourcesDir, "synctex-runtime/library.so");
          yield* fs.remove(library);
          assert.include((yield* validate().pipe(Effect.flip)).stderrTail, "library.so");
          yield* fs.writeFileString(library, "");
          assert.include(
            (yield* validate().pipe(Effect.flip)).stderrTail,
            "empty external runtime",
          );
          yield* fs.writeFileString(library, "library");
          if ((yield* HostProcess.Platform) !== "win32") {
            const binary = path.join(resourcesDir, "synctex-runtime/synctex");
            yield* fs.chmod(binary, 0o644);
            assert.include(
              (yield* validate().pipe(Effect.flip)).stderrTail,
              "lost executable mode",
            );
            yield* fs.chmod(binary, 0o755);
            // Bad staging permissions must not make a broken payload pass.
            yield* fs.chmod(path.join(stageResourcesDir, "synctex-runtime/synctex"), 0o644);
            yield* fs.chmod(binary, 0o644);
            assert.include((yield* validate().pipe(Effect.flip)).stderrTail, "not executable");
            yield* fs.chmod(binary, 0o755);
          }
          if (platform === "linux") {
            yield* fs.remove(path.join(stageResourcesDir, "icon.png"));
            yield* pack(ignore);
            assert.instanceOf(yield* validate().pipe(Effect.flip), BuildCommandFailedError);
          }
        }),
      ),
  );

  it.effect("packs the Compute bridge scripts as files external interpreters can read", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "scient-compute-packaging-" });
      const source = path.join(root, "source");
      const bridgeDirectory = path.join(source, COMPUTE_BRIDGE_ASAR_UNPACK_DIR);
      yield* fs.makeDirectory(bridgeDirectory, { recursive: true });
      const names = [
        "scient_compute_bridge.py",
        "scient_matlab_engine_bridge.py",
        "scient_sql_kernel.py",
      ];
      for (const name of names) yield* fs.writeFileString(path.join(bridgeDirectory, name), name);
      for (const archive of ["app.asar", "server.asar"]) {
        const asarPath = path.join(root, archive);
        if (archive === "server.asar") {
          yield* packWindowsServerAsar({ sourceDir: source, asarPath, arch: "x64" });
        } else {
          yield* Effect.promise(() =>
            createPackageWithOptions(source, asarPath, {
              unpackDir: COMPUTE_BRIDGE_ASAR_UNPACK_DIR,
            }),
          );
        }
        yield* validatePackagedComputeBridges(asarPath);
        for (const name of names) {
          const physicalPath = path.join(
            `${asarPath}.unpacked`,
            COMPUTE_BRIDGE_ASAR_UNPACK_DIR,
            name,
          );
          assert.equal(yield* fs.readFileString(physicalPath), name);
        }
        const protocolPath = path.join(
          `${asarPath}.unpacked`,
          COMPUTE_BRIDGE_ASAR_UNPACK_DIR,
          names[0]!,
        );
        yield* fs.writeFileString(protocolPath, "truncated");
        const truncated = yield* validatePackagedComputeBridges(asarPath).pipe(Effect.flip);
        assert.include(truncated.message, "truncated");
        yield* fs.remove(protocolPath);
        const missing = yield* validatePackagedComputeBridges(asarPath).pipe(Effect.flip);
        assert.include(missing.message, "scient_compute_bridge.py");
      }
      const packedOnly = path.join(root, "packed-only.asar");
      yield* Effect.promise(() => createPackageWithOptions(source, packedOnly, {}));
      const packed = yield* validatePackagedComputeBridges(packedOnly).pipe(Effect.flip);
      assert.include(packed.message, "must be a nonempty unpacked file");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  // SCIENT-FORK:START

  // regression: 299404a754 feat(desktop): add cross-platform window capture (#8103)
  it("unpacks native binaries while keeping their JavaScript and metadata archived", () => {
    for (const file of [
      "node_modules/@napi-rs/keyring/keyring.win32-x64-msvc.node",
      "node_modules/@clerk/electron-passkeys/electron-passkeys.win32-x64-msvc.node",
      "node_modules/@ff-labs/fff-bin-win32-x64/fff_c.dll",
      "node_modules/node-pty/prebuilds/win32-x64/conpty/OpenConsole.exe",
      "node_modules/native/addon.so",
      "node_modules/native/addon.so.1",
      "node_modules/native/addon.dylib",
    ]) {
      assert.isTrue(
        NodePath.matchesGlob(file, WINDOWS_NATIVE_ASAR_UNPACK_GLOB),
        `${file} must be available as a real file`,
      );
    }

    for (const file of [
      "node_modules/@napi-rs/keyring/index.js",
      "node_modules/@napi-rs/keyring/keytar.js",
      "node_modules/@clerk/electron-passkeys/index.js",
    ]) {
      assert.isFalse(
        NodePath.matchesGlob(file, WINDOWS_NATIVE_ASAR_UNPACK_GLOB),
        `${file} should remain inside the archive`,
      );
    }
  });
  // SCIENT-FORK:END

  it("stages only the externals of both bundles in merged packages", () => {
    assert.deepStrictEqual(
      resolveMergedStageDependencies({
        platform: "mac",
        serverDependencies: {
          "@cursor/sdk": "1.0.22",
          "@anthropic-ai/claude-agent-sdk": "^0.3.170",
          "@ff-labs/fff-node": "0.9.4",
          "@opencode-ai/sdk": "^1.3.15",
          "@pierre/diffs": "1.3.0",
          "node-pty": "1.1.0",
        },
        desktopDependencies: {
          "@napi-rs/keyring": "1.3.0",
          "playwright-core": "1.60.0",
        },
        arch: "arm64",
        fffNodeVersion: "0.9.4",
      }),
      {
        "@cursor/sdk": "1.0.22",
        "@ff-labs/fff-node": "0.9.4",
        "node-pty": "1.1.0",
        "@napi-rs/keyring": "1.3.0",
        "playwright-core": "1.60.0",
        "@ff-labs/fff-bin-darwin-arm64": "0.9.4",
      },
    );

    assert.deepStrictEqual(
      resolveMergedStageDependencies({
        platform: "linux",
        serverDependencies: { "@ff-labs/fff-node": "0.9.4", "node-pty": "1.1.0", effect: "4.0.0" },
        desktopDependencies: { "@crowecawcaw/xa11y": "0.13.0" },
        arch: "x64",
        fffNodeVersion: "0.9.4",
      }),
      {
        "@ff-labs/fff-node": "0.9.4",
        "node-pty": "1.1.0",
        "@crowecawcaw/xa11y": "0.13.0",
        "@ff-labs/fff-bin-linux-x64-gnu": "0.9.4",
      },
    );
  });

  it.effect("ships Cursor platform assets outside asar for spawning and native loading", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-cursor-helpers-" });
        const nodeModules = path.join(root, "node_modules");
        const destination = path.join(root, "resources/node_modules/@cursor");
        const cursorDirectory = symlinksSupported
          ? path.join(root, "store/@cursor")
          : path.join(nodeModules, "@cursor");
        yield* fs.makeDirectory(path.join(cursorDirectory, "sdk"), { recursive: true });
        if (symlinksSupported) {
          yield* fs.makeDirectory(path.join(nodeModules, "@cursor"), { recursive: true });
          yield* fs.symlink(
            path.join(cursorDirectory, "sdk"),
            path.join(nodeModules, "@cursor/sdk"),
          );
        }
        const helpers = [
          "sdk-darwin-arm64/bin/rg",
          "sdk-darwin-arm64/bin/cursorsandbox",
          "sdk-darwin-arm64/vendor/tree-sitter/index.js",
          "sdk-darwin-arm64/vendor/tree-sitter/binding.node",
          "sdk-darwin-arm64/vendor/tree-sitter-bash/binding.node",
          "sdk-darwin-arm64/package.json",
          "sdk-win32-x64/bin/rg.exe",
        ];
        for (const helper of helpers) {
          const source = path.join(cursorDirectory, helper);
          yield* fs.makeDirectory(path.dirname(source), { recursive: true });
          yield* fs.writeFileString(source, "fixture helper", { mode: 0o755 });
        }
        yield* stageCursorSdkPlatformPackages(nodeModules, destination, {
          platform: "mac",
          arch: "arm64",
        });
        assert.isFalse(yield* fs.exists(path.join(destination, "sdk-win32-x64")));
        for (const helper of helpers.filter((name) => name.startsWith("sdk-darwin-arm64/"))) {
          assert.equal(yield* fs.readFileString(path.join(destination, helper)), "fixture helper");
          const packagedPath = `node_modules/@cursor/${helper}`;
          assert.isTrue(
            DESKTOP_FILE_EXCLUSIONS.some((glob) =>
              NodePath.matchesGlob(packagedPath, glob.slice(1)),
            ),
          );
          assert.isTrue(
            WINDOWS_SERVER_ASAR_IGNORE_GLOBS.some((glob) =>
              NodePath.matchesGlob(packagedPath, glob),
            ),
          );
        }
      }),
    ),
  );

  it("drops the other architecture's Darwin prebuilds from single-architecture Mac builds", () => {
    const excludes = (arch: "arm64" | "x64" | "universal", file: string) =>
      resolveMacFileExclusions(arch).some((glob) => NodePath.matchesGlob(file, glob.slice(1)));
    const x64 = [
      "node_modules/node-pty/prebuilds/darwin-x64/pty.node",
      "node_modules/objc-js/prebuilds/darwin-x64/node.napi.node",
    ];
    const arm64 = [
      "node_modules/node-pty/prebuilds/darwin-arm64/pty.node",
      "node_modules/objc-js/prebuilds/darwin-arm64/node.napi.armv8.node",
    ];

    for (const file of x64) {
      assert.isTrue(excludes("arm64", file), file);
      assert.isFalse(excludes("x64", file), file);
      assert.isFalse(excludes("universal", file), file);
    }
    for (const file of arm64) {
      assert.isTrue(excludes("x64", file), file);
      assert.isFalse(excludes("arm64", file), file);
      assert.isFalse(excludes("universal", file), file);
    }
  });

  it.effect("stages Cursor helpers and extracts the actual Windows archive for WSL fallback", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({
          prefix: "scient-cursor-windows-package-",
        });
        const sourceDir = path.join(root, "server");
        const cursorSdkResourcesPath = path.join(
          root,
          "app/apps/desktop/prod-resources/cursor-sdk",
        );
        const resourcesPath = path.join(root, "final/resources");
        yield* fs.makeDirectory(resourcesPath, { recursive: true });
        const files = [
          "apps/server/dist/bin.mjs",
          "node_modules/@cursor/sdk/dist/esm/index.js",
          "node_modules/@cursor/sdk-win32-x64/bin/rg.exe",
          "node_modules/@cursor/sdk-win32-x64/vendor/tree-sitter/binding.node",
          "node_modules/@cursor/sdk-linux-x64/bin/rg",
          "node_modules/node-pty/prebuilds/win32-x64/pty.node",
          "node_modules/node-pty/prebuilds/linux-x64/pty.node",
          "node_modules/node-pty/prebuilds/win32-arm64/pty.node",
          "node_modules/node-pty/prebuilds/win32-x64/conpty/OpenConsole.exe",
          "node_modules/node-pty/prebuilds/win32-arm64/conpty/OpenConsole.exe",
        ];
        for (const file of files) {
          const target = path.join(sourceDir, file);
          yield* fs.makeDirectory(path.dirname(target), { recursive: true });
          yield* fs.writeFileString(
            target,
            file.includes("node-pty")
              ? file.includes("linux")
                ? "\x7fELF"
                : "MZ"
              : "packaged fixture",
            { mode: 0o755 },
          );
        }
        const asarPath = path.join(resourcesPath, "server.asar");
        yield* stageAndPackWindowsServerAsar({
          sourceDir,
          asarPath,
          arch: "x64",
          cursorSdkResourcesPath,
        });
        const members = listPackage(asarPath, { isPack: false });
        const unpackedRoot = `${asarPath}.unpacked`;
        assert.isTrue(
          yield* fs.exists(
            path.join(unpackedRoot, "node_modules/node-pty/prebuilds/win32-x64/pty.node"),
          ),
        );
        assert.isTrue(
          yield* fs.exists(
            path.join(
              unpackedRoot,
              "node_modules/node-pty/prebuilds/win32-x64/conpty/OpenConsole.exe",
            ),
          ),
        );
        assert.isFalse(
          yield* fs.exists(path.join(unpackedRoot, "node_modules/node-pty/prebuilds/linux-x64")),
        );
        assert.equal(
          extractFile(asarPath, "node_modules/node-pty/prebuilds/linux-x64/pty.node").toString(),
          "\x7fELF",
        );
        assert.isFalse(members.some((member) => member.includes("node-pty/prebuilds/win32-arm64")));
        assert.isTrue(members.some((member) => member.endsWith("@cursor/sdk/dist/esm/index.js")));
        assert.isFalse(
          members.some(
            (member) =>
              member.includes("@cursor/sdk-win32-x64") || member.includes("@cursor/sdk-linux-x64"),
          ),
        );
        for (const packagePath of [
          "sdk-win32-x64/bin/rg.exe",
          "sdk-win32-x64/vendor/tree-sitter/binding.node",
          "sdk-linux-x64/bin/rg",
        ]) {
          assert.equal(
            yield* fs.readFileString(path.join(cursorSdkResourcesPath, packagePath)),
            "packaged fixture",
          );
        }
        const resource = DESKTOP_EXTRA_RESOURCES.find((entry) =>
          entry.from.endsWith("/cursor-sdk"),
        );
        assert.equal(resource?.to, "node_modules/@cursor");
      }),
    ),
  );

  it.effect("stages both Cursor macOS architectures for a universal artifact", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "scient-cursor-universal-" });
        const nodeModules = path.join(root, "node_modules");
        yield* fs.makeDirectory(path.join(nodeModules, "@cursor/sdk"), { recursive: true });
        for (const arch of ["arm64", "x64"]) {
          const helper = path.join(nodeModules, "@cursor", `sdk-darwin-${arch}`, "bin/rg");
          yield* fs.makeDirectory(path.dirname(helper), { recursive: true });
          yield* fs.writeFileString(helper, arch, { mode: 0o755 });
        }
        const destination = path.join(root, "resources");
        yield* stageCursorSdkPlatformPackages(nodeModules, destination, {
          platform: "mac",
          arch: "universal",
        });
        for (const arch of ["arm64", "x64"]) {
          const helper = path.join(destination, `sdk-darwin-${arch}`, "bin/rg");
          assert.equal(yield* fs.readFileString(helper), arch);
          assert.equal((yield* fs.stat(helper)).mode & 0o777, 0o755);
        }
      }),
    ),
  );

  it.effect.each(
    [
      {
        name: "foreign-only",
        platform: "mac" as const,
        arch: "arm64" as const,
        installed: ["sdk-win32-x64"],
        missing: ["sdk-darwin-arm64"],
      },
      {
        name: "universal missing x64",
        platform: "mac" as const,
        arch: "universal" as const,
        installed: ["sdk-darwin-arm64"],
        missing: ["sdk-darwin-x64"],
      },
      {
        name: "Windows missing WSL helpers",
        platform: "win" as const,
        arch: "x64" as const,
        installed: ["sdk-win32-x64"],
        missing: ["sdk-linux-x64"],
      },
    ].map((scenario) => ({
      caseTitle: `rejects Cursor ${scenario.name} packages before staging a partial target`,
      scenario,
    })),
  )("$caseTitle", ({ scenario }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "scient-cursor-target-" });
        const nodeModules = path.join(root, "node_modules");
        yield* fs.makeDirectory(path.join(nodeModules, "@cursor/sdk"), { recursive: true });
        for (const name of scenario.installed)
          yield* fs.makeDirectory(path.join(nodeModules, "@cursor", name), { recursive: true });
        const destination = path.join(root, "resources");
        const error = yield* stageCursorSdkPlatformPackages(nodeModules, destination, {
          platform: scenario.platform,
          arch: scenario.arch,
          linuxServerBackend: scenario.platform === "win",
        }).pipe(Effect.flip);
        if (!isCursorSdkPlatformPackagesMissingError(error)) {
          return yield* Effect.die("Expected a missing Cursor target package error.");
        }
        assert.deepEqual(error.missingPackages, scenario.missing);
        assert.isFalse(yield* fs.exists(destination));
      }),
    ),
  );

  it.effect("rejects a staged server missing Cursor platform optional dependencies", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({
          prefix: "scient-cursor-missing-package-",
        });
        yield* fs.makeDirectory(path.join(root, "node_modules/@cursor/sdk"), { recursive: true });
        const error = yield* stageCursorSdkPlatformPackages(
          path.join(root, "node_modules"),
          path.join(root, "resources"),
          { platform: "mac", arch: "arm64" },
        ).pipe(Effect.flip);
        assert.instanceOf(error, CursorSdkPlatformPackagesMissingError);
      }),
    ),
  );

  it.effect(
    "keeps target and WSL native files while excluding the other Windows architecture",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const tempDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-windows-architecture-test-",
          });
          const sourceDir = path.join(tempDir, "server");
          const nativeFiles = [
            "node_modules/node-pty/prebuilds/win32-x64/conpty/OpenConsole.exe",
            "node_modules/node-pty/prebuilds/win32-arm64/conpty/OpenConsole.exe",
            "node_modules/node-pty/prebuilds/linux-x64/pty.node",
            "node_modules/node-pty/prebuilds/darwin-x64/pty.node",
            "node_modules/node-pty/prebuilds/darwin-arm64/pty.node",
            "node_modules/@yuuang/ffi-rs-win32-ia32-msvc/ffi-rs.win32-ia32-msvc.node",
            "node_modules/@yuuang/ffi-rs-win32-x64-msvc/ffi-rs.win32-x64-msvc.node",
            "node_modules/node-pty/third_party/conpty/1.0.0/win10-x64/OpenConsole.exe",
            "node_modules/node-pty/third_party/conpty/1.0.0/win10-arm64/OpenConsole.exe",
          ];

          for (const nativeFile of nativeFiles) {
            const nativePath = path.join(sourceDir, nativeFile);
            yield* fs.makeDirectory(path.dirname(nativePath), { recursive: true });
            yield* fs.writeFileString(
              nativePath,
              nativeFile.includes("linux") || nativeFile.includes("darwin") ? "\x7fELF" : "MZ",
            );
          }

          const asarPath = path.join(tempDir, "server.asar");
          yield* packWindowsServerAsar({ sourceDir, asarPath, arch: "x64" });
          const unpackedRoot = `${asarPath}.unpacked`;
          const emittedFiles = listPackage(asarPath, { isPack: false });
          assert.isFalse(
            emittedFiles.some((file) => file.includes("darwin-") || file.includes("win32-ia32")),
          );
          assert.isTrue(emittedFiles.some((file) => file.includes("ffi-rs-win32-x64")));

          assert.isTrue(
            yield* fs.exists(
              path.join(
                unpackedRoot,
                "node_modules/node-pty/prebuilds/win32-x64/conpty/OpenConsole.exe",
              ),
            ),
          );
          assert.isFalse(
            yield* fs.exists(
              path.join(unpackedRoot, "node_modules/node-pty/prebuilds/linux-x64/pty.node"),
            ),
          );
          assert.equal(
            extractFile(asarPath, "node_modules/node-pty/prebuilds/linux-x64/pty.node").toString(),
            "\x7fELF",
          );
          assert.isFalse(
            yield* fs.exists(
              path.join(unpackedRoot, "node_modules/node-pty/prebuilds/win32-arm64"),
            ),
          );
          assert.isFalse(
            yield* fs.exists(
              path.join(unpackedRoot, "node_modules/node-pty/third_party/conpty/1.0.0/win10-arm64"),
            ),
          );
        }),
      ),
  );

  // The fixture's t3code.exe is a text placeholder, not an executable. These
  // cases reach the native-load probe, so pin only that host-platform check to
  // Linux. Host-native paths and the real Windows tar/archive checks still run.
  it.effect("validates every ASAR-unpacked native in the packaged Windows payload", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const fixture = yield* makeWindowsPayloadFixture({ copyUnpackedNatives: true });
        const result = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
        });

        const secondAsarPath = path.join(path.dirname(fixture.generatedAsarPath), "second.asar");
        yield* packWindowsServerAsar({
          sourceDir: fixture.sourceDir,
          asarPath: secondAsarPath,
          arch: "x64",
        });
        const [firstAsar, secondAsar] = yield* Effect.all([
          fs.readFile(fixture.generatedAsarPath),
          fs.readFile(secondAsarPath),
        ]);

        assert.equal(result.packagedAppDir, fixture.packagedAppDir);
        assert.deepStrictEqual(result.unpackedFiles, ["node_modules/native/addon.node"]);
        assert.isBelow(result.fileCount, WINDOWS_PACKAGED_PAYLOAD_FILE_LIMIT);
        assert.deepStrictEqual(secondAsar, firstAsar);
      }),
    ).pipe(Effect.provideService(HostProcess.Platform, "linux")),
  );

  it.effect.each(["x64", "arm64"] as const)(
    "accepts an embedded archive with the Linux %s node-pty prebuild",
    (targetArch) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeWindowsPayloadFixture({
            copyUnpackedNatives: true,
            wslRuntime: "valid",
            targetArch,
            ptyPrebuildArch: targetArch,
          });
          const result = yield* validateWindowsPackagedPayload({
            stageDistDir: fixture.stageDistDir,
            appExecutableName: fixture.appExecutableName,
            targetArch,
            expectWslRuntime: true,
          });

          assert.equal(result.packagedAppDir, fixture.packagedAppDir);
        }),
      ).pipe(Effect.provideService(HostProcess.Platform, "linux")),
  );

  it.effect.each(["x64", "arm64"] as const)(
    "rejects a node-pty prebuild for the wrong architecture in a Linux %s archive",
    (targetArch) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeWindowsPayloadFixture({
            copyUnpackedNatives: true,
            wslRuntime: "valid",
            targetArch,
            ptyPrebuildArch: targetArch === "x64" ? "arm64" : "x64",
          });
          const error = yield* validateWindowsPackagedPayload({
            stageDistDir: fixture.stageDistDir,
            appExecutableName: fixture.appExecutableName,
            targetArch,
            expectWslRuntime: true,
          }).pipe(Effect.flip);

          assert.instanceOf(error, WindowsPackagedPayloadValidationError);
          assert.equal(error.reason, "wsl-runtime-invalid");
        }),
      ),
  );

  // SCIENT-FORK: A fixed-name digest-verified WSL resource is the only shipped artifact owner.
  // Retained architecture/checksum/missing-resource checks must not introduce another archive format.
  // SCIENT-FORK-END

  it.effect("rejects a Windows package missing its expected WSL runtime", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeWindowsPayloadFixture({ copyUnpackedNatives: true });
        const error = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
          expectWslRuntime: true,
        }).pipe(Effect.flip);

        assert.instanceOf(error, WindowsPackagedPayloadValidationError);
        assert.equal(error.reason, "wsl-runtime-missing");
      }),
    ),
  );

  it.effect.each(["forbidden", "source-map"] as const)(
    "rejects %s members in the emitted WSL archive",
    (wslRuntime) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeWindowsPayloadFixture({
            copyUnpackedNatives: true,
            wslRuntime,
          });
          const error = yield* validateWindowsPackagedPayload({
            stageDistDir: fixture.stageDistDir,
            appExecutableName: fixture.appExecutableName,
            targetArch: "x64",
            expectWslRuntime: true,
          }).pipe(Effect.flip);

          assert.instanceOf(error, WindowsPackagedPayloadValidationError);
          assert.equal(error.reason, "wsl-runtime-invalid");
        }),
      ),
  );

  it.effect("rejects an embedded archive without the Linux node-pty binary", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeWindowsPayloadFixture({
          copyUnpackedNatives: true,
          wslRuntime: "missing-pty",
        });
        const error = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
          expectWslRuntime: true,
        }).pipe(Effect.flip);

        assert.instanceOf(error, WindowsPackagedPayloadValidationError);
        assert.equal(error.reason, "wsl-runtime-invalid");
        assert.deepStrictEqual(error.missingFiles, [
          "node_modules/node-pty/prebuilds/linux-x64/pty.node",
        ]);
      }),
    ),
  );

  it.effect("rejects an emitted WSL archive whose sidecar digest does not match", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeWindowsPayloadFixture({
          copyUnpackedNatives: true,
          wslRuntime: "bad-digest",
        });
        const error = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
          expectWslRuntime: true,
        }).pipe(Effect.flip);

        assert.instanceOf(error, WindowsPackagedPayloadValidationError);
        assert.equal(error.reason, "wsl-runtime-invalid");
      }),
    ),
  );

  it.effect("rejects a cross-architecture Windows payload without its primary executable", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const fixture = yield* makeWindowsPayloadFixture({
          copyUnpackedNatives: true,
          targetArch: "arm64",
        });
        const executablePath = path.join(fixture.packagedAppDir, fixture.appExecutableName);
        yield* fs.remove(executablePath);

        const error = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "arm64",
        }).pipe(Effect.flip);

        assert.instanceOf(error, WindowsPrimaryNativeProbeError);
        assert.equal(error.executablePath, executablePath);
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.succeed(HostProcess.Platform, "win32"),
          Layer.succeed(HostProcess.Architecture, "x64"),
        ),
      ),
    ),
  );

  it.effect("rejects a packaged sidecar whose ASAR-unpacked native is missing", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeWindowsPayloadFixture({ copyUnpackedNatives: false });
        const error = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
        }).pipe(Effect.flip);

        assert.instanceOf(error, WindowsPackagedPayloadValidationError);
        assert.equal(error.reason, "unpacked-native-missing");
        assert.deepStrictEqual(error.missingFiles, [
          "server.asar.unpacked/node_modules/native/addon.node",
        ]);
      }),
    ),
  );

  it.effect("rejects directories in place of packaged executable files", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const fixture = yield* makeWindowsPayloadFixture({ copyUnpackedNatives: true });
        const nativePath = path.join(
          fixture.packagedAppDir,
          "resources/server.asar.unpacked/node_modules/native/addon.node",
        );
        yield* fs.remove(nativePath);
        yield* fs.makeDirectory(nativePath);

        const nativeError = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
        }).pipe(Effect.flip);
        assert.instanceOf(nativeError, WindowsPackagedPayloadValidationError);
        assert.equal(nativeError.reason, "unpacked-native-missing");
        assert.deepStrictEqual(nativeError.missingFiles, [
          "server.asar.unpacked/node_modules/native/addon.node",
        ]);

        yield* fs.remove(nativePath, { recursive: true });
        yield* fs.writeFileString(nativePath, "native-binary");
        const resourceMonitorPath = path.join(
          fixture.packagedAppDir,
          "resources/resource-monitor/scient-resource-monitor.exe",
        );
        yield* fs.remove(resourceMonitorPath);
        yield* fs.makeDirectory(resourceMonitorPath);

        const resourceMonitorError = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
        }).pipe(Effect.flip);
        assert.instanceOf(resourceMonitorError, WindowsPackagedPayloadValidationError);
        assert.equal(resourceMonitorError.reason, "resource-monitor-missing");
        assert.deepStrictEqual(resourceMonitorError.missingFiles, [
          "resource-monitor/scient-resource-monitor.exe",
        ]);

        yield* fs.remove(resourceMonitorPath, { recursive: true });
        yield* fs.writeFileString(resourceMonitorPath, "monitor");
        const publicationPath = path.join(
          fixture.packagedAppDir,
          "resources/file-exchange/scient-file-publication.exe",
        );
        yield* fs.remove(publicationPath);
        yield* fs.makeDirectory(publicationPath);
        const publicationError = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
        }).pipe(Effect.flip);
        assert.instanceOf(publicationError, WindowsPackagedPayloadValidationError);
        assert.equal(publicationError.reason, "file-publication-missing");
        assert.deepStrictEqual(publicationError.missingFiles, [
          "file-exchange/scient-file-publication.exe",
        ]);
        yield* fs.remove(publicationPath, { recursive: true });
        yield* fs.writeFileString(publicationPath, "publication");
        const syncTexPath = path.join(
          fixture.packagedAppDir,
          "resources/synctex-runtime/synctex.exe",
        );
        yield* fs.remove(syncTexPath);
        yield* fs.makeDirectory(syncTexPath);

        const syncTexError = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
        }).pipe(Effect.flip);
        assert.instanceOf(syncTexError, WindowsPackagedPayloadValidationError);
        assert.equal(syncTexError.reason, "synctex-runtime-missing");
        assert.deepStrictEqual(syncTexError.missingFiles, ["synctex-runtime/synctex.exe"]);
      }),
    ),
  );

  it.effect("rejects a Windows payload that regresses above the file-count budget", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeWindowsPayloadFixture({ copyUnpackedNatives: true });
        const error = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
          fileLimit: 2,
        }).pipe(Effect.flip);

        assert.instanceOf(error, WindowsPackagedPayloadValidationError);
        assert.equal(error.reason, "file-limit-exceeded");
        assert.isAbove(error.fileCount ?? 0, 2);
      }),
    ),
  );

  it.effect("enforces the original core budget after validating component inventories", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const fixture = yield* makeWindowsPayloadFixture({ copyUnpackedNatives: true });
        // Fixture has ten core files, plus the 35 approved component files.
        for (let index = 0; index < 70; index += 1) {
          yield* fs.writeFileString(
            path.join(fixture.packagedAppDir, `padding-${index}.txt`),
            "core",
          );
        }
        const options = {
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64" as const,
        };
        const valid = yield* validateWindowsPackagedPayload(options);
        assert.equal(valid.fileCount, 115);
        yield* fs.writeFileString(path.join(fixture.packagedAppDir, "spill.txt"), "core");
        const error = yield* validateWindowsPackagedPayload(options).pipe(Effect.flip);
        assert.instanceOf(error, WindowsPackagedPayloadValidationError);
        assert.equal(error.reason, "file-limit-exceeded");
        assert.equal(error.fileCount, 116);
        assert.equal(error.fileLimit, 115);
        assert.include(error.message, "core=81");
      }),
    ).pipe(Effect.provideService(HostProcess.Platform, "linux")),
  );

  it.effect.each([
    { file: "resources/node_modules/@cursor/sdk-win32-x64/extra.dll", remove: false },
    {
      file: "resources/app.asar.unpacked/node_modules/@yuuang/ffi-rs-win32-ia32-msvc/ffi-rs.win32-ia32-msvc.node",
      remove: false,
    },
  ])("rejects an invalid final package component: $file", ({ file, remove }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const fixture = yield* makeWindowsPayloadFixture({ copyUnpackedNatives: true });
        const target = path.join(fixture.packagedAppDir, file);
        if (remove) yield* fs.remove(target);
        else {
          yield* fs.makeDirectory(path.dirname(target), { recursive: true });
          yield* fs.writeFileString(target, "unexpected");
        }
        const error = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
        }).pipe(Effect.flip);
        assert.instanceOf(error, WindowsPackagedPayloadValidationError);
        assert.equal(error.reason, "component-inventory-invalid");
        assert.include(error.message, file);
      }),
    ),
  );

  it.effect("rejects a sidecar whose extracted server bundle cannot resolve", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const fixture = yield* makeWindowsPayloadFixture({
          copyUnpackedNatives: true,
          serverEntrySource: 'import "t3code-deliberately-missing-package";\n',
        });
        const error = yield* verifyPackagedBundleIsSelfContained({
          asarPath: path.join(fixture.packagedAppDir, "resources", WINDOWS_SERVER_ASAR_RESOURCE),
          verbose: false,
        }).pipe(Effect.flip);

        assert.instanceOf(error, BundleNotSelfContainedError);
        assert.include(error.output, "t3code-deliberately-missing-package");
      }),
    ),
  );

  it.effect("rejects a Linux x64 app whose unpacked native is an aarch64 ELF", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeLinuxPackagedAppFixture({
          nativeElfMachine: ELF_MACHINE_AARCH64,
        });
        const exit = yield* validateLinuxPackagedPayload({
          stageDistDir: fixture.stageDistDir,
        }).pipe(Effect.exit);

        assert.isTrue(Exit.isFailure(exit), "validation accepted an aarch64 native in the x64 app");
        if (Exit.isFailure(exit)) {
          assert.include(Cause.pretty(exit.cause), "node_modules/native/addon.node");
        }
      }),
    ),
  );

  it.effect("rejects a macOS app whose packaged server bundle cannot resolve", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makePackagedAppFixture({
          serverEntrySource: 'import "t3code-deliberately-missing-package";\n',
        });
        const error = yield* validateMacPackagedPayload({
          stageDistDir: fixture.stageDistDir,
        }).pipe(Effect.flip);

        assert.instanceOf(error, BundleNotSelfContainedError);
        assert.include(error.output, "t3code-deliberately-missing-package");
      }),
    ),
  );

  it.effect("never runs an untrusted macOS bundle", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const marker = path.join(yield* fs.makeTempDirectoryScoped(), "ran");
        const fixture = yield* makePackagedAppFixture({
          serverEntrySource: `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "");\n`,
        });
        yield* validateMacPackagedPayload({ stageDistDir: fixture.stageDistDir });
        assert.isFalse(yield* fs.exists(marker));
      }),
    ).pipe(
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({ env: { T3CODE_DESKTOP_UNTRUSTED_BUNDLE: "true" } }),
        ),
      ),
    ),
  );

  // SCIENT-FORK: Scient has no macOS PR preview workflow, so T3's check of its wiring is not carried.

  it("derives macOS passkey signing configuration from the Clerk publishable key", () => {
    const configuration = resolveMacPasskeySigningConfiguration({
      T3CODE_APPLE_TEAM_ID: "abc1234567",
      T3CODE_MACOS_PROVISIONING_PROFILE: "/tmp/t3code.provisionprofile",
      T3CODE_CLERK_PUBLISHABLE_KEY: `pk_test_${btoa("example.clerk.accounts.dev$")}`,
    });

    assert.deepStrictEqual(configuration, {
      appId: "com.scientfactory.scient",
      teamId: "ABC1234567",
      rpDomains: ["example.clerk.accounts.dev"],
      provisioningProfilePath: "/tmp/t3code.provisionprofile",
    });
  });

  it("normalizes explicit macOS passkey RP domains and renders required entitlements", () => {
    const configuration = resolveMacPasskeySigningConfiguration({
      T3CODE_APPLE_TEAM_ID: "ABC1234567",
      T3CODE_MACOS_PROVISIONING_PROFILE: "/tmp/t3code.provisionprofile",
      T3CODE_CLERK_PASSKEY_RP_DOMAINS:
        " Clerk.Example.com,example.clerk.accounts.dev,clerk.example.com ",
    });
    const entitlements = renderMacPasskeyEntitlements(configuration, {
      touchIdKeychainAccessGroup: undefined,
      browserPasskeys: false,
    });

    assert.deepStrictEqual(configuration.rpDomains, [
      "clerk.example.com",
      "example.clerk.accounts.dev",
    ]);
    assert.include(entitlements, "<string>ABC1234567.com.scientfactory.scient</string>");
    assert.include(entitlements, "<string>webcredentials:clerk.example.com</string>");
    assert.include(entitlements, "<string>webcredentials:example.clerk.accounts.dev</string>");
    assert.include(entitlements, "<key>com.apple.security.cs.allow-jit</key>");
    assert.match(
      entitlements,
      /<key>com\.apple\.security\.automation\.apple-events<\/key>\s*<true\/>/u,
    );
    assert.match(entitlements, /<key>com\.apple\.security\.device\.camera<\/key>\s*<true\/>/u);
    assert.match(entitlements, /<key>com\.apple\.security\.device\.audio-input<\/key>\s*<true\/>/u);
    assert.notInclude(entitlements, "keychain-access-groups");
    assert.notInclude(entitlements, "com.apple.developer.web-browser.public-key-credential");
  });

  it("grants in-app browser passkey entitlements only when the provisioning profile does", () => {
    const configuration = { appId: "com.scientfactory.scient", teamId: "ABC1234567" };
    const profile = (entitlements: string, outside = "") =>
      `0\x82\x1f\x9a\x06\t*\x86H<?xml version="1.0"?><plist version="1.0"><dict>${outside}<key>Entitlements</key><dict>${entitlements}</dict></dict></plist>\x00\x01`;
    const teamWildcardGroups = `<key>keychain-access-groups</key>
      <array>
        <string>ABC1234567.*</string>
        <string>com.apple.token</string>
      </array>`;

    assert.deepStrictEqual(resolveMacWebAuthnEntitlements(profile(""), configuration), {
      touchIdKeychainAccessGroup: undefined,
      browserPasskeys: false,
    });
    assert.deepStrictEqual(
      resolveMacWebAuthnEntitlements(
        profile("<key>keychain-access-groups</key><array><string>OTHERTEAM1.*</string></array>"),
        configuration,
      ),
      { touchIdKeychainAccessGroup: undefined, browserPasskeys: false },
    );
    assert.deepStrictEqual(
      resolveMacWebAuthnEntitlements(
        profile(
          `<!-- ${teamWildcardGroups}
          <key>com.apple.developer.web-browser.public-key-credential</key><true/> -->
          <key>com.apple.developer.web-browser.public-key-credential</key><false/>`,
          teamWildcardGroups,
        ),
        configuration,
      ),
      { touchIdKeychainAccessGroup: undefined, browserPasskeys: false },
    );
    assert.deepStrictEqual(
      resolveMacWebAuthnEntitlements(
        profile(
          `${teamWildcardGroups}
          <key>com.apple.developer.web-browser.public-key-credential</key>
          <true/>`,
        ),
        configuration,
      ),
      {
        touchIdKeychainAccessGroup: "ABC1234567.com.scientfactory.scient.webauthn",
        browserPasskeys: true,
      },
    );

    const entitlements = renderMacPasskeyEntitlements(
      { ...configuration, rpDomains: ["clerk.example.com"], provisioningProfilePath: "" },
      resolveMacWebAuthnEntitlements(
        profile(
          `${teamWildcardGroups}<key>com.apple.developer.web-browser.public-key-credential</key><true/>`,
        ),
        configuration,
      ),
    );
    assert.match(
      entitlements,
      /<key>keychain-access-groups<\/key>\s*<array>\s*<string>ABC1234567\.com\.scientfactory\.scient\.webauthn<\/string>\s*<\/array>/u,
    );
    assert.match(
      entitlements,
      /<key>com\.apple\.developer\.web-browser\.public-key-credential<\/key>\s*<true\/>/u,
    );
  });

  it.effect.each(["valid", "digest", "arch", "source", "missing", "inventory", "PE"] as const)(
    "stages exact-source Windows publication prerequisites: %s",
    (condition) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* fs.makeTempDirectoryScoped({ prefix: "scient-win-native-test-" });
          const sourceDir = path.join(root, "source");
          const stageResourcesDir = path.join(root, "resources");
          const files: Record<string, string> = {};
          for (const file of WINDOWS_NATIVE_RESOURCE_FILES) {
            const source = path.join(sourceDir, file);
            yield* fs.makeDirectory(path.dirname(source), { recursive: true });
            const bytes = new Uint8Array(128);
            if (/\.(exe|dll)$/.test(file)) {
              bytes.set([0x4d, 0x5a]);
              const view = new DataView(bytes.buffer);
              view.setUint32(0x3c, 64, true);
              view.setUint32(64, 0x4550, true);
              view.setUint16(68, condition === "PE" ? 0xaa64 : 0x8664, true);
            }
            yield* fs.writeFile(source, bytes);
            files[file] = NodeCrypto.createHash("sha256").update(bytes).digest("hex");
          }
          if (condition === "digest") files[WINDOWS_NATIVE_RESOURCE_FILES[0]] = "0".repeat(64);
          if (condition === "missing")
            yield* fs.remove(path.join(sourceDir, WINDOWS_NATIVE_RESOURCE_FILES[0]));
          if (condition === "inventory") files["unexpected.dll"] = "0".repeat(64);
          yield* fs.writeFileString(
            path.join(sourceDir, "receipt.json"),
            JSON.stringify({
              schemaVersion: 1,
              platform: "win32",
              arch: condition === "arch" ? "arm64" : "x64",
              sourceSha: (condition === "source" ? "b" : "a").repeat(40),
              files,
            }),
          );
          const stage = stageWindowsNativeResources({
            sourceDir,
            stageResourcesDir,
            arch: "x64",
            sourceCommit: "a".repeat(12),
          });
          if (condition !== "valid") {
            const error = yield* stage.pipe(Effect.flip);
            assert.instanceOf(error, BuildCommandFailedError);
            assert.isFalse(yield* fs.exists(stageResourcesDir));
          } else {
            yield* stage;
            for (const file of WINDOWS_NATIVE_RESOURCE_FILES)
              assert.isTrue(yield* fs.exists(path.join(stageResourcesDir, file)), file);
            assert.isFalse(yield* fs.exists(path.join(stageResourcesDir, "receipt.json")));
          }
        }),
      ),
  );

  it.effect("signs Windows builds with signtool on Windows and the jsign hook elsewhere", () =>
    Effect.gen(function* () {
      const signedWinConfig = (hostPlatform: string) =>
        createBuildConfig("win", "nsis", "1.2.3", true, false, undefined, undefined).pipe(
          Effect.map((config) => config.win as Record<string, unknown>),
          Effect.provideService(HostProcess.Platform, hostPlatform),
        );

      const onWindows = yield* signedWinConfig("win32");
      assert.equal((onWindows.azureSignOptions as Record<string, unknown>).publisherName, "T3");
      assert.notProperty(onWindows, "signtoolOptions");

      const onLinux = yield* signedWinConfig("linux");
      assert.notProperty(onLinux, "azureSignOptions");
      const signtoolOptions = onLinux.signtoolOptions as Record<string, unknown>;
      assert.match(signtoolOptions.sign as string, /scripts[\\/]lib[\\/]windows-jsign\.ts$/);
      assert.deepStrictEqual(signtoolOptions.signingHashAlgorithms, ["sha256"]);
      assert.deepStrictEqual(signtoolOptions.publisherName, ["T3"]);
    }).pipe(
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({
            env: {
              AZURE_TRUSTED_SIGNING_PUBLISHER_NAME: "T3",
              AZURE_TRUSTED_SIGNING_ENDPOINT: "https://eus.codesigning.azure.net/",
              AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME: "profile",
              AZURE_TRUSTED_SIGNING_ACCOUNT_NAME: "account",
            },
          }),
        ),
      ),
    ),
  );

  it("parses Windows bsdtar member listings with CRLF line endings", () => {
    assert.deepStrictEqual(
      parseWslRuntimeArchiveMembers(
        "./apps/server/dist/bin.mjs\r\nnode_modules/node-pty/package.json\r\n",
      ),
      ["apps/server/dist/bin.mjs", "node_modules/node-pty/package.json"],
    );
  });

  it("keeps Windows tar targets colon-free so GNU tar does not read them as remote hosts", () => {
    assert.equal(
      wslRuntimeArchiveTarTarget("..\\app\\apps\\desktop\\prod-resources\\wsl-runtime.tar.gz"),
      "../app/apps/desktop/prod-resources/wsl-runtime.tar.gz",
    );
    assert.equal(
      wslRuntimeArchiveTarTarget("../app/apps/desktop/prod-resources/wsl-runtime.tar.gz"),
      "../app/apps/desktop/prod-resources/wsl-runtime.tar.gz",
    );
  });

  // The staged source tree and the archive live in sibling stage directories,
  // so this covers the real call: on Windows the archive path is an absolute
  // C:\... path, and handing that to tar is what made Git's GNU tar try to
  // reach a host named "C".
  it.effect.each(["linux", "win32"])(
    "spawns $0 tar with an archive target relative to the staged source tree",
    (hostPlatform) => {
      const commands: Array<{
        readonly command: string;
        readonly args: ReadonlyArray<string>;
        readonly options: { readonly cwd?: string };
      }> = [];

      return Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const stageRoot = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-wsl-runtime-archive-",
          });
          const sourceDir = path.join(stageRoot, "server");
          const stageAppDir = path.join(stageRoot, "app");
          const archivePath = path.join(stageAppDir, WSL_RUNTIME_ARCHIVE_EXTRA_RESOURCE.from);
          const hashPath = path.join(stageAppDir, WSL_RUNTIME_ARCHIVE_HASH_EXTRA_RESOURCE.from);
          yield* stageWslRuntimeTreeFixture(sourceDir, "export const serve = 1;\n");

          const spawnerLayer = Layer.succeed(
            ChildProcessSpawner.ChildProcessSpawner,
            ChildProcessSpawner.make((command) => {
              const childProcess = command as unknown as (typeof commands)[number];
              commands.push(childProcess);
              // Stand in for tar: write the archive by resolving the -f target
              // against the cwd tar was spawned in, exactly as tar would.
              const target = path.resolve(
                childProcess.options.cwd ?? "",
                childProcess.args[1] ?? "",
              );
              return Effect.as(fs.writeFileString(target, "wsl-runtime-archive"), mockProcess(0));
            }),
          );

          yield* stageWslRuntimeArchive({ sourceDir, archivePath, hashPath }).pipe(
            Effect.provide(spawnerLayer),
            Effect.provideService(HostProcess.Platform, hostPlatform),
          );

          const tarCommand = commands.find(
            (command) =>
              command.command === (hostPlatform === "win32" ? windowsSystemTar() : "tar"),
          );
          if (tarCommand === undefined) return assert.fail("tar was not spawned");

          const target = tarCommand.args[1] ?? "";
          assert.equal(tarCommand.options.cwd, sourceDir);
          assert.notInclude(target, ":");
          assert.isFalse(path.isAbsolute(target));
          // Relative or not, tar has to land the archive where the build expects it.
          assert.equal(path.resolve(sourceDir, target), archivePath);
          assert.isTrue(yield* fs.exists(archivePath));

          // The archive digest both gates installation and names the cache.
          const hash = yield* fs.readFileString(hashPath);
          assert.match(hash.trim(), /^[0-9a-f]{64}$/);
        }),
      );
    },
  );

  it.effect("ships only Linux runtime members in the WSL archive", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-wsl-runtime-members-" });
        const sourceDir = path.join(root, "server");
        const archivePath = path.join(root, "wsl-runtime.tar.gz");
        const hashPath = `${archivePath}.sha256`;
        yield* stageWslRuntimeTreeFixture(sourceDir, "export const serve = 1;\n");

        const members = [
          "apps/server/dist/bin.mjs.map",
          "apps/server/dist/web/assets/chunk.js.map",
          "node_modules/example/index.js.map",
          "node_modules/example/nested/deeper/module.cjs.map",
          "node_modules/example/mapping.js",
          "node_modules/example/index.d.ts",
          "node_modules/example/LICENSE",
          "node_modules/node-pty/prebuilds/darwin-x64/pty.node",
          "node_modules/node-pty/prebuilds/win32-x64/pty.node",
          "node_modules/node-pty/build/Release/pty.node",
          "node_modules/node-pty/third_party/conpty/win10-x64/conpty.dll",
          "node_modules/@ff-labs/fff-bin-win32-x64/fff.dll",
          "node_modules/@ff-labs/fff-bin-linux-x64-gnu/libfff.so",
          "node_modules/@yuuang/ffi-rs-win32-x64-msvc/ffi.dll",
          "node_modules/@yuuang/ffi-rs-linux-x64-gnu/libffi.so",
          "node_modules/@napi-rs/canvas-win32-x64-msvc/skia.win32-x64-msvc.node",
          "node_modules/@napi-rs/canvas-win32-arm64-msvc/skia.win32-arm64-msvc.node",
          "node_modules/@napi-rs/canvas/js-binding.js",
          "node_modules/@napi-rs/canvas-linux-x64-gnu/skia.linux-x64-gnu.node",
          "node_modules/@napi-rs/canvas-linux-x64-musl/skia.linux-x64-musl.node",
          "node_modules/@napi-rs/keyring-win32-x64-msvc/keyring.win32-x64-msvc.node",
          "node_modules/@napi-rs/keyring-win32-arm64-msvc/keyring.win32-arm64-msvc.node",
          "node_modules/@napi-rs/keyring/index.js",
          "node_modules/@napi-rs/keyring-linux-x64-gnu/keyring.linux-x64-gnu.node",
          "node_modules/@napi-rs/keyring-linux-x64-musl/keyring.linux-x64-musl.node",
          "node_modules/@cursor/sdk-win32-x64/bin/rg.exe",
          "node_modules/@cursor/sdk-win32-arm64/bin/rg.exe",
          "node_modules/@cursor/sdk/dist/esm/index.js",
          "node_modules/@cursor/sdk-linux-x64/bin/rg",
          "node_modules/@cursor/sdk-linux-x64/vendor/tree-sitter/binding.node",
          "node_modules/@anthropic-ai/claude-agent-sdk-win32-x64/index.js",
          "node_modules/.bin/tool",
          "node_modules/.pnpm/lock.yaml",
          "node_modules/.modules.yaml",
          "node_modules/.pnpm-workspace-state-v1.json",
        ] as const;
        yield* Effect.forEach(
          members,
          (member) =>
            Effect.gen(function* () {
              const memberPath = path.join(sourceDir, member);
              yield* fs.makeDirectory(path.dirname(memberPath), { recursive: true });
              yield* fs.writeFileString(memberPath, member);
            }),
          { discard: true },
        );

        yield* stageWslRuntimeArchive({ sourceDir, archivePath, hashPath });
        const process = yield* spawner.spawn(
          ChildProcess.make("tar", ["-tzf", archivePath], {
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
          }),
        );
        const listing = yield* process.stdout.pipe(
          Stream.decodeText(),
          Stream.runFold(
            () => "",
            (output, chunk) => output + chunk,
          ),
        );
        assert.equal(Number(yield* process.exitCode), 0);

        assert.include(listing, "apps/server/dist/bin.mjs");
        assert.include(listing, "node_modules/example/mapping.js");
        assert.include(listing, "node_modules/example/index.d.ts");
        assert.include(listing, "node_modules/example/LICENSE");
        assert.isFalse(
          parseWslRuntimeArchiveMembers(listing).some((member) => member.endsWith(".map")),
        );
        // Filtering the archive must not delete maps from the debug/build tree.
        assert.isTrue(yield* fs.exists(path.join(sourceDir, "apps/server/dist/bin.mjs.map")));
        assert.include(listing, "node_modules/node-pty/prebuilds/linux-x64/pty.node");
        assert.include(listing, "node_modules/@ff-labs/fff-bin-linux-x64-gnu/libfff.so");
        assert.include(listing, "node_modules/@yuuang/ffi-rs-linux-x64-gnu/libffi.so");
        for (const retained of members.filter((member) => member.includes("-linux-"))) {
          assert.include(listing, retained);
        }
        for (const wrapper of [
          "node_modules/@napi-rs/canvas/js-binding.js",
          "node_modules/@napi-rs/keyring/index.js",
          "node_modules/@cursor/sdk/dist/esm/index.js",
        ]) {
          assert.include(listing, wrapper);
        }
        for (const excluded of [
          "prebuilds/darwin-",
          "prebuilds/win32-",
          "node-pty/build",
          "third_party/conpty",
          "fff-bin-win32-",
          "ffi-rs-win32-",
          "canvas-win32-",
          "keyring-win32-",
          "sdk-win32-",
          "claude-agent-sdk-",
          "node_modules/.bin",
          "node_modules/.pnpm",
          "node_modules/.modules.yaml",
          "node_modules/.pnpm-workspace-state-v1.json",
        ]) {
          assert.notInclude(listing, excluded);
        }
        // Tar exclusions must not mutate the shared tree packed for Windows.
        for (const member of members.filter((member) => member.includes("-win32-"))) {
          assert.equal(yield* fs.readFileString(path.join(sourceDir, member)), member);
        }
      }),
    ),
  );

  // SCIENT-FORK:START

  // regression: 85fe62d402 Stage fff native binaries in desktop builds (#3109)
  it("promotes target fff binaries to direct staged dependencies", () => {
    assert.deepStrictEqual(resolveFffNativeDependencies("mac", "arm64", "0.10.3"), {
      "@ff-labs/fff-bin-darwin-arm64": "0.10.3",
    });
    assert.deepStrictEqual(resolveFffNativeDependencies("mac", "universal", "0.10.3"), {
      "@ff-labs/fff-bin-darwin-arm64": "0.10.3",
      "@ff-labs/fff-bin-darwin-x64": "0.10.3",
    });
    assert.deepStrictEqual(resolveFffNativeDependencies("win", "x64", "0.10.3"), {
      "@ff-labs/fff-bin-win32-x64": "0.10.3",
    });
    assert.deepStrictEqual(resolveFffNativeDependencies("linux", "x64", "0.10.3"), {
      "@ff-labs/fff-bin-linux-x64-gnu": "0.10.3",
    });
    assert.deepStrictEqual(resolveFffNativeDependencies("linux", "arm64", "0.10.3"), {
      "@ff-labs/fff-bin-linux-arm64-gnu": "0.10.3",
    });
  });
  // SCIENT-FORK:END

  // SCIENT-FORK:START

  // regression: 409ff90a14 Nightly release channel (#2012)
  it.effect("normalizes mock update server ports from env-style strings", () =>
    Effect.gen(function* () {
      assert.equal(yield* resolveMockUpdateServerPort(undefined), undefined);
      assert.equal(yield* resolveMockUpdateServerPort(""), undefined);
      assert.equal(yield* resolveMockUpdateServerPort("   "), undefined);
      assert.equal(yield* resolveMockUpdateServerPort("4123"), 4123);
    }),
  );
  // SCIENT-FORK:END

  // SCIENT-FORK:START

  // regression: 60dc4af916 [codex] Structure desktop build script failures (#3452)
  it("classifies invalid configured ports with the decoder's number grammar", () => {
    const cause = new Error("invalid configured port");

    assert.equal(
      InvalidMockUpdateServerPortError.fromConfigValue("0x10", cause).reason,
      "not-numeric",
    );
    assert.equal(
      InvalidMockUpdateServerPortError.fromConfigValue("12.5", cause).reason,
      "not-integer",
    );
    assert.equal(
      InvalidMockUpdateServerPortError.fromConfigValue("65536", cause).reason,
      "out-of-range",
    );
    assert.strictEqual(
      InvalidMockUpdateServerPortError.fromConfigValue("0x10", cause).cause,
      cause,
    );
  });
  // SCIENT-FORK:END

  // SCIENT-FORK:START

  it.effect("rejects universal builds on Linux and Windows before staging binaries", () =>
    Effect.gen(function* () {
      for (const platform of ["linux", "win"] as const) {
        const error = yield* Effect.flip(
          resolveBuildOptions({
            platform: Option.some(platform),
            target: Option.none(),
            arch: Option.some("universal"),
            buildVersion: Option.none(),
            outputDir: Option.none(),
            skipBuild: Option.none(),
            keepStage: Option.none(),
            signed: Option.none(),
            verbose: Option.none(),
            mockUpdates: Option.none(),
            mockUpdateServerPort: Option.none(),
            wslPrebuild: Option.none(),
            syncTexRuntime: Option.none(),
            wslSyncTexRuntime: Option.none(),
          }),
        );

        assert.instanceOf(error, UnsupportedDesktopBuildArchitectureError);
        assert.deepStrictEqual(error.supportedArchitectures, ["x64", "arm64"]);
      }
    }),
  );

  it.effect("preserves explicit false boolean flags over true env defaults", () =>
    Effect.gen(function* () {
      const resolved = yield* resolveBuildOptions({
        platform: Option.some("mac"),
        target: Option.none(),
        arch: Option.some("arm64"),
        buildVersion: Option.none(),
        outputDir: Option.some("release-test"),
        skipBuild: Option.some(false),
        keepStage: Option.some(false),
        signed: Option.some(false),
        verbose: Option.some(false),
        mockUpdates: Option.some(false),
        mockUpdateServerPort: Option.none(),
        wslPrebuild: Option.none(),
        syncTexRuntime: Option.none(),
        wslSyncTexRuntime: Option.none(),
      }).pipe(
        Effect.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnv({
              env: {
                T3CODE_DESKTOP_SKIP_BUILD: "true",
                T3CODE_DESKTOP_KEEP_STAGE: "true",
                T3CODE_DESKTOP_SIGNED: "true",
                T3CODE_DESKTOP_VERBOSE: "true",
                T3CODE_DESKTOP_MOCK_UPDATES: "true",
              },
            }),
          ),
        ),
      );

      assert.equal(resolved.skipBuild, false);
      assert.equal(resolved.keepStage, false);
      assert.equal(resolved.signed, false);
      assert.equal(resolved.verbose, false);
      assert.equal(resolved.mockUpdates, false);
    }),
  );
  // SCIENT-FORK:END
});
