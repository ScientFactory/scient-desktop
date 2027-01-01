// oxlint-disable effecttsgo/node-builtin-import -- Tests use Node's glob matcher to verify electron-builder exclusions.
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  createPackage,
  createPackageWithOptions,
  extractFile,
  listPackage,
  uncache,
} from "@electron/asar";
import { assert, describe, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as FileSystem from "effect/FileSystem";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { windowsSystemTar } from "./lib/windows-tar.ts";

import {
  BuildCommandFailedError,
  parseWslRuntimeArchiveMembers,
  createBuildConfig,
  createStageWorkspaceConfig,
  DESKTOP_EXTRA_RESOURCES,
  DesktopBuildPackageVersionMismatchError,
  InvalidDesktopBuildVersionError,
  packWindowsServerAsar,
  validatePackagedComputeBridges,
  validatePackagedDesktopRuntimeResources,
  resolveServerRuntimeDependencies,
  resolveDesktopUpdateChannel,
  stageWindowsServerDist,
  stageWslRuntimeArchive,
  validateDesktopBuildPackageVersions,
  validateWindowsPackagedPayload,
  WindowsPackagedPayloadValidationError,
  renderWindowsConversationAssociationInclude,
  WINDOWS_NATIVE_ASAR_UNPACK_GLOB,
  COMPUTE_BRIDGE_ASAR_UNPACK_DIR,
  stageCursorSdkPlatformPackages,
  stageAndPackWindowsServerAsar,
  CursorSdkPlatformPackagesMissingError,
  WINDOWS_SERVER_ASAR_RESOURCE,
  WINDOWS_NATIVE_RESOURCE_FILES,
  stageWindowsNativeResources,
  WSL_RUNTIME_ARCHIVE_EXTRA_RESOURCE,
  WSL_RUNTIME_ARCHIVE_HASH_EXTRA_RESOURCE,
  WSL_RUNTIME_ARCHIVE_HASH_NAME,
  WSL_RUNTIME_ARCHIVE_NAME,
  findForbiddenWslRuntimeArchiveMember,
  wslRuntimeArchiveTarTarget,
  createStagePatchedDependencies,
  resolveFffNativeDependencies,
  resolveDesktopRuntimeDependencies,
  resolveGitHubPublishConfig,
} from "./build-desktop-artifact.ts";
import { windowsCursorFiles, windowsTranscribeFiles } from "./lib/windows-payload.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";

import {
  cursorFixtureContents,
  makeWindowsPayloadFixture,
  writeLicensedPackages,
} from "./build-desktop-artifact.scient.testkit.ts";

const stagePackageExtensions = {
  "electron-webauthn": { peerDependenciesMeta: { typescript: { optional: true } } },
  "@electron-webauthn/macos": { peerDependenciesMeta: { typescript: { optional: true } } },
};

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

const isCursorSdkPlatformPackagesMissingError = Schema.is(CursorSdkPlatformPackagesMissingError);

const makeSlimWindowsFixture = Effect.fn("test.makeSlimWindowsFixture")(function* (options?: {
  readonly injectLinuxAsarEntry?: boolean;
  readonly injectWslArchive?: boolean;
  readonly omitResourceMonitor?: boolean;
  readonly omitSlimWslMarker?: boolean;
  readonly unlistedPackage?: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "scient-slim-win-" });
  const sourceDir = path.join(tempDir, "server-source");
  const serverEntryPath = path.join(sourceDir, "apps/server/dist/bin.mjs");
  const nativePath = path.join(sourceDir, "node_modules/native/addon.node");
  yield* fs.makeDirectory(path.dirname(serverEntryPath), { recursive: true });
  yield* fs.makeDirectory(path.dirname(nativePath), { recursive: true });
  yield* fs.writeFileString(serverEntryPath, "console.log('server');\n");
  yield* fs.writeFileString(nativePath, "MZ native-binary");
  const cursorFiles = windowsCursorFiles("x64", false).map(
    (name) => `node_modules/@cursor/${name}`,
  );
  yield* writeLicensedPackages({ sourceDir, cursorFiles, omit: options?.unlistedPackage });

  const generatedAsarPath = path.join(tempDir, WINDOWS_SERVER_ASAR_RESOURCE);
  if (options?.injectLinuxAsarEntry) {
    const linuxNative = path.join(sourceDir, "node_modules/@napi-rs/canvas-linux-x64-gnu/index.js");
    yield* fs.makeDirectory(path.dirname(linuxNative), { recursive: true });
    yield* fs.writeFileString(linuxNative, "module.exports = {};\n");
    // Pack with linuxServerBackend: true so the Linux entry actually lands inside server.asar.
    yield* packWindowsServerAsar({
      sourceDir,
      asarPath: generatedAsarPath,
      arch: "x64",
      linuxServerBackend: true,
    });
  } else {
    yield* packWindowsServerAsar({
      sourceDir,
      asarPath: generatedAsarPath,
      arch: "x64",
      linuxServerBackend: false,
    });
  }

  const stageDistDir = path.join(tempDir, "dist");
  const packagedAppDir = path.join(stageDistDir, "win-unpacked");
  const resourcesDir = path.join(packagedAppDir, "resources");
  yield* fs.makeDirectory(path.join(resourcesDir, "resource-monitor"), { recursive: true });
  yield* fs.makeDirectory(path.join(resourcesDir, "file-exchange"), { recursive: true });
  yield* fs.makeDirectory(path.join(resourcesDir, "synctex-runtime"), { recursive: true });
  yield* fs.makeDirectory(path.join(resourcesDir, "windows-launcher"), { recursive: true });
  for (const name of ["scient-win-launcher.exe", "7z.exe", "7z.dll", "LICENSE.7zip"]) {
    yield* fs.writeFileString(path.join(resourcesDir, "windows-launcher", name), name);
  }
  const appAsarSourceDir = path.join(tempDir, "app-asar-source");
  yield* fs.makeDirectory(appAsarSourceDir, { recursive: true });
  yield* fs.writeFileString(
    path.join(appAsarSourceDir, "package.json"),
    JSON.stringify({
      name: "scient-next",
      ...(options?.omitSlimWslMarker ? {} : { scientWslRuntimeOmitted: true }),
    }),
  );
  yield* Effect.promise(() => createPackage(appAsarSourceDir, path.join(resourcesDir, "app.asar")));
  yield* fs.copyFile(generatedAsarPath, path.join(resourcesDir, WINDOWS_SERVER_ASAR_RESOURCE));
  yield* fs.copy(
    `${generatedAsarPath}.unpacked`,
    path.join(resourcesDir, `${WINDOWS_SERVER_ASAR_RESOURCE}.unpacked`),
  );
  if (!options?.omitResourceMonitor) {
    yield* fs.writeFileString(
      path.join(resourcesDir, "resource-monitor/scient-resource-monitor.exe"),
      "monitor",
    );
  }
  yield* fs.writeFileString(
    path.join(resourcesDir, "file-exchange/scient-file-publication.exe"),
    "publication",
  );
  for (const file of ["synctex.exe", "provenance.json", "LICENSE.synctex", "LICENSE.zlib"]) {
    yield* fs.writeFileString(path.join(resourcesDir, "synctex-runtime", file), file);
  }
  for (const file of cursorFiles) {
    const target = path.join(resourcesDir, file);
    yield* fs.makeDirectory(path.dirname(target), { recursive: true });
    yield* fs.writeFileString(target, cursorFixtureContents(file));
  }
  for (const file of windowsTranscribeFiles("x64")) {
    const target = path.join(
      resourcesDir,
      "server.asar.unpacked/node_modules/@transcribe-cpp/win32-x64-cpu-vulkan",
      file,
    );
    yield* fs.makeDirectory(path.dirname(target), { recursive: true });
    yield* fs.writeFileString(target, "speech fixture");
  }
  if (options?.injectWslArchive) {
    yield* fs.writeFileString(path.join(resourcesDir, WSL_RUNTIME_ARCHIVE_NAME), "tar");
    yield* fs.writeFileString(
      path.join(resourcesDir, WSL_RUNTIME_ARCHIVE_HASH_NAME),
      "a".repeat(64),
    );
  }
  const appExecutableName = "Scient.exe";
  yield* fs.writeFileString(path.join(packagedAppDir, appExecutableName), "electron");
  return { stageDistDir, packagedAppDir, appExecutableName };
});

