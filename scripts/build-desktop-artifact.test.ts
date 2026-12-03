// SCIENT-FORK:START
import { BRAND_ASSET_PATHS } from "./lib/brand-assets.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START
import {
  resolveDesktopBuildIconAssets,
  resolveDesktopWebAssetBrand,
} from "./build-desktop-artifact.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START
import {
  createStagePatchedDependencies,
  resolveFffNativeDependencies,
  resolveClerkPasskeyNativeArtifacts,
  InvalidMockUpdateServerPortError,
  resolveDesktopRuntimeDependencies,
  resolveResourceMonitorRustTargets,
  resourceMonitorExecutableName,
  resolveGitHubPublishConfig,
  resolveMockUpdateServerPort,
  resolveMockUpdateServerUrl,
  stageResourceMonitor,
  stageLinuxCaptureHelper,
} from "./build-desktop-artifact.ts";
// SCIENT-FORK:END
// @effect-diagnostics nodeBuiltinImport:off - Tests use Node's glob matcher to verify electron-builder exclusions.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { listPackage, uncache } from "@electron/asar";
import { createPackageWithOptions, extractFile } from "@electron/asar";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { windowsSystemTar } from "./lib/windows-tar.ts";

import {
  buildDesktopBundles,
  copyDesktopBuildArtifacts,
  DesktopBuildManifestRestoreError,
  BundleNotSelfContainedError,
  BuildCommandFailedError,
  buildWslRuntimeArchiveArgs,
  parseWslRuntimeArchiveMembers,
  readWorkspaceConfig,
  createBuildConfig,
  createStageWorkspaceConfig,
  DESKTOP_EXTRA_RESOURCES,
  LINUX_CAPTURE_EXTRA_RESOURCES,
  LINUX_FILE_EXCLUSIONS,
  LINUX_BROWSER_SECRET_EXTRA_RESOURCES,
  MAC_FILE_EXCLUSIONS,
  DesktopBuildPackageVersionMismatchError,
  DESKTOP_ELECTRON_LANGUAGES,
  DESKTOP_FILE_EXCLUSIONS,
  InvalidMacPasskeyRpDomainError,
  InvalidMacPasskeyPublishableKeyError,
  InvalidDesktopBuildVersionError,
  UnsupportedDesktopBuildArchitectureError,
  MacPasskeySigningConfigurationResolutionError,
  MissingMacPasskeyProvisioningProfileError,
  packWindowsServerAsar,
  validatePackagedComputeBridges,
  validatePackagedDesktopRuntimeResources,
  preflightWindowsDesktopBuild,
  renderMacPasskeyEntitlements,
  resolveMacFileExclusions,
  resolveMacWebAuthnEntitlements,
  resolveMacPasskeySigningConfiguration,
  resolveServerRuntimeDependencies,
  resolveMergedStageDependencies,
  resolveBuildOptions,
  resolveDesktopProductName,
  resolveDesktopUpdateChannel,
  stageWslRuntimeArchive,
  bundlesWslRuntime,
  STAGE_INSTALL_ARGS,
  validateDesktopBuildPackageVersions,
  ancestorNodeModulesPaths,
  copyDirectoryPreservingSymlinks,
  LinuxBrowserSecretHostError,
  LinuxPackagedAppMissingError,
  MacPackagedAppMissingError,
  stageBrowserSecret,
  validateLinuxPackagedPayload,
  validateMacPackagedPayload,
  validateWindowsPackagedPayload,
  verifyPackagedBundleIsSelfContained,
  WindowsPrimaryNativeProbeError,
  WindowsDesktopBuildPrerequisitesMissingError,
  WindowsPackagedPayloadValidationError,
  WINDOWS_EXTRA_RESOURCE_FILE_EXCLUSIONS,
  WINDOWS_CONVERSATION_ASSOCIATION_INCLUDE,
  renderWindowsConversationAssociationInclude,
  WINDOWS_NATIVE_ASAR_UNPACK_GLOB,
  COMPUTE_BRIDGE_ASAR_UNPACK_DIR,
  stageCursorSdkPlatformPackages,
  stageAndPackWindowsServerAsar,
  CursorSdkPlatformPackagesMissingError,
  WINDOWS_PACKAGED_PAYLOAD_FILE_LIMIT,
  WINDOWS_SERVER_ASAR_IGNORE_GLOBS,
  WINDOWS_SERVER_ASAR_RESOURCE,
  WINDOWS_SERVER_EXTRA_RESOURCES,
  WINDOWS_SERVER_RESOURCE_SOURCE_DIR,
  WINDOWS_NATIVE_RESOURCE_FILES,
  stageWindowsNativeResources,
  WSL_RUNTIME_ARCHIVE_EXTRA_RESOURCE,
  WSL_RUNTIME_ARCHIVE_HASH_EXTRA_RESOURCE,
  WSL_RUNTIME_ARCHIVE_HASH_NAME,
  WSL_RUNTIME_ARCHIVE_NAME,
  WSL_RUNTIME_EXTRA_RESOURCES,
  wslRuntimeArchiveTarTarget,
  LinuxDesktopBuildPrerequisitesMissingError,
  MacDesktopBuildPrerequisitesMissingError,
  preflightLinuxDesktopBuild,
  preflightMacDesktopBuild,
  resolvePackageManagerUserAgent,
} from "./build-desktop-artifact.ts";
import {
  windowsCursorFiles,
  windowsNativeIgnoreGlobs,
  windowsTranscribeFiles,
} from "./lib/windows-payload.ts";
import {
  ReleasePackageManifestError,
  releasePackageFiles,
} from "./update-release-package-versions.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";

