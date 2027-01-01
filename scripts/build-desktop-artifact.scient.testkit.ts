// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-json-in-effect -- Test fixtures hash files with Node crypto and write small JSON manifests.
import * as NodeCrypto from "node:crypto";

import { createPackage } from "@electron/asar";
import { assert } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import {
  packWindowsServerAsar,
  WINDOWS_SERVER_ASAR_RESOURCE,
  WSL_RUNTIME_ARCHIVE_HASH_NAME,
  WSL_RUNTIME_ARCHIVE_NAME,
  wslRuntimeArchiveTarTarget,
} from "./build-desktop-artifact.ts";
import { windowsCursorFiles, windowsTranscribeFiles } from "./lib/windows-payload.ts";

const cursorPackageName = (file: string) =>
  /^node_modules\/(@cursor\/sdk-[^/]+)\/package\.json$/u.exec(file)?.[1];

export const cursorFixtureContents = (file: string) => {
  const name = cursorPackageName(file);
  return name === undefined ? "component fixture" : JSON.stringify({ name, version: "1.0.0" });
};

/** Stages the fixture's native package and a client license list, optionally leaving names out. */
export const writeLicensedPackages = Effect.fn("test.writeLicensedPackages")(function* (input: {
  readonly sourceDir: string;
  readonly cursorFiles: ReadonlyArray<string>;
  readonly omit?: string | undefined;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.writeFileString(
    path.join(input.sourceDir, "node_modules/native/package.json"),
    JSON.stringify({ name: "native", version: "1.0.0" }),
  );
  const names = [
    "native",
    "node-pty",
    ...input.cursorFiles.flatMap((file) => cursorPackageName(file) ?? []),
  ];
  const entries = names
    .filter((name) => name !== input.omit)
    .map((name) => ({
      bundles: ["server"],
      kind: "package",
      license: "MIT",
      name,
      noticeText: "Notice",
      sourceUrl: null,
      version: "1.0.0",
    }));
  const licenseList = path.join(
    input.sourceDir,
    "apps/server/dist/client/third-party-licenses.json",
  );
  yield* fs.makeDirectory(path.dirname(licenseList), { recursive: true });
  yield* fs.writeFileString(licenseList, JSON.stringify({ schemaVersion: 1, entries }));
});

// Scient's Windows payload: its own sidecar resources and a WSL archive packed from the staged tree.
export const makeWindowsPayloadFixture = Effect.fn("test.makeWindowsPayloadFixture")(
  function* (input: {
    readonly copyUnpackedNatives: boolean;
    readonly serverEntrySource?: string;
    readonly wslRuntime?: "valid" | "forbidden" | "source-map" | "bad-digest" | "missing-pty";
    readonly targetArch?: "x64" | "arm64";
    readonly ptyPrebuildArch?: "x64" | "arm64";
    readonly unlistedPackage?: string;
    readonly omitWindowsLauncherTools?: boolean;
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
    yield* fs.writeFileString(
      serverEntryPath,
      input.serverEntrySource ?? "console.log('server');\n",
    );
    yield* fs.writeFileString(nativePath, "MZ native-binary");
    yield* fs.makeDirectory(wslSyncTexDirectory, { recursive: true });
    yield* fs.writeFileString(path.join(wslSyncTexDirectory, "synctex"), "synctex");
    yield* fs.writeFileString(path.join(wslSyncTexDirectory, "provenance.json"), "{}");

    const cursorFiles = windowsCursorFiles(input.targetArch ?? "x64").map(
      (name) => `node_modules/@cursor/${name}`,
    );
    yield* writeLicensedPackages({ sourceDir, cursorFiles, omit: input.unlistedPackage });

    const generatedAsarPath = path.join(tempDir, WINDOWS_SERVER_ASAR_RESOURCE);
    yield* packWindowsServerAsar({ sourceDir, asarPath: generatedAsarPath, arch: "x64" });

    const stageDistDir = path.join(tempDir, "dist");
    const packagedAppDir = path.join(stageDistDir, "win-unpacked");
    const resourcesDir = path.join(packagedAppDir, "resources");
    yield* fs.makeDirectory(path.join(resourcesDir, "resource-monitor"), { recursive: true });
    yield* fs.makeDirectory(path.join(resourcesDir, "file-exchange"), { recursive: true });
    yield* fs.makeDirectory(path.join(resourcesDir, "synctex-runtime"), { recursive: true });
    if (!input.omitWindowsLauncherTools) {
      yield* fs.makeDirectory(path.join(resourcesDir, "windows-launcher"), { recursive: true });
    }
    yield* fs.copyFile(generatedAsarPath, path.join(resourcesDir, WINDOWS_SERVER_ASAR_RESOURCE));
    const appSourceDir = path.join(tempDir, "app-source");
    yield* fs.makeDirectory(appSourceDir);
    yield* fs.writeFileString(
      path.join(appSourceDir, "package.json"),
      JSON.stringify({ name: "scient-next" }),
    );
    yield* Effect.promise(() => createPackage(appSourceDir, path.join(resourcesDir, "app.asar")));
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
    if (!input.omitWindowsLauncherTools) {
      yield* fs.writeFileString(
        path.join(resourcesDir, "windows-launcher/scient-win-launcher.exe"),
        "MZ launcher",
      );
      yield* fs.writeFileString(path.join(resourcesDir, "windows-launcher/7z.exe"), "MZ 7z");
      yield* fs.writeFileString(path.join(resourcesDir, "windows-launcher/7z.dll"), "MZ dll");
      yield* fs.writeFileString(
        path.join(resourcesDir, "windows-launcher/LICENSE.7zip"),
        "license",
      );
    }
    for (const file of cursorFiles) {
      const target = path.join(resourcesDir, file);
      yield* fs.makeDirectory(path.dirname(target), { recursive: true });
      yield* fs.writeFileString(target, cursorFixtureContents(file));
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
  },
);