const linuxHostLayer = Layer.mergeAll(
  NodeServices.layer,
  Layer.succeed(HostProcess.Platform, "linux" as NodeJS.Platform),
  Layer.succeed(HostProcess.Architecture, "x64"),
);

describe("Scient WSL runtime archive", () => {
  it("accepts the Linux runtime and the Windows-named sources Linux packages carry", () => {
    assert.isUndefined(
      findForbiddenWslRuntimeArchiveMember([
        "apps/server/dist/bin.mjs",
        "node_modules/@transcribe-cpp/linux-x64-cpu-vulkan/libtranscribe.so",
        "node_modules/@koromix/koffi-linux-x64/linux_x64/koffi.node",
        "node_modules/koffi/src/koffi/src/win32.cc",
        "node_modules/node-pty/lib/windowsPtyAgent.js",
      ]),
    );
  });

  it("refuses Windows-only packages, listed or not", () => {
    for (const member of [
      "node_modules/@transcribe-cpp/win32-x64-cpu-vulkan/ggml-vulkan.dll",
      "node_modules/@koromix/koffi-win32-arm64/win32_arm64/koffi.node",
      "node_modules/@example/addon-win32-x64-msvc/addon.node",
      "node_modules/example-win32-x64/index.node",
    ]) {
      assert.strictEqual(findForbiddenWslRuntimeArchiveMember([member]), member);
    }
  });

  it.effect(
    "validates slim Windows payloads and rejects injected WSL archive, Linux ASAR entries, or missing Windows helpers",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const clean = yield* makeSlimWindowsFixture();
          const result = yield* validateWindowsPackagedPayload({
            stageDistDir: clean.stageDistDir,
            appExecutableName: clean.appExecutableName,
            targetArch: "x64",
            expectWslRuntime: false,
            linuxServerBackend: false,
          });
          assert.strictEqual(result.packagedAppDir, clean.packagedAppDir);

          const withArchive = yield* makeSlimWindowsFixture({ injectWslArchive: true });
          const archiveFailure = yield* validateWindowsPackagedPayload({
            stageDistDir: withArchive.stageDistDir,
            appExecutableName: withArchive.appExecutableName,
            targetArch: "x64",
            expectWslRuntime: false,
            linuxServerBackend: false,
          }).pipe(Effect.flip);
          assert.strictEqual(archiveFailure._tag, "WindowsPackagedPayloadValidationError");
          if (archiveFailure._tag === "WindowsPackagedPayloadValidationError") {
            assert.strictEqual(archiveFailure.reason, "wsl-runtime-invalid");
          }

          const withLinuxAsar = yield* makeSlimWindowsFixture({ injectLinuxAsarEntry: true });
          const linuxAsarFailure = yield* validateWindowsPackagedPayload({
            stageDistDir: withLinuxAsar.stageDistDir,
            appExecutableName: withLinuxAsar.appExecutableName,
            targetArch: "x64",
            expectWslRuntime: false,
            linuxServerBackend: false,
          }).pipe(Effect.flip);
          assert.strictEqual(linuxAsarFailure._tag, "WindowsPackagedPayloadValidationError");
          if (linuxAsarFailure._tag === "WindowsPackagedPayloadValidationError") {
            assert.strictEqual(linuxAsarFailure.reason, "sidecar-invalid");
          }

          const missingHelper = yield* makeSlimWindowsFixture({ omitResourceMonitor: true });
          const missingFailure = yield* validateWindowsPackagedPayload({
            stageDistDir: missingHelper.stageDistDir,
            appExecutableName: missingHelper.appExecutableName,
            targetArch: "x64",
            expectWslRuntime: false,
            linuxServerBackend: false,
          }).pipe(Effect.flip);
          assert.strictEqual(missingFailure._tag, "WindowsPackagedPayloadValidationError");
          if (missingFailure._tag === "WindowsPackagedPayloadValidationError") {
            assert.strictEqual(missingFailure.reason, "resource-monitor-missing");
          }

          const missingMarker = yield* makeSlimWindowsFixture({ omitSlimWslMarker: true });
          const markerFailure = yield* validateWindowsPackagedPayload({
            stageDistDir: missingMarker.stageDistDir,
            appExecutableName: missingMarker.appExecutableName,
            targetArch: "x64",
            expectWslRuntime: false,
            linuxServerBackend: false,
          }).pipe(Effect.flip);
          assert.strictEqual(markerFailure._tag, "WindowsPackagedPayloadValidationError");
          if (markerFailure._tag === "WindowsPackagedPayloadValidationError") {
            assert.strictEqual(markerFailure.reason, "sidecar-invalid");
          }

          const unlisted = yield* makeSlimWindowsFixture({
            unlistedPackage: "@cursor/sdk-win32-x64",
          });
          const licenseFailure = yield* validateWindowsPackagedPayload({
            stageDistDir: unlisted.stageDistDir,
            appExecutableName: unlisted.appExecutableName,
            targetArch: "x64",
            expectWslRuntime: false,
            linuxServerBackend: false,
          }).pipe(Effect.flip);
          assert.strictEqual(licenseFailure._tag, "WindowsPackagedPayloadValidationError");
          if (licenseFailure._tag === "WindowsPackagedPayloadValidationError") {
            assert.strictEqual(licenseFailure.reason, "license-notices-missing");
            assert.deepStrictEqual(licenseFailure.missingFiles, ["@cursor/sdk-win32-x64@1.0.0"]);
          }
        }),
      ).pipe(Effect.provide(linuxHostLayer)),
  );
});