const encodeModuleUrl = Schema.encodeEffect(Schema.fromJsonString(Schema.String));
const decodePackageVersion = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ version: Schema.String })),
);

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
it.layer(NodeServices.layer)("build-desktop-artifact", (it) => {
  it.effect("rejects overlapping builds from another process until restoration finishes", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-concurrent-build-" });
      yield* fs.writeFileString(
        path.join(root, "package.json"),
        '{ "scripts": { "build:desktop": "node build.cjs" } }',
      );
      const original = '{ "version": "0.0.42", "private": true }\n';
      for (const relativePath of releasePackageFiles) {
        const filePath = path.join(root, relativePath);
        yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
        yield* fs.writeFileString(filePath, original);
      }
      yield* fs.writeFileString(
        path.join(root, "build.cjs"),
        `require("node:fs").writeFileSync("version.txt", require("./apps/server/package.json").version);`,
      );
      const restoring = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      const contenderPath = path.join(root, "contender.mjs");
      yield* fs.writeFileString(
        contenderPath,
        `import * as Effect from ${yield* encodeModuleUrl(import.meta.resolve("effect/Effect"))};
           import * as NodeServices from ${yield* encodeModuleUrl(import.meta.resolve("@effect/platform-node/NodeServices"))};
           import { buildDesktopBundles } from ${yield* encodeModuleUrl(import.meta.resolve("./build-desktop-artifact.ts"))};
           const result = await Effect.runPromise(buildDesktopBundles(process.argv[2], "0.0.44", false).pipe(
             Effect.as("success"), Effect.catch(error => Effect.succeed(error._tag)),
             Effect.scoped, Effect.provide(NodeServices.layer)));
           process.stdout.write(result);`,
      );
      const first = yield* Effect.forkChild(
        Effect.exit(buildDesktopBundles(root, "0.0.43", false)).pipe(
          Effect.provideService(FileSystem.FileSystem, {
            ...fs,
            writeFileString: (filePath, contents, options) =>
              filePath === path.join(root, releasePackageFiles[0]) && contents === original
                ? Deferred.succeed(restoring, undefined).pipe(
                    Effect.andThen(Deferred.await(resume)),
                    Effect.andThen(fs.writeFileString(filePath, contents, options)),
                  )
                : fs.writeFileString(filePath, contents, options),
          }),
        ),
      );
      yield* Deferred.await(restoring);
      yield* Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const child = yield* spawner.spawn(
          ChildProcess.make(process.execPath, [contenderPath, root]),
        );
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [
            child.stdout.pipe(Stream.decodeText, Stream.mkString),
            child.stderr.pipe(Stream.decodeText, Stream.mkString),
            child.exitCode,
          ],
          { concurrency: "unbounded" },
        );
        assert.equal(Number(exitCode), 0, stderr);
        assert.equal(stdout, "DesktopBuildAlreadyRunningError");
      }).pipe(Effect.ensuring(Deferred.succeed(resume, undefined)));
      const firstExit = yield* Fiber.join(first);
      assert.isTrue(Exit.isSuccess(firstExit));
      assert.equal(yield* fs.readFileString(path.join(root, "version.txt")), "0.0.43");
      for (const relativePath of releasePackageFiles) {
        assert.equal(yield* fs.readFileString(path.join(root, relativePath)), original);
      }
      yield* buildDesktopBundles(root, "0.0.44", false);
      assert.equal(yield* fs.readFileString(path.join(root, "version.txt")), "0.0.44");
      for (const relativePath of releasePackageFiles) {
        assert.equal(yield* fs.readFileString(path.join(root, relativePath)), original);
      }
    }),
  );

  it.effect("restores manifests and releases the checkout lock after interruption", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-interrupted-build-" });
      const original = '{ "version": "0.0.42", "private": true }\n';
      for (const relativePath of releasePackageFiles) {
        const filePath = path.join(root, relativePath);
        yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
        yield* fs.writeFileString(filePath, original);
      }
      const started = yield* Deferred.make<void>();
      const childStopped = yield* Deferred.make<{ lockExists: boolean; version: string }>();
      const build = yield* Effect.forkChild(
        buildDesktopBundles(root, "0.0.43", false).pipe(
          Effect.provideService(
            ChildProcessSpawner.ChildProcessSpawner,
            ChildProcessSpawner.make(() =>
              Effect.acquireRelease(
                Effect.succeed({ ...mockProcess(0), exitCode: Effect.never }).pipe(
                  Effect.tap(() => Deferred.succeed(started, undefined)),
                ),
                () =>
                  Effect.gen(function* () {
                    const lockExists = yield* fs.exists(path.join(root, ".desktop-build.lock"));
                    const manifest = yield* decodePackageVersion(
                      yield* fs.readFileString(path.join(root, releasePackageFiles[0])),
                    );
                    yield* Deferred.succeed(childStopped, {
                      lockExists,
                      version: manifest.version,
                    });
                  }).pipe(Effect.orDie),
              ),
            ),
          ),
          Effect.scoped,
        ),
      );
      yield* Deferred.await(started);
      const aligned = yield* decodePackageVersion(
        yield* fs.readFileString(path.join(root, releasePackageFiles[0])),
      );
      assert.equal(aligned.version, "0.0.43");
      yield* Fiber.interrupt(build);
      assert.deepEqual(yield* Deferred.await(childStopped), {
        lockExists: true,
        version: "0.0.43",
      });
      assert.isFalse(yield* fs.exists(path.join(root, ".desktop-build.lock")));
      for (const relativePath of releasePackageFiles) {
        assert.equal(yield* fs.readFileString(path.join(root, relativePath)), original);
      }
      yield* buildDesktopBundles(root, "0.0.44", false).pipe(
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make(() => Effect.succeed(mockProcess(0))),
        ),
      );
      assert.isFalse(yield* fs.exists(path.join(root, ".desktop-build.lock")));
    }),
  );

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

  it.effect("reports a restore failure while still restoring the remaining manifests", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-manifest-restore-failure-" });
      yield* fs.writeFileString(
        path.join(root, "package.json"),
        `{
          "name": "restore-fixture", "scripts": { "build:desktop": "node build.cjs" }
        }`,
      );
      yield* fs.writeFileString(path.join(root, "build.cjs"), "process.exit(0);");
      const original = '{ "version": "0.0.42" }\n';
      for (const relativePath of releasePackageFiles) {
        const filePath = path.join(root, relativePath);
        yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
        yield* fs.writeFileString(filePath, original);
      }
      const failedPath = path.join(root, releasePackageFiles[0]);
      const writeFailure = PlatformError.systemError({
        _tag: "PermissionDenied",
        module: "FileSystem",
        method: "writeFileString",
        pathOrDescriptor: failedPath,
      });
      const failure = yield* Effect.flip(buildDesktopBundles(root, "0.0.43", false)).pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          writeFileString: (filePath, contents, options) =>
            filePath === failedPath && contents === original
              ? Effect.fail(writeFailure)
              : fs.writeFileString(filePath, contents, options),
        }),
      );
      assert.instanceOf(failure, DesktopBuildManifestRestoreError);
      assert.notEqual(yield* fs.readFileString(failedPath), original);
      for (const relativePath of releasePackageFiles.slice(1)) {
        assert.equal(yield* fs.readFileString(path.join(root, relativePath)), original);
      }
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

  it("uses the stable Scient product name for every release build", () => {
    assert.equal(resolveDesktopProductName("0.0.17"), "Scient");
    assert.equal(resolveDesktopProductName("0.0.17-nightly.20260413.42"), "Scient");
  });

  // SCIENT-FORK:START

  // regression: 409ff90a14 Nightly release channel (#2012)
  it("switches desktop packaging icons to the nightly artwork for nightly versions", () => {
    assert.deepStrictEqual(resolveDesktopBuildIconAssets("0.0.17"), {
      macIconPng: BRAND_ASSET_PATHS.productionMacIconPng,
      linuxIconPng: BRAND_ASSET_PATHS.productionLinuxIconPng,
      windowsIconIco: BRAND_ASSET_PATHS.productionWindowsIconIco,
    });

    assert.deepStrictEqual(resolveDesktopBuildIconAssets("0.0.17-nightly.20260413.42"), {
      macIconPng: BRAND_ASSET_PATHS.nightlyMacIconPng,
      linuxIconPng: BRAND_ASSET_PATHS.nightlyLinuxIconPng,
      windowsIconIco: BRAND_ASSET_PATHS.nightlyWindowsIconIco,
    });
  });
  // SCIENT-FORK:END

  // SCIENT-FORK:START
  // regression: 20117b09c1 fix(release): use Bash for version alignment on all platforms (#44)
  it("switches the bundled splash and favicon branding for nightly versions", () => {
    assert.equal(resolveDesktopWebAssetBrand("0.0.17"), "production");
    assert.equal(resolveDesktopWebAssetBrand("0.0.17-nightly.20260413.42"), "nightly");
  });
  // SCIENT-FORK:END

  it.effect("accepts matching stable and nightly package versions", () =>
    Effect.gen(function* () {
      for (const version of ["0.6.0", "0.6.1-nightly.20260810.42"]) {
        yield* validateDesktopBuildPackageVersions({
          buildVersion: version,
          serverVersion: version,
          desktopVersion: version,
        });
      }
    }),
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

  it("installs optional native dependencies for the target desktop architecture", () => {
    // SCIENT-FORK: the stage starts from the workspace lockfile.
    assert.deepStrictEqual(STAGE_INSTALL_ARGS, ["install", "--prod", "--no-frozen-lockfile"]);
    assert.deepStrictEqual(createStageWorkspaceConfig({ platform: "mac", arch: "x64" }), {
      supportedArchitectures: {
        os: ["darwin"],
        cpu: ["x64"],
      },
      packageExtensions: stagePackageExtensions,
    });
    assert.deepStrictEqual(createStageWorkspaceConfig({ platform: "linux", arch: "x64" }), {
      supportedArchitectures: {
        os: ["linux"],
        cpu: ["x64"],
        libc: ["glibc"],
      },
      packageExtensions: stagePackageExtensions,
    });
    // SCIENT-FORK: the seeded stage lockfile is checked against the workspace's release age, so
    // the workspace's reviewed exclusions travel with it.
    assert.deepStrictEqual(
      createStageWorkspaceConfig({
        platform: "linux",
        arch: "x64",
        minimumReleaseAgeExclude: ["alchemy@2.0.0-beta.85"],
      }).minimumReleaseAgeExclude,
      ["alchemy@2.0.0-beta.85"],
    );
    // The Windows app stage only serves the desktop main process; the server
    // sidecar stage is the one that needs Linux natives (below).
    assert.deepStrictEqual(createStageWorkspaceConfig({ platform: "win", arch: "x64" }), {
      supportedArchitectures: {
        os: ["win32"],
        cpu: ["x64"],
      },
      packageExtensions: stagePackageExtensions,
    });
    // The server sidecar stage bundles the same-architecture WSL (Linux,
    // glibc) backend, so its install must fetch Linux native optional deps
    // (e.g. ffi-rs) too — and must be hoisted so the tree survives asar
    // packing and runtime extraction without symlinks.
    assert.deepStrictEqual(
      createStageWorkspaceConfig({ platform: "win", arch: "x64", linuxServerBackend: true }),
      {
        supportedArchitectures: {
          os: ["win32", "linux"],
          cpu: ["x64"],
          libc: ["glibc"],
        },
        nodeLinker: "hoisted",
        packageExtensions: stagePackageExtensions,
      },
    );
    assert.deepStrictEqual(
      createStageWorkspaceConfig({ platform: "win", arch: "arm64", linuxServerBackend: true }),
      {
        supportedArchitectures: {
          os: ["win32", "linux"],
          cpu: ["arm64"],
          libc: ["glibc"],
        },
        nodeLinker: "hoisted",
        packageExtensions: stagePackageExtensions,
      },
    );
    assert.deepStrictEqual(createStageWorkspaceConfig({ platform: "mac", arch: "universal" }), {
      supportedArchitectures: {
        os: ["darwin"],
        cpu: ["arm64", "x64"],
      },
      packageExtensions: stagePackageExtensions,
    });
  });
  it.effect("unpacks web fonts and device models for macOS differential updates", () =>
    Effect.gen(function* () {
      for (const [platform, target] of [
        ["mac", "zip"],
        ["linux", "AppImage"],
        ["win", "nsis"],
      ] as const) {
        const config = yield* createBuildConfig(
          platform,
          target,
          "1.2.3",
          false,
          false,
          undefined,
          undefined,
        );
        const unpacked = (file: string) =>
          (config.asarUnpack as string[]).some((glob) => NodePath.matchesGlob(file, glob));
        for (const ext of ["otf", "ttf", "woff", "woff2", "glb"]) {
          assert.equal(
            unpacked(`apps/server/dist/client/assets/example.${ext}`),
            platform === "mac",
          );
        }
        assert.isFalse(unpacked("apps/server/dist/client/assets/parser.wasm"));
        assert.isFalse(unpacked("apps/server/dist/client/assets/main.js"));
        assert.isFalse(unpacked("node_modules/example/font.ttf"));
      }
    }),
  );

  it.effect("names the Electron window class in the Linux desktop entry", () =>
    Effect.gen(function* () {
      const linux = yield* createBuildConfig(
        "linux",
        "AppImage",
        "0.0.33",
        false,
        false,
        undefined,
        undefined,
      );

      // SCIENT-FORK: Electron's WM_CLASS follows setDesktopName("scient.desktop").
      assert.nestedPropertyVal(linux, "linux.desktop.entry.StartupWMClass", "scient");
    }),
  );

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

  it.effect("declares Calendar and Apple Events access for hosted commands in macOS builds", () =>
    Effect.gen(function* () {
      for (const version of ["0.1.0", "0.1.1-nightly.20261019.1"]) {
        for (const signed of [false, true]) {
          const config = yield* createBuildConfig(
            "mac",
            "dmg",
            version,
            signed,
            false,
            undefined,
            undefined,
          );
          const mac = config.mac as { extendInfo: Record<string, unknown> };
          for (const key of [
            "NSCalendarsUsageDescription",
            "NSCalendarsFullAccessUsageDescription",
            "NSCalendarsWriteOnlyAccessUsageDescription",
            "NSAppleEventsUsageDescription",
          ]) {
            assert.isString(mac.extendInfo[key], `${version}, signed=${signed}: ${key}`);
            assert.isNotEmpty(mac.extendInfo[key]);
          }
        }
      }
    }),
  );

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

  it("limits Electron locales and excludes separately packaged resources", () => {
    assert.deepStrictEqual(DESKTOP_ELECTRON_LANGUAGES, ["en-US"]);
    for (const resource of [
      ...WSL_RUNTIME_EXTRA_RESOURCES,
      ...LINUX_BROWSER_SECRET_EXTRA_RESOURCES,
    ]) {
      assert.include(
        DESKTOP_FILE_EXCLUSIONS,
        `!${resource.from}`,
        `${resource.from} ships via extraResources and must be excluded from app.asar`,
      );
    }

    assert.deepStrictEqual(DESKTOP_FILE_EXCLUSIONS, [
      "!apps/desktop/resources/file-exchange",
      "!apps/desktop/resources/file-exchange/**/*",
      "!apps/desktop/prod-resources/file-exchange",
      "!apps/desktop/prod-resources/file-exchange/**/*",
      "!**/node_modules/@cursor/sdk-*/**/*",
      "!apps/desktop/prod-resources/cursor-sdk",
      "!apps/desktop/prod-resources/cursor-sdk/**/*",
      "!apps/server/dist/file-exchange",
      "!apps/server/dist/file-exchange/**/*",
      "!apps/desktop/prod-resources/resource-monitor",
      "!apps/desktop/prod-resources/resource-monitor/**/*",
      "!apps/desktop/prod-resources/synctex-runtime",
      "!apps/desktop/prod-resources/synctex-runtime/**/*",
      "!**/node_modules/@anthropic-ai/claude-agent-sdk-*/**/*",
      "!**/*.map",
      "!**/*.d.cts",
      "!apps/desktop/resources/browser-secret",
      "!apps/desktop/resources/browser-secret/**/*",
      "!apps/desktop/prod-resources/browser-secret",
      "!apps/desktop/prod-resources/browser-secret/**/*",
      "!apps/desktop/prod-resources/apple-speech",
      "!apps/desktop/prod-resources/apple-speech/**/*",
      "!apps/desktop/prod-resources/windows-server",
      "!apps/desktop/prod-resources/windows-server/**/*",
      "!apps/desktop/prod-resources/wsl-runtime.tar.gz",
      "!apps/desktop/prod-resources/wsl-runtime.tar.gz.sha256",
      "!apps/desktop/gnome-extension",
      "!apps/desktop/gnome-extension/**/*",
      "!patches",
      "!patches/**/*",
    ]);
    assert.equal(WINDOWS_SERVER_RESOURCE_SOURCE_DIR, "apps/desktop/prod-resources/windows-server");
    assert.deepStrictEqual(WINDOWS_SERVER_EXTRA_RESOURCES, [
      {
        from: "apps/desktop/prod-resources/windows-server",
        to: ".",
        filter: ["server.asar", "server.asar.unpacked/**/*"],
      },
    ]);
  });

  it.effect("applies platform-specific packaging to the build config", () =>
    Effect.gen(function* () {
      const mac = yield* createBuildConfig(
        "mac",
        "dmg",
        "1.2.3",
        false,
        false,
        undefined,
        undefined,
      );
      const linux = yield* createBuildConfig(
        "linux",
        "AppImage",
        "1.2.3",
        false,
        false,
        undefined,
        undefined,
      );
      const win = yield* createBuildConfig(
        "win",
        "nsis",
        "1.2.3",
        false,
        false,
        undefined,
        undefined,
        true,
      );
      const winWithoutWslPrebuild = yield* createBuildConfig(
        "win",
        "nsis",
        "1.2.3",
        false,
        false,
        undefined,
        undefined,
        false,
      );

      assert.notProperty(mac, "asar");
      assert.notProperty(linux, "asar");
      assert.deepStrictEqual(mac.asarUnpack, [
        `${COMPUTE_BRIDGE_ASAR_UNPACK_DIR}/**/*`,
        "**/node_modules/@transcribe-cpp/**/*.{dylib,so,so.*}",
        "apps/server/dist/client/assets/*.{otf,ttf,woff,woff2,glb}",
      ]);
      assert.deepStrictEqual(linux.asarUnpack, [
        `${COMPUTE_BRIDGE_ASAR_UNPACK_DIR}/**/*`,
        "**/node_modules/@transcribe-cpp/**/*.{dylib,so,so.*}",
      ]);
      assert.deepStrictEqual(win.asar, { smartUnpack: false });
      assert.deepStrictEqual(win.asarUnpack, [
        WINDOWS_NATIVE_ASAR_UNPACK_GLOB,
        `${COMPUTE_BRIDGE_ASAR_UNPACK_DIR}/**/*`,
      ]);
      assert.deepStrictEqual(winWithoutWslPrebuild.asar, win.asar);
      assert.deepStrictEqual(winWithoutWslPrebuild.asarUnpack, win.asarUnpack);
      assert.deepStrictEqual(mac.extraResources, [
        ...DESKTOP_EXTRA_RESOURCES,
        { from: "apps/desktop/prod-resources/apple-speech", to: "apple-speech" },
      ]);
      assert.deepStrictEqual(linux.extraResources, [
        ...DESKTOP_EXTRA_RESOURCES,
        ...LINUX_CAPTURE_EXTRA_RESOURCES,
        { from: "apps/desktop/prod-resources/browser-secret", to: "browser-secret" },
      ]);
      assert.deepStrictEqual(win.extraResources, [
        ...DESKTOP_EXTRA_RESOURCES,
        ...WINDOWS_SERVER_EXTRA_RESOURCES,
        ...WSL_RUNTIME_EXTRA_RESOURCES,
      ]);
      // No Linux prebuild means the sidecar staging never writes the archive,
      // so listing it here would fail the build on a missing source file.
      assert.deepStrictEqual(winWithoutWslPrebuild.extraResources, [
        ...DESKTOP_EXTRA_RESOURCES,
        ...WINDOWS_SERVER_EXTRA_RESOURCES,
      ]);
      assert.deepStrictEqual(win.nsis, {
        differentialPackage: true,
        include: WINDOWS_CONVERSATION_ASSOCIATION_INCLUDE,
      });
      assert.deepStrictEqual(WINDOWS_SERVER_ASAR_IGNORE_GLOBS, [
        "**/node_modules/@cursor/sdk-*",
        "**/node_modules/@cursor/sdk-*/**",
        "**/node_modules/@anthropic-ai/claude-agent-sdk-*",
        "**/node_modules/@anthropic-ai/claude-agent-sdk-*/**",
        "**/node_modules/.bin",
        "**/node_modules/.bin/**",
        "**/*.map",
        "patches",
        "patches/**",
      ]);
      assert.deepStrictEqual(mac.dmg, {
        title: "Scient 1.2.3 Installer",
        background: "dmg/dmg-background-latest.png",
        window: { width: 640, height: 432 },
        contents: [
          { x: 166, y: 214, type: "file" },
          { x: 474, y: 214, type: "link", path: "/Applications" },
        ],
        iconSize: 120,
        iconTextSize: 12,
      });
      // Linux ships an AppImage only. A second target here would add its payload
      // to `latest-linux.yml`, which the release attestation requires to exist
      // in the published asset set.
      assert.deepStrictEqual((linux.linux as Record<string, unknown>).target, ["AppImage"]);
      // Linux must register the production renderer scheme so the generated
      // .desktop entry advertises the canonical Scient OAuth deep-link handler.
      assert.deepStrictEqual((linux.linux as Record<string, unknown>).protocols, [
        { name: "Scient", schemes: ["scient"] },
      ]);
      assert.deepStrictEqual(linux.fileAssociations, [
        {
          ext: "scic",
          name: "Scient Conversation",
          description: "Scient conversation",
          mimeType: "application/vnd.scient.conversation+zip",
          role: "Viewer",
          icon: "icon.icns",
        },
      ]);
      // macOS declares its own UTI and references it in the document type.
      assert.deepStrictEqual(mac.fileAssociations, []);
      // Windows uses a custom OpenWith ProgID to preserve the user's default.
      assert.deepStrictEqual(win.fileAssociations, []);

      const macInfo = (mac.mac as { extendInfo: Record<string, unknown> }).extendInfo;
      assert.strictEqual(macInfo.NSAutoFillRequiresTextContentTypeForOneTimeCodeOnMac, true);
      // Scient has not activated default-browser OS registration.
      assert.deepStrictEqual((mac.mac as Record<string, unknown>).protocols, [
        { name: "Scient", schemes: ["scient"] },
      ]);
      assert.deepStrictEqual(linux.toolsets, { appimage: "1.0.3" });
      assert.notProperty(mac, "toolsets");
      assert.notProperty(win, "toolsets");
      assert.deepStrictEqual(mac.files, [...DESKTOP_FILE_EXCLUSIONS, ...MAC_FILE_EXCLUSIONS]);
      assert.deepStrictEqual(linux.files, [...DESKTOP_FILE_EXCLUSIONS, ...LINUX_FILE_EXCLUSIONS]);
      assert.deepStrictEqual(win.files, [
        ...DESKTOP_FILE_EXCLUSIONS,
        ...WINDOWS_EXTRA_RESOURCE_FILE_EXCLUSIONS,
        ...windowsNativeIgnoreGlobs("x64", false).map((glob) => `!${glob}`),
      ]);
      assert.deepStrictEqual(winWithoutWslPrebuild.files, win.files);
      assert.notProperty(mac.mac as Record<string, unknown>, "sign");
      for (const config of [linux, win]) {
        assert.deepStrictEqual(config.electronLanguages, DESKTOP_ELECTRON_LANGUAGES);
      }
      assert.deepStrictEqual(mac.electronLanguages, DESKTOP_ELECTRON_LANGUAGES);
    }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })))),
  );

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

  it.effect("copies qualified native adapters into platform bundle locations", () =>
    Effect.gen(function* () {
      const mac = yield* createBuildConfig(
        "mac",
        "dmg",
        "1.2.3",
        false,
        false,
        undefined,
        undefined,
        false,
        "arm64",
        "/tmp/ScientConversationQuickLook.appex",
      );
      assert.deepStrictEqual(mac.extraFiles, [
        {
          from: "/tmp/ScientConversationQuickLook.appex",
          to: "PlugIns/ScientConversationQuickLook.appex",
        },
      ]);
      const win = yield* createBuildConfig(
        "win",
        "nsis",
        "1.2.3",
        false,
        false,
        undefined,
        undefined,
        false,
        "x64",
        "C:/temp/ScientConversationPreview.dll",
      );
      assert.includeDeepMembers(win.extraResources as unknown[], [
        {
          from: "C:/temp/ScientConversationPreview.dll",
          to: "conversation-preview/ScientConversationPreview.dll",
        },
        {
          from: "C:/temp/ScientConversationPreview.dll.licenses",
          to: "conversation-preview/licenses",
        },
      ]);
    }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })))),
  );

  it("excludes foreign node-pty prebuilds from macOS and Linux packages", () => {
    assert.deepStrictEqual(MAC_FILE_EXCLUSIONS, [
      "!**/node_modules/node-pty/prebuilds/win32-*/**/*",
      "!**/node_modules/node-pty/third_party/conpty/**/*",
    ]);
    assert.deepStrictEqual(LINUX_FILE_EXCLUSIONS, [
      ...MAC_FILE_EXCLUSIONS,
      "!**/node_modules/node-pty/prebuilds/darwin-*/**/*",
      "!apps/desktop/prod-resources/kde-capture",
      "!apps/desktop/prod-resources/kde-capture/**/*",
      "!apps/desktop/prod-resources/hyprland-capture",
      "!apps/desktop/prod-resources/hyprland-capture/**/*",
    ]);
  });

  it("excludes separately emitted Scient runtimes from every app asar", () => {
    for (const resource of DESKTOP_EXTRA_RESOURCES) {
      const sourceTreeResource = resource.from.replace(
        "apps/desktop/prod-resources/",
        "apps/desktop/resources/",
      );
      for (const stagingPath of [sourceTreeResource, resource.from]) {
        assert.include(WINDOWS_EXTRA_RESOURCE_FILE_EXCLUSIONS, `!${stagingPath}`);
        assert.include(WINDOWS_EXTRA_RESOURCE_FILE_EXCLUSIONS, `!${stagingPath}/**/*`);
      }
      assert.include(DESKTOP_FILE_EXCLUSIONS, `!${resource.from}`);
      assert.include(DESKTOP_FILE_EXCLUSIONS, `!${resource.from}/**/*`);
    }

    assert.deepStrictEqual(WINDOWS_EXTRA_RESOURCE_FILE_EXCLUSIONS, [
      "!apps/desktop/resources/file-exchange",
      "!apps/desktop/resources/file-exchange/**/*",
      "!apps/desktop/prod-resources/file-exchange",
      "!apps/desktop/prod-resources/file-exchange/**/*",
      "!apps/desktop/resources/resource-monitor",
      "!apps/desktop/resources/resource-monitor/**/*",
      "!apps/desktop/resources/synctex-runtime",
      "!apps/desktop/resources/synctex-runtime/**/*",
      "!apps/desktop/prod-resources/resource-monitor",
      "!apps/desktop/prod-resources/resource-monitor/**/*",
      "!apps/desktop/prod-resources/synctex-runtime",
      "!apps/desktop/prod-resources/synctex-runtime/**/*",
      "!apps/desktop/resources/cursor-sdk",
      "!apps/desktop/resources/cursor-sdk/**/*",
      "!apps/desktop/prod-resources/cursor-sdk",
      "!apps/desktop/prod-resources/cursor-sdk/**/*",
    ]);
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
        "@ff-labs/fff-bin-linux-x64-musl": "0.9.4",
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

  // regression: 082358f9ef fix(desktop): check artifact build prerequisites (#8975)
  it.effect("reports every missing Linux desktop build prerequisite with an install command", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const commands: Array<{ readonly command: string; readonly args: ReadonlyArray<string> }> =
          [];
        const spawner = Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make((command) => {
            const childProcess = command as unknown as {
              readonly command: string;
              readonly args: ReadonlyArray<string>;
            };
            commands.push(childProcess);
            const fails =
              childProcess.command === "cargo" ||
              childProcess.command === "rustc" ||
              childProcess.command === "pkg-config";
            return Effect.succeed(mockProcess(fails ? 1 : 0));
          }),
        );

        const error = yield* preflightLinuxDesktopBuild("arm64").pipe(
          Effect.provide(spawner),
          Effect.flip,
        );

        assert.instanceOf(error, LinuxDesktopBuildPrerequisitesMissingError);
        assert.deepStrictEqual(error.missing, ["cargo", "rust-target", "libsecret"]);
        assert.include(error.message, "Rust compiler and Cargo (cargo, rustc)");
        assert.include(error.message, "Requested Rust standard library");
        assert.include(
          error.message,
          "sudo apt-get install cargo rustc libsecret-1-dev pkg-config",
        );
        assert.include(error.message, "rustup target add aarch64-unknown-linux-gnu");
        assert.isTrue(
          commands.some(
            (command) =>
              command.command === "rustc" && command.args.includes("aarch64-unknown-linux-gnu"),
          ),
        );
      }),
    ),
  );

  // regression: 082358f9ef fix(desktop): check artifact build prerequisites (#8975)
  it.effect("reports missing macOS tools and Rust targets before building", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const spawner = Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make((command) => {
            const childProcess = command as unknown as {
              readonly command: string;
              readonly args: ReadonlyArray<string>;
            };
            const fails =
              childProcess.command === "rustc" ||
              (childProcess.command === "xcrun" && childProcess.args.includes("iconutil"));
            return Effect.succeed(mockProcess(fails ? 1 : 0));
          }),
        );
        const error = yield* preflightMacDesktopBuild("universal").pipe(
          Effect.provide(spawner),
          Effect.flip,
        );

        assert.instanceOf(error, MacDesktopBuildPrerequisitesMissingError);
        assert.deepStrictEqual(error.missing, ["rust", "iconutil"]);
        assert.deepStrictEqual(error.rustTargets, ["aarch64-apple-darwin", "x86_64-apple-darwin"]);
        assert.include(error.message, "xcode-select --install");
        assert.include(error.message, "rustup target add aarch64-apple-darwin x86_64-apple-darwin");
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

  // SCIENT-FORK:START

  // regression: 25dcee00a6 perf(ci): speed up release builds and Windows packaging (#7975)
  it.effect("stages a cached resource monitor without invoking Cargo", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const repoRoot = yield* fs.makeTempDirectoryScoped({
          prefix: "t3-resource-monitor-cache-test-",
        });
        const binaryPath = path.join(
          repoRoot,
          "native/resource-monitor/target/x86_64-unknown-linux-gnu/release/scient-resource-monitor",
        );
        const stageResourcesDir = path.join(repoRoot, "stage");
        yield* fs.makeDirectory(path.dirname(binaryPath), { recursive: true });
        yield* fs.writeFileString(binaryPath, "cached monitor");

        yield* stageResourceMonitor({
          repoRoot,
          stageResourcesDir,
          platform: "linux",
          arch: "x64",
          verbose: false,
        }).pipe(
          Effect.provide(
            ConfigProvider.layer(
              ConfigProvider.fromEnv({
                env: { T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR: "true" },
              }),
            ),
          ),
        );

        assert.equal(
          yield* fs.readFileString(
            path.join(stageResourcesDir, "resource-monitor/scient-resource-monitor"),
          ),
          "cached monitor",
        );
      }),
    ),
  );
  // SCIENT-FORK:END

  it.effect("reports missing Windows toolchain capabilities before building", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-windows-preflight-" });
        const pythonPath = path.join(tempDir, "python.exe");
        yield* fs.writeFileString(pythonPath, "python");
        const spawner = Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make((command) => {
            const childProcess = command as unknown as { readonly command: string };
            const fails =
              childProcess.command === "rustc" ||
              childProcess.command === "powershell.exe" ||
              childProcess.command === pythonPath;
            return Effect.succeed(mockProcess(fails ? 1 : 0));
          }),
        );
        const error = yield* preflightWindowsDesktopBuild({
          arch: "x64",
          bundlesWslRuntime: true,
        }).pipe(
          Effect.provide(
            Layer.merge(
              spawner,
              ConfigProvider.layer(
                ConfigProvider.fromEnv({ env: { npm_config_python: pythonPath } }),
              ),
            ),
          ),
          Effect.flip,
        );

        assert.instanceOf(error, WindowsDesktopBuildPrerequisitesMissingError);
        assert.deepStrictEqual(error.missing, ["rust", "python", "msvc"]);
        assert.equal(error.rustTarget, "x86_64-pc-windows-msvc");
        assert.include(error.message, "Visual Studio Build Tools components");
      }),
    ),
  );

  it.effect("does not require MSVC when reusing a prebuilt Windows resource monitor", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-windows-preflight-" });
        const pythonPath = path.join(tempDir, "python.exe");
        yield* fs.writeFileString(pythonPath, "python");
        const commands: string[] = [];
        const spawner = Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make((command) => {
            const childProcess = command as unknown as { readonly command: string };
            commands.push(childProcess.command);
            return Effect.succeed(mockProcess(childProcess.command === "powershell.exe" ? 1 : 0));
          }),
        );

        yield* preflightWindowsDesktopBuild({
          arch: "x64",
          bundlesWslRuntime: true,
        }).pipe(
          Effect.provide(
            Layer.merge(
              spawner,
              ConfigProvider.layer(
                ConfigProvider.fromEnv({
                  env: {
                    npm_config_python: pythonPath,
                    T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR: "true",
                  },
                }),
              ),
            ),
          ),
        );

        assert.notInclude(commands, "powershell.exe");
      }),
    ),
  );

  it.effect("rejects a PATH-discovered Python executable that is not Python 3", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-python2-preflight-" });
        const pythonPath = path.join(tempDir, "python");
        yield* fs.writeFileString(pythonPath, "python2");
        const spawner = Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make((command) => {
            const childProcess = command as unknown as {
              readonly command: string;
              readonly args: ReadonlyArray<string>;
            };
            if (childProcess.command === "python") {
              return Effect.succeed(mockProcess(0, `${pythonPath}\n`));
            }
            if (childProcess.command === pythonPath) {
              return Effect.succeed(mockProcess(1));
            }
            return Effect.succeed(mockProcess(0));
          }),
        );
        const error = yield* preflightWindowsDesktopBuild({
          arch: "x64",
          bundlesWslRuntime: false,
        }).pipe(
          Effect.provide(
            Layer.merge(
              spawner,
              ConfigProvider.layer(
                ConfigProvider.fromEnv({
                  env: { T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR: "true" },
                }),
              ),
            ),
          ),
          Effect.flip,
        );

        assert.instanceOf(error, WindowsDesktopBuildPrerequisitesMissingError);
        assert.deepStrictEqual(error.missing, ["python"]);
      }),
    ),
  );

  // SCIENT-FORK:START

  // regression: 299404a754 feat(desktop): add cross-platform window capture (#8103)
  it.effect("builds and stages native capture helpers for each Linux architecture", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const repoRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-kde-stage-test-" });
        const protocols = path.join(repoRoot, "native/hyprland-snap-shot/protocols");
        yield* fs.makeDirectory(protocols, { recursive: true });
        yield* fs.writeFileString(path.join(protocols, "capture.xml"), "BSD protocol notice");
        for (const backend of ["kde", "hyprland"] as const) {
          for (const [arch, target] of [
            ["x64", "x86_64-unknown-linux-gnu"],
            ["arm64", "aarch64-unknown-linux-gnu"],
          ] as const) {
            const binary = path.join(
              repoRoot,
              `native/${backend}-snap-shot/target`,
              target,
              `release/scient-${backend}-snap-shot`,
            );
            const stageResourcesDir = path.join(repoRoot, "stage", backend, arch);
            const spawner = Layer.succeed(
              ChildProcessSpawner.ChildProcessSpawner,
              ChildProcessSpawner.make((command) =>
                Effect.gen(function* () {
                  assert.equal(command._tag, "StandardCommand");
                  if (command._tag !== "StandardCommand") return mockProcess(1);
                  assert.equal(command.command, "cargo");
                  assert.deepEqual(command.args, [
                    "build",
                    "--locked",
                    "--release",
                    "--manifest-path",
                    path.join(repoRoot, `native/${backend}-snap-shot/Cargo.toml`),
                    "--target",
                    target,
                  ]);
                  yield* fs.makeDirectory(path.dirname(binary), { recursive: true });
                  yield* fs.writeFileString(binary, `helper-${arch}`);
                  return mockProcess(0);
                }),
              ),
            );
            yield* stageLinuxCaptureHelper({
              backend,
              repoRoot,
              stageResourcesDir,
              arch,
              verbose: false,
            }).pipe(Effect.provide(spawner));
            const installed = path.join(
              stageResourcesDir,
              `${backend}-capture/scient-${backend}-snap-shot`,
            );
            assert.equal(yield* fs.readFileString(installed), `helper-${arch}`);
            assert.equal((yield* fs.stat(installed)).mode & 0o777, 0o755);
            if (backend === "hyprland")
              assert.equal(
                yield* fs.readFileString(
                  path.join(stageResourcesDir, "hyprland-capture/protocols/capture.xml"),
                ),
                "BSD protocol notice",
              );
          }
        }
      }),
    ),
  );
  // SCIENT-FORK:END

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

  it.effect("validates the emitted WSL archive and its SHA-256 sidecar", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeWindowsPayloadFixture({
          copyUnpackedNatives: true,
          wslRuntime: "valid",
        });
        const result = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
          expectWslRuntime: true,
        });

        assert.equal(result.packagedAppDir, fixture.packagedAppDir);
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

  it.effect("probes fff through the packaged Windows primary instead of helper executables", () => {
    const commands: Array<{
      readonly command: string;
      readonly args: ReadonlyArray<string>;
      readonly options: {
        readonly cwd?: string;
        readonly env?: Readonly<Record<string, string | undefined>>;
      };
    }> = [];
    const spawnerLayer = Layer.succeed(
      ChildProcessSpawner.ChildProcessSpawner,
      ChildProcessSpawner.make((command) => {
        commands.push(command as unknown as (typeof commands)[number]);
        return Effect.succeed(mockProcess(0));
      }),
    );

    return Effect.scoped(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const fixture = yield* makeWindowsPayloadFixture({ copyUnpackedNatives: true });
        yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
        });

        const primaryProbe = commands.find(
          (command) => command.options.env?.ELECTRON_RUN_AS_NODE === "1",
        );
        if (primaryProbe === undefined) return assert.fail("Windows primary probe was not spawned");

        assert.equal(
          primaryProbe.command,
          path.join(fixture.packagedAppDir, fixture.appExecutableName),
        );
        assert.deepStrictEqual(primaryProbe.args.slice(0, 3), [
          "--no-global-search-paths",
          "--input-type=module",
          "--eval",
        ]);
        assert.include(primaryProbe.args[3], "FileFinder.create");
        assert.equal(
          primaryProbe.args[4],
          path.join(
            fixture.packagedAppDir,
            "resources/server.asar/node_modules/@ff-labs/fff-node/dist/index.js",
          ),
        );
        assert.equal(primaryProbe.options.cwd, fixture.packagedAppDir);
        assert.equal(primaryProbe.options.env?.NODE_PATH, "");
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          spawnerLayer,
          Layer.succeed(HostProcess.Platform, "win32"),
          Layer.succeed(HostProcess.Architecture, "x64"),
        ),
      ),
    );
  });

  // regression: 3653cb22ff fix(desktop): address the browser import review left over from the stack (#9516)
  it.effect("builds the Linux browser secret helper for a concrete architecture", () => {
    const commands: Array<{ readonly command: string; readonly args: ReadonlyArray<string> }> = [];
    const spawnerLayer = Layer.succeed(
      ChildProcessSpawner.ChildProcessSpawner,
      ChildProcessSpawner.make((command) => {
        commands.push(command as unknown as (typeof commands)[number]);
        return Effect.succeed(mockProcess(0));
      }),
    );

    return Effect.gen(function* () {
      yield* stageBrowserSecret({
        repoRoot: "/repo",
        stageResourcesDir: "/stage/resources",
        platform: "linux",
        arch: "universal",
        verbose: false,
      });
      const helper = commands.find((command) =>
        command.args.some((arg) => arg.endsWith("build-browser-secret.mjs")),
      );
      assert.isDefined(helper);
      const path = yield* Path.Path;
      assert.deepStrictEqual(helper.args.slice(-4), [
        "--arch",
        "x64",
        "--output",
        path.join("/stage/resources", "browser-secret", "scient-browser-secret"),
      ]);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          spawnerLayer,
          Layer.succeed(HostProcess.Platform, "linux"),
          Layer.succeed(HostProcess.Architecture, "x64"),
        ),
      ),
    );
  });

  it.effect("refuses a Linux build on a host that cannot build the browser secret helper", () => {
    const commands: Array<{ readonly command: string }> = [];
    const spawnerLayer = Layer.succeed(
      ChildProcessSpawner.ChildProcessSpawner,
      ChildProcessSpawner.make((command) => {
        commands.push(command as unknown as (typeof commands)[number]);
        return Effect.succeed(mockProcess(0));
      }),
    );

    return Effect.gen(function* () {
      const error = yield* stageBrowserSecret({
        repoRoot: "/repo",
        stageResourcesDir: "/stage/resources",
        platform: "linux",
        arch: "x64",
        verbose: false,
      }).pipe(Effect.flip);
      assert.instanceOf(error, LinuxBrowserSecretHostError);
      assert.equal(error.hostPlatform, "darwin");
      assert.include(error.message, "Linux host");
      assert.lengthOf(commands, 0);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          spawnerLayer,
          Layer.succeed(HostProcess.Platform, "darwin"),
          Layer.succeed(HostProcess.Architecture, "arm64"),
        ),
      ),
    );
  });

  it.effect("skips the primary native probe for cross-architecture Windows payloads", () => {
    const commands: Array<{
      readonly command: string;
      readonly options: {
        readonly env?: Readonly<Record<string, string | undefined>>;
      };
    }> = [];
    const spawnerLayer = Layer.succeed(
      ChildProcessSpawner.ChildProcessSpawner,
      ChildProcessSpawner.make((command) => {
        commands.push(command as unknown as (typeof commands)[number]);
        return Effect.succeed(mockProcess(0));
      }),
    );

    return Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeWindowsPayloadFixture({
          copyUnpackedNatives: true,
          targetArch: "arm64",
        });
        yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "arm64",
        });

        assert.isFalse(
          commands.some(
            (command) =>
              command.command === NodePath.join(fixture.packagedAppDir, fixture.appExecutableName),
          ),
        );
        assert.isFalse(
          commands.some(
            (command) =>
              command.command === process.execPath && command.options.env?.NODE_PATH === "",
          ),
        );
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          spawnerLayer,
          Layer.succeed(HostProcess.Platform, "win32"),
          Layer.succeed(HostProcess.Architecture, "x64"),
        ),
      ),
    );
  });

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

  it.effect("accepts a macOS app whose packaged server bundle resolves", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makePackagedAppFixture({});
        yield* validateMacPackagedPayload({ stageDistDir: fixture.stageDistDir });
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

  it.effect("rejects a macOS stage without a packaged app", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const stageDistDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mac-payload-test-" });
        const error = yield* validateMacPackagedPayload({ stageDistDir }).pipe(Effect.flip);

        assert.instanceOf(error, MacPackagedAppMissingError);
      }),
    ),
  );

  it.effect("rejects a macOS app without app.asar", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const stageDistDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mac-payload-test-" });
        yield* fs.makeDirectory(`${stageDistDir}/mac-arm64/T3 Code.app/Contents/Resources`, {
          recursive: true,
        });
        const error = yield* validateMacPackagedPayload({ stageDistDir }).pipe(Effect.flip);

        assert.instanceOf(error, BundleNotSelfContainedError);
      }),
    ),
  );

  it.effect("rejects a Linux app whose packaged server bundle cannot resolve", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const fixture = yield* makePackagedAppFixture({
          resourcesPath: "linux-arm64-unpacked/resources",
          serverEntrySource: 'import "t3code-deliberately-missing-package";\n',
        });
        const error = yield* validateLinuxPackagedPayload({
          stageDistDir: fixture.stageDistDir,
        }).pipe(Effect.flip);
        assert.instanceOf(error, BundleNotSelfContainedError);
        assert.include(error.output, "t3code-deliberately-missing-package");

        const emptyStage = yield* fs.makeTempDirectoryScoped({ prefix: "t3-linux-payload-test-" });
        const missing = yield* validateLinuxPackagedPayload({ stageDistDir: emptyStage }).pipe(
          Effect.flip,
        );
        assert.instanceOf(missing, LinuxPackagedAppMissingError);
      }),
    ),
  );

  it.effect("leaves the bundle self-check of a cross-built payload to the verify job", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeWindowsPayloadFixture({
          copyUnpackedNatives: true,
          serverEntrySource: 'import "t3code-deliberately-missing-package";\n',
        });
        yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
        });
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.succeed(HostProcess.Platform, "linux"),
          Layer.succeed(HostProcess.Architecture, "x64"),
        ),
      ),
    ),
  );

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

  it("rejects incomplete macOS passkey signing configuration", () => {
    const captureError = (env: Readonly<Record<string, string | undefined>>) => {
      try {
        resolveMacPasskeySigningConfiguration(env);
      } catch (error) {
        return error;
      }
      return assert.fail("Expected passkey signing configuration to fail.");
    };

    const missingProfileError = captureError({
      T3CODE_APPLE_TEAM_ID: "ABC1234567",
      T3CODE_CLERK_PASSKEY_RP_DOMAINS: "example.clerk.accounts.dev",
    });
    assert.instanceOf(missingProfileError, MissingMacPasskeyProvisioningProfileError);
    assert.equal(
      missingProfileError.message,
      "T3CODE_MACOS_PROVISIONING_PROFILE must point to an Associated Domains provisioning profile.",
    );

    const unsafeDomain =
      "https://domain-user:domain-secret@example.clerk.accounts.dev/path?token=query-secret";
    const invalidDomainError = captureError({
      T3CODE_APPLE_TEAM_ID: "ABC1234567",
      T3CODE_MACOS_PROVISIONING_PROFILE: "/tmp/t3code.provisionprofile",
      T3CODE_CLERK_PASSKEY_RP_DOMAINS: unsafeDomain,
    });
    assert.instanceOf(invalidDomainError, InvalidMacPasskeyRpDomainError);
    assert.equal(invalidDomainError.reason, "scheme-not-allowed");
    assert.equal(invalidDomainError.inputLength, unsafeDomain.length);
    assert.equal(invalidDomainError.message, "Invalid passkey RP domain (scheme-not-allowed).");
    assert.notProperty(invalidDomainError, "domain");
    assert.notProperty(invalidDomainError, "cause");
    const serializedInvalidDomainError = JSON.stringify(invalidDomainError);
    assert.notInclude(serializedInvalidDomainError, unsafeDomain);
    assert.notInclude(serializedInvalidDomainError, "domain-user");
    assert.notInclude(serializedInvalidDomainError, "domain-secret");
    assert.notInclude(serializedInvalidDomainError, "query-secret");
    assert.throws(
      () =>
        resolveMacPasskeySigningConfiguration({
          T3CODE_APPLE_TEAM_ID: "ABC1234567",
          T3CODE_MACOS_PROVISIONING_PROFILE: "/tmp/t3code.provisionprofile",
          T3CODE_CLERK_PASSKEY_RP_DOMAINS: "example.clerk.accounts.dev:8443",
        }),
      /Invalid passkey RP domain/u,
    );
    const invalidPublishableKeyError = captureError({
      T3CODE_APPLE_TEAM_ID: "ABC1234567",
      T3CODE_MACOS_PROVISIONING_PROFILE: "/tmp/t3code.provisionprofile",
      T3CODE_CLERK_PUBLISHABLE_KEY: "pk_test_%",
    });
    assert.instanceOf(invalidPublishableKeyError, InvalidMacPasskeyPublishableKeyError);
    assert.ok(invalidPublishableKeyError.cause);
    assert.equal(invalidPublishableKeyError.message, "T3CODE_CLERK_PUBLISHABLE_KEY is invalid.");
    assert.notProperty(invalidPublishableKeyError, "publishableKey");
    assert.notInclude(invalidPublishableKeyError.message, "pk_test_%");
  });

  it("wraps unknown passkey signing configuration defects without copying cause text", () => {
    const secret = "pk_test_do-not-retain";
    const cause = new Error(secret);
    const error = MacPasskeySigningConfigurationResolutionError.fromCause(cause);

    assert.instanceOf(error, MacPasskeySigningConfigurationResolutionError);
    assert.strictEqual(error.cause, cause);
    assert.equal(error.message, "Failed to resolve macOS passkey signing configuration.");
    assert.notInclude(error.message, secret);
  });

  it.effect(
    "adds passkey entitlements and the production renderer protocol to signed macOS builds",
    () =>
      Effect.gen(function* () {
        const config = yield* createBuildConfig("mac", "dmg", "1.2.3", true, false, undefined, {
          entitlementsPath: "/tmp/entitlements.mac.plist",
          provisioningProfilePath: "/tmp/t3code.provisionprofile",
        });

        const mac = config.mac as Record<string, unknown>;
        assert.equal(config.appId, "com.scientfactory.scient");
        assert.equal(mac.entitlements, "/tmp/entitlements.mac.plist");
        assert.match(String(mac.entitlementsInherit), /scripts[\\/]entitlements\.mac\.plist$/u);
        assert.equal(mac.provisioningProfile, "/tmp/t3code.provisionprofile");
        assert.match(String(mac.sign), /[\\/]scripts[\\/]sign-macos\.ts$/);
        assert.deepStrictEqual(mac.protocols, [{ name: "Scient", schemes: ["scient"] }]);
      }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })))),
  );

  it.effect("adds microphone metadata and entitlements to signed macOS builds", () =>
    Effect.gen(function* () {
      const config = yield* createBuildConfig(
        "mac",
        "dmg",
        "1.2.3",
        true,
        false,
        undefined,
        undefined,
      );

      const mac = config.mac as Record<string, unknown>;
      const extendInfo = mac.extendInfo as Record<string, unknown>;
      assert.match(String(extendInfo.NSMicrophoneUsageDescription), /dictate a message/u);
      // Opening a file anywhere must not be silently denied in protected folders.
      for (const key of [
        "NSDesktopFolderUsageDescription",
        "NSDocumentsFolderUsageDescription",
        "NSDownloadsFolderUsageDescription",
        "NSRemovableVolumesUsageDescription",
        "NSNetworkVolumesUsageDescription",
      ]) {
        assert.match(String(extendInfo[key]), /^Scient reads files /u);
      }
      assert.deepStrictEqual(extendInfo.CFBundleDocumentTypes, [
        {
          CFBundleTypeName: "Scient Conversation",
          CFBundleTypeExtensions: ["scic"],
          CFBundleTypeRole: "Viewer",
          CFBundleTypeIconFile: "icon.icns",
          LSItemContentTypes: ["com.scientfactory.scient.conversation"],
          LSHandlerRank: "Default",
        },
      ]);
      // Finder and drags recognise a `.scic` as Scient's zip-based document.
      assert.deepStrictEqual(extendInfo.UTExportedTypeDeclarations, [
        {
          UTTypeIdentifier: "com.scientfactory.scient.conversation",
          UTTypeDescription: "Scient Conversation",
          UTTypeConformsTo: ["public.zip-archive", "public.data"],
          UTTypeTagSpecification: {
            "public.filename-extension": ["scic"],
            "public.mime-type": ["application/vnd.scient.conversation+zip"],
          },
        },
      ]);
      assert.match(String(mac.entitlements), /scripts[\\/]entitlements\.mac\.plist$/u);
      assert.equal(mac.entitlementsInherit, mac.entitlements);
      assert.include(
        NodeFS.readFileSync(String(mac.entitlements), "utf8"),
        "<key>com.apple.security.device.audio-input</key>",
      );
    }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })))),
  );

  // SCIENT-FORK:START

  // regression: ad117235b5 feat(desktop): add signal macOS DMG installer background (#6201)
  it.effect("uses the nightly DMG background for nightly macOS builds", () =>
    Effect.gen(function* () {
      const config = yield* createBuildConfig(
        "mac",
        "dmg",
        "1.2.3-nightly.20260815.1",
        false,
        false,
        undefined,
        undefined,
      );

      assert.equal(
        (config.dmg as Record<string, unknown>).background,
        "dmg/dmg-background-nightly.png",
      );
    }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })))),
  );
  // SCIENT-FORK:END

  // regression: fa9f936ef5 fix(desktop): sign Windows native addons (#8206)
  it.effect("configures Windows executable metadata and native signing extensions", () =>
    Effect.gen(function* () {
      const config = yield* createBuildConfig(
        "win",
        "nsis",
        "1.2.3",
        false,
        false,
        undefined,
        undefined,
      );

      const win = config.win as Record<string, unknown>;
      assert.equal(win.icon, "icon.ico");
      assert.deepStrictEqual(win.signExts, [".node", ".dll"]);
      assert.equal(win.signAndEditExecutable, true);
      assert.notProperty(win, "azureSignOptions");
    }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })))),
  );

  // SCIENT-FORK:START

  // regression: 49c0d96edf Reduce idle work and disk churn with native resource diagnostics (#2679)
  it("stages the resource monitor as an external executable resource", () => {
    assert.deepStrictEqual(resolveResourceMonitorRustTargets("mac", "universal"), [
      "aarch64-apple-darwin",
      "x86_64-apple-darwin",
    ]);
    assert.deepStrictEqual(resolveResourceMonitorRustTargets("linux", "x64"), [
      "x86_64-unknown-linux-gnu",
    ]);
    assert.deepStrictEqual(resolveResourceMonitorRustTargets("win", "arm64"), [
      "aarch64-pc-windows-msvc",
    ]);
    assert.equal(resourceMonitorExecutableName("mac"), "scient-resource-monitor");
    assert.equal(resourceMonitorExecutableName("win"), "scient-resource-monitor.exe");
  });
  // SCIENT-FORK:END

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

  it.effect("lists the WSL archive with system tar even when native probes cannot run", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeWindowsPayloadFixture({
          copyUnpackedNatives: true,
          wslRuntime: "valid",
        });
        const commands: Array<{ command: string; args: readonly string[] }> = [];
        const spawner = Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make((command) => {
            commands.push(command as unknown as (typeof commands)[number]);
            return Effect.succeed(
              mockProcess(
                0,
                [
                  "apps/server/dist/bin.mjs",
                  "node_modules/node-pty/package.json",
                  "node_modules/node-pty/prebuilds/linux-x64/pty.node",
                  "node_modules/node-pty/prebuilds/linux-x64/t3code-wsl-node-pty.json",
                ].join("\r\n"),
              ),
            );
          }),
        );
        yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
          expectWslRuntime: true,
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              spawner,
              Layer.succeed(HostProcess.Platform, "win32"),
              Layer.succeed(HostProcess.Architecture, "arm64"),
            ),
          ),
        );
        assert.deepStrictEqual(
          commands.map(({ command, args }) => ({ command, args })),
          [
            {
              command: windowsSystemTar(),
              args: ["-tzf", WSL_RUNTIME_ARCHIVE_NAME],
            },
          ],
        );
      }),
    ),
  );

  it("packages the WSL server and production dependencies as one compressed runtime", () => {
    assert.equal(WSL_RUNTIME_ARCHIVE_NAME, "wsl-runtime.tar.gz");
    assert.equal(WSL_RUNTIME_ARCHIVE_HASH_NAME, "wsl-runtime.tar.gz.sha256");
    assert.deepStrictEqual(WSL_RUNTIME_ARCHIVE_EXTRA_RESOURCE, {
      from: "apps/desktop/prod-resources/wsl-runtime.tar.gz",
      to: "wsl-runtime.tar.gz",
    });
    assert.deepStrictEqual(WSL_RUNTIME_ARCHIVE_HASH_EXTRA_RESOURCE, {
      from: "apps/desktop/prod-resources/wsl-runtime.tar.gz.sha256",
      to: "wsl-runtime.tar.gz.sha256",
    });
    // The archive is only usable alongside a Linux pty.node, so both the
    // staging and the packaging config hang off this one decision.
    assert.isTrue(bundlesWslRuntime({ arch: "x64", prebuildPath: "/tmp/pty.node" }));
    assert.isTrue(bundlesWslRuntime({ arch: "arm64", prebuildPath: "/tmp/pty.node" }));
    assert.isFalse(bundlesWslRuntime({ arch: "x64", prebuildPath: undefined }));
    assert.isFalse(bundlesWslRuntime({ arch: "universal", prebuildPath: "/tmp/pty.node" }));

    assert.deepStrictEqual(buildWslRuntimeArchiveArgs(), [
      "-czf",
      "apps/desktop/prod-resources/wsl-runtime.tar.gz",
      "--exclude=*.map",
      "--exclude=node_modules/@anthropic-ai/claude-agent-sdk-*",
      "--exclude=node_modules/.bin*",
      "--exclude=node_modules/.pnpm*",
      "--exclude=node_modules/.modules.yaml*",
      "--exclude=node_modules/.pnpm-workspace-state-v1.json*",
      "--exclude=node_modules/node-pty/prebuilds/darwin-*",
      "--exclude=node_modules/node-pty/prebuilds/win32-*",
      "--exclude=node_modules/node-pty/build*",
      "--exclude=node_modules/node-pty/third_party/conpty*",
      "--exclude=node_modules/@ff-labs/fff-bin-win32-*",
      // SCIENT-FORK
      "--exclude=node_modules/@parcel/watcher-win32-*",
      "--exclude=node_modules/@yuuang/ffi-rs-win32-*",
      "--exclude=node_modules/@napi-rs/canvas-win32-*",
      "--exclude=node_modules/@napi-rs/keyring-win32-*",
      "--exclude=node_modules/@cursor/sdk-win32-*",
      "--exclude=node_modules/@koromix/koffi-win32-*",
      "--exclude=node_modules/@transcribe-cpp/win32-*",
      "apps/server/dist",
      "node_modules",
    ]);
  });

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
      "@ff-labs/fff-bin-linux-x64-musl": "0.10.3",
    });
    assert.deepStrictEqual(resolveFffNativeDependencies("linux", "arm64", "0.10.3"), {
      "@ff-labs/fff-bin-linux-arm64-gnu": "0.10.3",
      "@ff-labs/fff-bin-linux-arm64-musl": "0.10.3",
    });
  });
  // SCIENT-FORK:END

  // SCIENT-FORK:START

  // regression: 3e01c4bc57 Migrate desktop auth to Clerk bridge (#3092)
  it("resolves target Clerk passkey native artifacts", () => {
    assert.deepStrictEqual(resolveClerkPasskeyNativeArtifacts("mac", "universal"), [
      {
        packageName: "@clerk/electron-passkeys-darwin-arm64",
        binaryFileName: "electron-passkeys.darwin-arm64.node",
      },
      {
        packageName: "@clerk/electron-passkeys-darwin-x64",
        binaryFileName: "electron-passkeys.darwin-x64.node",
      },
    ]);
    assert.deepStrictEqual(resolveClerkPasskeyNativeArtifacts("win", "x64"), [
      {
        packageName: "@clerk/electron-passkeys-win32-x64-msvc",
        binaryFileName: "electron-passkeys.win32-x64-msvc.node",
      },
    ]);
    assert.deepStrictEqual(resolveClerkPasskeyNativeArtifacts("linux", "x64"), []);
  });
  // SCIENT-FORK:END

  // SCIENT-FORK:START

  // regression: 409ff90a14 Nightly release channel (#2012)
  it("falls back to the default mock update port when the configured port is blank", () => {
    assert.equal(resolveMockUpdateServerUrl(undefined), "http://localhost:3000");
    assert.equal(resolveMockUpdateServerUrl(4123), "http://localhost:4123");
  });
  // SCIENT-FORK:END

  // regression: 18a41388eb Fix desktop native optional dependency packaging (#3816)
  it("derives the electron-builder package manager user agent from packageManager", () => {
    assert.equal(resolvePackageManagerUserAgent("pnpm@11.10.0"), "pnpm/11.10.0");
    assert.equal(resolvePackageManagerUserAgent(" yarn@4.9.2 "), "yarn/4.9.2");
    assert.equal(resolvePackageManagerUserAgent("pnpm"), "pnpm");
  });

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

  // regression: 409ff90a14 Nightly release channel (#2012)
  it.effect("rejects non-numeric or out-of-range mock update ports", () =>
    Effect.gen(function* () {
      const invalidPorts = ["abc", "12.5", "0", "65536"];
      for (const port of invalidPorts) {
        const exit = yield* Effect.exit(resolveMockUpdateServerPort(port));
        assert.equal(exit._tag, "Failure");
      }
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

  // regression: 477795697d refactor: resolve host process state through Effect (#2959)
  it.effect("resolves default platform and architecture from host references", () =>
    Effect.gen(function* () {
      const resolved = yield* resolveBuildOptions({
        platform: Option.none(),
        target: Option.none(),
        arch: Option.none(),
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
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(HostProcess.Platform, "win32"),
            Layer.succeed(HostProcess.Architecture, "x64"),
            ConfigProvider.layer(
              ConfigProvider.fromEnv({
                env: {
                  PROCESSOR_ARCHITECTURE: "AMD64",
                  PROCESSOR_ARCHITEW6432: "ARM64",
                },
              }),
            ),
          ),
        ),
      );

      assert.equal(resolved.platform, "win");
      assert.equal(resolved.target, "nsis");
      assert.equal(resolved.arch, "arm64");
    }),
  );
  // SCIENT-FORK:END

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

  it.effect("permits an explicitly signed production build", () =>
    Effect.gen(function* () {
      const resolved = yield* resolveBuildOptions({
        platform: Option.some("mac"),
        target: Option.none(),
        arch: Option.some("arm64"),
        buildVersion: Option.none(),
        outputDir: Option.none(),
        skipBuild: Option.some(true),
        keepStage: Option.none(),
        signed: Option.some(true),
        verbose: Option.none(),
        mockUpdates: Option.none(),
        mockUpdateServerPort: Option.none(),
        wslPrebuild: Option.none(),
        syncTexRuntime: Option.none(),
        wslSyncTexRuntime: Option.none(),
      });

      assert.isTrue(resolved.signed);
    }),
  );
});

it("keeps the prefix of a UNC path instead of going relative", () => {
  const paths = ancestorNodeModulesPaths("\\\\server\\share\\tmp\\app", "\\");
  for (const candidate of paths) {
    assert.ok(candidate.startsWith("\\\\server\\share"), candidate);
  }
  assert.deepStrictEqual(paths[0], "\\\\server\\share\\tmp\\node_modules");
});

it.effect.skipIf(!symlinksSupported)("rebases packaged links into the isolated tree", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-copy-symlinks-" });
    const source = path.join(root, "source");
    const destination = path.join(root, "destination");
    const packageDir = path.join(source, "node_modules/.pnpm/example@1/node_modules/example");
    const relativePackageLink = path.join(source, "node_modules/example-relative");
    const absolutePackageLink = path.join(source, "node_modules/example-absolute");

    yield* fs.makeDirectory(packageDir, { recursive: true });
    yield* fs.writeFileString(path.join(packageDir, "index.js"), "module.exports = true;\n");
    yield* fs.symlink(
      path.join(".pnpm", "example@1", "node_modules", "example"),
      relativePackageLink,
    );
    yield* fs.symlink(packageDir, absolutePackageLink);

    yield* copyDirectoryPreservingSymlinks(source, destination);

    const copiedPackage = path.join(
      destination,
      "node_modules/.pnpm/example@1/node_modules/example",
    );
    const resolvedCopiedPackage = yield* fs.realPath(copiedPackage);
    assert.equal(
      yield* fs.readLink(path.join(destination, "node_modules/example-relative")),
      copiedPackage,
    );
    assert.equal(
      yield* fs.readLink(path.join(destination, "node_modules/example-absolute")),
      copiedPackage,
    );
    assert.equal(
      yield* fs.realPath(path.join(destination, "node_modules/example-relative")),
      resolvedCopiedPackage,
    );
    assert.equal(
      yield* fs.realPath(path.join(destination, "node_modules/example-absolute")),
      resolvedCopiedPackage,
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("preserves packaged app directories from the dir target", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-dir-artifact-" });
    const stage = path.join(root, "stage");
    const output = path.join(root, "output");
    const app = path.join("mac-arm64", "T3 Code.app", "Contents");
    yield* fs.makeDirectory(path.join(stage, app), { recursive: true });
    yield* fs.writeFileString(path.join(stage, app, "Info.plist"), "built-app");
    yield* fs.writeFileString(path.join(stage, "builder-debug.yml"), "debug");
    const copied = yield* copyDesktopBuildArtifacts(stage, output, true);
    assert.include(copied, path.join(output, "mac-arm64"));
    assert.equal(yield* fs.readFileString(path.join(output, app, "Info.plist")), "built-app");
    assert.equal(yield* fs.readFileString(path.join(stage, app, "Info.plist")), "built-app");
    yield* fs.remove(path.join(stage, app, "Info.plist"));
    yield* fs.writeFileString(path.join(stage, app, "New.plist"), "rebuilt-app");
    yield* copyDesktopBuildArtifacts(stage, output, true);
    assert.isFalse(yield* fs.exists(path.join(output, app, "Info.plist")));
    assert.equal(yield* fs.readFileString(path.join(output, app, "New.plist")), "rebuilt-app");
    const filesOnly = yield* copyDesktopBuildArtifacts(stage, path.join(root, "files-only"));
    assert.deepEqual(filesOnly, [path.join(root, "files-only", "builder-debug.yml")]);
    assert.isFalse(yield* fs.exists(path.join(root, "files-only", "mac-arm64")));
    yield* fs.remove(path.join(stage, "mac-arm64"), { recursive: true });
    yield* fs.writeFileString(path.join(stage, "mac-arm64"), "flattened");
    yield* copyDesktopBuildArtifacts(stage, output, true);
    assert.equal(yield* fs.readFileString(path.join(output, "mac-arm64")), "flattened");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect.skipIf(!symlinksSupported)("preserves relative links when replacing dir artifacts", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-dir-artifact-links-" });
    const stage = path.join(root, "stage");
    const output = path.join(root, "output");
    const app = path.join("mac-arm64", "T3 Code.app", "Contents");
    yield* fs.makeDirectory(path.join(stage, app), { recursive: true });
    yield* fs.writeFileString(path.join(stage, app, "Info.plist"), "built-app");
    yield* fs.symlink("Info.plist", path.join(stage, app, "Current"));
    yield* copyDesktopBuildArtifacts(stage, output, true);
    assert.equal(yield* fs.readLink(path.join(output, app, "Current")), "Info.plist");
    assert.equal(yield* fs.readFileString(path.join(output, app, "Current")), "built-app");

    yield* fs.remove(path.join(stage, app, "Current"));
    yield* fs.writeFileString(path.join(stage, app, "New.plist"), "rebuilt-app");
    yield* fs.symlink("New.plist", path.join(stage, app, "Current"));
    yield* copyDesktopBuildArtifacts(stage, output, true);
    assert.equal(yield* fs.readLink(path.join(output, app, "Current")), "New.plist");
    assert.equal(yield* fs.readFileString(path.join(output, app, "Current")), "rebuilt-app");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