it.layer(NodeServices.layer)("build-desktop-artifact (Scient packaging)", (it) => {
  it("resolves the dedicated nightly updater channel from nightly versions", () => {
    assert.equal(resolveDesktopUpdateChannel("0.0.17-nightly.20260413.42"), "nightly");
    assert.equal(resolveDesktopUpdateChannel("0.0.17"), "latest");
  });

  it.effect("keeps every standalone server entry at its original path on Windows", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const source = path.join(root, "dist");
        const stage = path.join(root, "stage");
        yield* fs.makeDirectory(source);
        const entries = [
          "bin.mjs",
          "server.mjs",
          "claude-history-worker.mjs",
          "analytics-worker.mjs",
          "overleaf-packaging-probe.mjs",
          "pdf-validation-worker.mjs",
          "pdf.worker.mjs",
          "service-launcher.mjs",
          "sign-in-codes-worker.mjs",
          "speech-packaging-probe.mjs",
          "tool-discovery-worker.mjs",
        ];
        yield* fs.writeFileString(path.join(source, "shared.mjs"), "export const value = 42;");
        for (const name of entries) {
          yield* fs.writeFileString(
            path.join(source, name),
            'export { value } from "./shared.mjs";',
          );
        }
        yield* stageWindowsServerDist(source, stage, path.join(root, "server.asar"));
        for (const name of entries) {
          assert.isTrue(yield* fs.exists(path.join(stage, name)), name);
        }
      }),
    ).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })))),
  );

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

  it.effect("allows macOS to suggest verification codes in embedded browser fields", () =>
    Effect.gen(function* () {
      const config = yield* createBuildConfig(
        "mac",
        "dmg",
        "0.0.33",
        false,
        false,
        undefined,
        undefined,
      );
      assert.nestedPropertyVal(
        config,
        "mac.extendInfo.NSAutoFillRequiresTextContentTypeForOneTimeCodeOnMac",
        false,
      );
    }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })))),
  );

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
        enableGlobalVirtualStore: false,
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
        enableGlobalVirtualStore: false,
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
          // The server sidecar must also unpack a native binary. A bridge alone cannot satisfy that check.
          const native = path.join(source, "node_modules", "native");
          yield* fs.makeDirectory(native, { recursive: true });
          yield* fs.writeFileString(path.join(native, "addon.node"), "MZ native-binary");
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

  it.effect(
    "enforces the core budget including large web assets after validating component inventories",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const fixture = yield* makeWindowsPayloadFixture({ copyUnpackedNatives: true });
          // Fifteen core files plus 75 reach T3's new 90-file limit. Components have a separate allowance of 35.
          for (let index = 0; index < 75; index += 1) {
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
          assert.equal(valid.fileCount, 125);
          yield* fs.writeFileString(path.join(fixture.packagedAppDir, "spill.txt"), "core");
          const error = yield* validateWindowsPackagedPayload(options).pipe(Effect.flip);
          assert.instanceOf(error, WindowsPackagedPayloadValidationError);
          assert.equal(error.reason, "file-limit-exceeded");
          assert.equal(error.fileCount, 126);
          assert.equal(error.fileLimit, 125);
          assert.include(error.message, "core=91");
        }),
      ).pipe(Effect.provideService(HostProcess.Platform, "linux")),
  );

  it.effect("rejects a WSL runtime package that the license list omits", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeWindowsPayloadFixture({
          copyUnpackedNatives: true,
          wslRuntime: "valid",
          unlistedPackage: "node-pty",
        });
        const error = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
          expectWslRuntime: true,
        }).pipe(Effect.flip);
        assert.instanceOf(error, WindowsPackagedPayloadValidationError);
        assert.equal(error.reason, "license-notices-missing");
        assert.deepStrictEqual(error.missingFiles, ["node-pty"]);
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
});
