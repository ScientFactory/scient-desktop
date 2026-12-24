// SCIENT-FORK: Scient's managed Antigravity runtime is a zip of the ACP server and its harness, not
// T3's agy CLI tarball, so this harness and the upstream cases below are adapted to that archive.
import * as Queue from "effect/Queue";
import antigravityInitialize from "../../../../packages/effect-acp/test/fixtures/antigravity-initialize.json" with { type: "json" };
import { ANTIGRAVITY_AUTH_BROWSER_MARKER } from "./antigravityAuthSupport.ts";
import * as TestClock from "effect/testing/TestClock";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Layer from "effect/Layer";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Digest from "effect/crypto/Digest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { AntigravityInstallationError } from "./AntigravityInstallation.ts";
import * as AntigravityInstallation from "./AntigravityInstallation.ts";
import * as ModelManifest from "./ModelManifest.ts";
import { type AntigravityReleaseAsset } from "./antigravityRelease.ts";

const serverContents = "antigravity runtime\n";
const harnessContents = "local harness\n";
const previousReleaseId = "1".repeat(64);
const previousVersion = "fixture-old";
const encodeJsonString = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const zipFixtures = {
  complete:
    "UEsDBBQAAAAIAAAAIl1zEy/oFAAAABQAAAASAAAAYWd5X2FjcF9zZXJ2ZXIucGFyS8wryUwvSizLLKlUKCoFcnJTuQBQSwMEFAAAAAgAAAAiXV9yAykQAAAADgAAABUAAABsb2NhbGhhcm5lc3NfZXh0ZXJuYWzLyU9OzFHISCzKSy0u5gIAUEsBAhQDFAAAAAgAAAAiXXMTL+gUAAAAFAAAABIAAAAAAAAAAAAAAO2BAAAAAGFneV9hY3Bfc2VydmVyLnBhclBLAQIUAxQAAAAIAAAAIl1fcgMpEAAAAA4AAAAVAAAAAAAAAAAAAADtgUQAAABsb2NhbGhhcm5lc3NfZXh0ZXJuYWxQSwUGAAAAAAIAAgCDAAAAhwAAAAAA",
  missingHarness:
    "UEsDBBQAAAAIAAAAIl1zEy/oFAAAABQAAAASAAAAYWd5X2FjcF9zZXJ2ZXIucGFyS8wryUwvSizLLKlUKCoFcnJTuQBQSwECFAMUAAAACAAAACJdcxMv6BQAAAAUAAAAEgAAAAAAAAAAAAAA7YEAAAAAYWd5X2FjcF9zZXJ2ZXIucGFyUEsFBgAAAAABAAEAQAAAAEQAAAAAAA==",
  duplicate:
    "UEsDBBQAAAAIAAAAIl1zEy/oFAAAABQAAAASAAAAYWd5X2FjcF9zZXJ2ZXIucGFyS8wryUwvSizLLKlUKCoFcnJTuQBQSwMEFAAAAAgAAAAiXXMTL+gUAAAAFAAAABIAAABhZ3lfYWNwX3NlcnZlci5wYXJLzCvJTC9KLMssqVQoKgVyclO5AFBLAQIUAxQAAAAIAAAAIl1zEy/oFAAAABQAAAASAAAAAAAAAAAAAADtgQAAAABhZ3lfYWNwX3NlcnZlci5wYXJQSwECFAMUAAAACAAAACJdcxMv6BQAAAAUAAAAEgAAAAAAAAAAAAAA7YFEAAAAYWd5X2FjcF9zZXJ2ZXIucGFyUEsFBgAAAAACAAIAgAAAAIgAAAAAAA==",
  traversal:
    "UEsDBBQAAAAIAAAAIl1zEy/oFAAAABQAAAAVAAAALi5cYWd5X2FjcF9zZXJ2ZXIucGFyS8wryUwvSizLLKlUKCoFcnJTuQBQSwMEFAAAAAgAAAAiXV9yAykQAAAADgAAABUAAABsb2NhbGhhcm5lc3NfZXh0ZXJuYWzLyU9OzFHISCzKSy0u5gIAUEsBAhQDFAAAAAgAAAAiXXMTL+gUAAAAFAAAABUAAAAAAAAAAAAAAO2BAAAAAC4uXGFneV9hY3Bfc2VydmVyLnBhclBLAQIUAxQAAAAIAAAAIl1fcgMpEAAAAA4AAAAVAAAAAAAAAAAAAADtgUcAAABsb2NhbGhhcm5lc3NfZXh0ZXJuYWxQSwUGAAAAAAIAAgCGAAAAigAAAAAA",
  symlink:
    "UEsDBBQAAAAIAAAAIl1zEy/oFAAAABQAAAASAAAAYWd5X2FjcF9zZXJ2ZXIucGFyS8wryUwvSizLLKlUKCoFcnJTuQBQSwMEFAAAAAgAAAAiXV9yAykQAAAADgAAABUAAABsb2NhbGhhcm5lc3NfZXh0ZXJuYWzLyU9OzFHISCzKSy0u5gIAUEsBAhQDFAAAAAgAAAAiXXMTL+gUAAAAFAAAABIAAAAAAAAAAAAAAO2BAAAAAGFneV9hY3Bfc2VydmVyLnBhclBLAQIUAxQAAAAIAAAAIl1fcgMpEAAAAA4AAAAVAAAAAAAAAAAAAAD/oUQAAABsb2NhbGhhcm5lc3NfZXh0ZXJuYWxQSwUGAAAAAAIAAgCDAAAAhwAAAAAA",
  oversizedMember:
    "UEsDBBQAAAAIAAAAIl0WGThFFQAAABUAAAASAAAAYWd5X2FjcF9zZXJ2ZXIucGFyS8wryUwvSizLLKlUKCoFcnJTuSoAUEsDBBQAAAAIAAAAIl1fcgMpEAAAAA4AAAAVAAAAbG9jYWxoYXJuZXNzX2V4dGVybmFsy8lPTsxRyEgsykstLuYCAFBLAQIUAxQAAAAIAAAAIl0WGThFFQAAABUAAAASAAAAAAAAAAAAAADtgQAAAABhZ3lfYWNwX3NlcnZlci5wYXJQSwECFAMUAAAACAAAACJdX3IDKRAAAAAOAAAAFQAAAAAAAAAAAAAA7YFFAAAAbG9jYWxoYXJuZXNzX2V4dGVybmFsUEsFBgAAAAACAAIAgwAAAIgAAAAAAA==",
  windows:
    "UEsDBBQAAAAIAAAAIl1zEy/oFAAAABQAAAASAAAAYWd5X2FjcF9zZXJ2ZXIuZXhlS8wryUwvSizLLKlUKCoFcnJTuQBQSwMEFAAAAAgAAAAiXV9yAykQAAAADgAAABkAAABsb2NhbGhhcm5lc3NfZXh0ZXJuYWwuZXhly8lPTsxRyEgsykstLuYCAFBLAQIUAxQAAAAIAAAAIl1zEy/oFAAAABQAAAASAAAAAAAAAAAAAADtgQAAAABhZ3lfYWNwX3NlcnZlci5leGVQSwECFAMUAAAACAAAACJdX3IDKRAAAAAOAAAAGQAAAAAAAAAAAAAA7YFEAAAAbG9jYWxoYXJuZXNzX2V4dGVybmFsLmV4ZVBLBQYAAAAAAgACAIcAAACLAAAAAAA=",
};

// Linux platform mocks cannot enforce POSIX exec bits on NTFS; use the host platform.
const hostPlatform: NodeJS.Platform =
  HostProcess.Platform.defaultValue() === "win32" ? "win32" : "linux";
const completeArchive = Buffer.from(
  hostPlatform === "win32" ? zipFixtures.windows : zipFixtures.complete,
  "base64",
);
const executableName = hostPlatform === "win32" ? "agy_acp_server.exe" : "agy_acp_server.par";
const harnessName =
  hostPlatform === "win32" ? "localharness_external.exe" : "localharness_external";
// SCIENT-FORK: Scient's harness defaults to the 1.4.5 pair archive; the agy CLI ships alone.
const nativeCliArchive =
  hostPlatform === "win32"
    ? Buffer.from(serverContents)
    : Buffer.from(
        "H4sIAAAAAAACE+3RMQ7CQAwEQNe8Ik8wgYj3XIFQCiiOCxK/56CJRA9CYqZZrxsXLpc2n2q5ze0en5LdYZpe2b1n5rhf5+d+m+MuY8j4guXaSu3n4z+V9f9DXXo5HzcBAAAAAAAAAADAz3sA56lbdQAoAAA=",
        "base64",
      );

const releaseAsset = Effect.fn("test.antigravityReleaseAsset")(function* (
  archive: Uint8Array = completeArchive,
  platform: NodeJS.Platform = hostPlatform,
) {
  const digest = yield* Digest.Digest;
  return {
    version: "fixture-new",
    url: "https://dl.google.com/antigravity-test.zip",
    sha256: Hex.encode(yield* digest.digest(Digest.sha256, archive).pipe(Effect.orDie)),
    archiveBytes: archive.byteLength,
    executable: {
      name: platform === "win32" ? "agy_acp_server.exe" : "agy_acp_server.par",
      bytes: Buffer.byteLength(serverContents),
    },
    harness: {
      name: platform === "win32" ? "localharness_external.exe" : "localharness_external",
      bytes: Buffer.byteLength(harnessContents),
    },
  } satisfies AntigravityReleaseAsset;
});

const writeRelease = Effect.fn("test.writeAntigravityRelease")(function* (
  managedDirectory: string,
  asset: AntigravityReleaseAsset,
  active = true,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(managedDirectory, "versions", asset.sha256);
  yield* fs.makeDirectory(directory, { recursive: true });
  yield* fs.writeFileString(path.join(directory, asset.executable.name), serverContents, {
    mode: 0o755,
  });
  yield* fs.writeFileString(path.join(directory, asset.harness.name), harnessContents, {
    mode: 0o755,
  });
  yield* fs.writeFileString(
    path.join(directory, ".install-complete.json"),
    encodeJsonString({
      releaseId: asset.sha256,
      version: asset.version,
      executable: asset.executable,
      harness: asset.harness,
    }),
  );
  if (active) {
    yield* fs.writeFileString(
      path.join(managedDirectory, "active.json"),
      encodeJsonString({ releaseId: asset.sha256 }),
    );
  }
});

interface HarnessOptions {
  readonly baseDir?: string;
  readonly asset?: AntigravityReleaseAsset | null;
  readonly archive?: Buffer;
  readonly body?: Stream.Stream<Uint8Array> | undefined;
  readonly contentLength?: number;
  readonly contentEncoding?: string;
  readonly download?: (
    request: HttpClientRequest.HttpClientRequest,
  ) => HttpClientResponse.HttpClientResponse;
  readonly platform?: NodeJS.Platform;
  readonly arch?: NodeJS.Architecture; // SCIENT-FORK
  readonly path?: string;
  readonly previous?: boolean;
  readonly fileSystem?: FileSystem.FileSystem;
  readonly spawner?: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly useDefaultValidation?: boolean;
  readonly validate?: AntigravityInstallation.AntigravityInstallationOptions["validate"];
  readonly manifest?: Effect.Effect<ModelManifest.ModelManifestData>;
  readonly native?: boolean;
  readonly nativeVersion?: string;
  readonly nativeManifest?: (manifest: { version: string; url: string; sha512: string }) => unknown;
  readonly beforeManifest?: Effect.Effect<void>;
  readonly updateChecksEnabled?: Effect.Effect<boolean>;
}

const makeHarness = Effect.fn("test.makeAntigravityInstallation")(function* (
  options: HarnessOptions = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const baseDir =
    options.baseDir ?? (yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-test-" }));
  const platform = options.platform ?? hostPlatform;
  const arch = options.arch ?? "x64"; // SCIENT-FORK
  const archive = options.archive ?? completeArchive;
  const asset =
    options.asset === undefined ? yield* releaseAsset(archive, platform) : options.asset;
  const managedDirectory = path.join(baseDir, "tools", "antigravity-acp", `${platform}-${arch}`);
  if (options.baseDir === undefined && HostProcess.Platform.defaultValue() !== "win32") {
    const versionsDir = path.join(managedDirectory, "versions");
    yield* Effect.addFinalizer(() =>
      fs.readDirectory(versionsDir).pipe(
        Effect.flatMap((entries) =>
          Effect.forEach(entries, (entry) =>
            fs.chmod(path.join(versionsDir, entry), 0o700).pipe(Effect.ignore),
          ),
        ),
        Effect.ignore,
      ),
    );
  }
  if (options.previous) {
    yield* writeRelease(managedDirectory, {
      ...(yield* releaseAsset(archive, platform)),
      sha256: previousReleaseId,
      version: previousVersion,
    });
  }
  const stagingReleased = yield* Deferred.make<void>();
  const requests: string[] = [];
  const validations: Array<{
    executable: AntigravityInstallation.AntigravityExecutable;
    version: string;
  }> = [];
  const installationFs = options.fileSystem ?? fs;
  const trackedFs = FileSystem.FileSystem.of({
    ...installationFs,
    // Windows staging uses explicit scoped removal so it can retry executable locks.
    remove: (directory, settings) =>
      installationFs
        .remove(directory, settings)
        .pipe(
          Effect.tap(() =>
            path.basename(directory).startsWith(".install-")
              ? Deferred.succeed(stagingReleased, undefined)
              : Effect.void,
          ),
        ),
    makeTempDirectoryScoped: (settings) =>
      settings?.prefix === ".install-"
        ? Effect.acquireRelease(installationFs.makeTempDirectory(settings), (directory) =>
            fs
              .remove(directory, { recursive: true, force: true })
              .pipe(Effect.orDie, Effect.andThen(Deferred.succeed(stagingReleased, undefined))),
          )
        : installationFs.makeTempDirectoryScoped(settings),
  });
  const installation = yield* AntigravityInstallation.makeAntigravityInstallation({
    baseDir,
    ...(options.native ? {} : { releaseAsset: asset }),
    ...(options.updateChecksEnabled === undefined
      ? {}
      : { updateChecksEnabled: options.updateChecksEnabled }),
    ...(options.useDefaultValidation
      ? {}
      : {
          validate: (executable: AntigravityInstallation.AntigravityExecutable, version: string) =>
            Effect.sync(() => validations.push({ executable, version })).pipe(
              Effect.andThen(options.validate?.(executable, version) ?? Effect.void),
            ),
        }),
  }).pipe(
    options.spawner
      ? Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, options.spawner)
      : (effect) => effect,
    Effect.provideService(FileSystem.FileSystem, trackedFs),
    Effect.provideService(HostProcess.Platform, platform),
    Effect.provideService(HostProcess.Architecture, arch),
    Effect.provideService(HostProcess.Environment, { PATH: options.path ?? "" }),
    Effect.provideService(ModelManifest.ModelManifest, {
      current: options.manifest ?? Effect.succeed(ModelManifest.BUNDLED_MODEL_MANIFEST),
      refresh: Effect.succeed(ModelManifest.BUNDLED_MODEL_MANIFEST),
      forceRefresh: Effect.succeed(ModelManifest.BUNDLED_MODEL_MANIFEST),
      refreshOnDemand: Effect.succeed(ModelManifest.BUNDLED_MODEL_MANIFEST),
      refreshInBackground: Effect.void,
    }),
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.suspend(() => {
          requests.push(request.url);
          if (request.url.includes("/manifests/")) {
            return Effect.gen(function* () {
              yield* options.beforeManifest ?? Effect.void;
              const version = options.nativeVersion ?? "1.5.7";
              const folder = platform === "win32" ? "windows-x64" : "linux-x64";
              const manifest = {
                version,
                url: `https://storage.googleapis.com/antigravity-public/antigravity-cli/${version}-123/${folder}/cli_${platform === "win32" ? "windows_x64.exe" : "linux_x64.tar.gz"}`,
                sha512: Hex.encode(yield* digest.digest(Digest.sha512, archive).pipe(Effect.orDie)),
              };
              return HttpClientResponse.fromWeb(
                request,
                new Response(JSON.stringify(options.nativeManifest?.(manifest) ?? manifest)),
              );
            });
          }
          if (options.download) return Effect.succeed(options.download(request));
          const response = HttpClientResponse.fromWeb(
            request,
            new Response(null, {
              headers: {
                ...(options.contentLength === undefined
                  ? {}
                  : { "content-length": String(options.contentLength) }),
                ...(options.contentEncoding === undefined
                  ? {}
                  : { "content-encoding": options.contentEncoding }),
              },
            }),
          );
          return Effect.succeed(
            Object.defineProperty(response, "stream", {
              value:
                options.body ??
                Stream.make(
                  archive.subarray(0, 31),
                  archive.subarray(31, 149),
                  archive.subarray(149),
                ),
            }),
          );
        }),
      ),
    ),
  );
  return { installation, fs, path, baseDir, requests, validations, stagingReleased };
});

const terminalState = (installation: AntigravityInstallation.AntigravityInstallation["Service"]) =>
  installation.changes.pipe(
    Stream.filter((state) => ["succeeded", "failed", "cancelled"].includes(state.phase)),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );

const expectPreviousRelease = Effect.fn("test.expectPreviousAntigravityRelease")(function* (
  installation: AntigravityInstallation.AntigravityInstallation["Service"],
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const resolved = yield* installation.resolve();
  expect(resolved.version).toBe(previousVersion);
  expect(resolved.managedVersionDirectory).toBe(
    path.join(installation.managedDirectory, "versions", previousReleaseId),
  );
  expect(yield* fs.readFileString(resolved.executablePath)).toBe(serverContents);
  expect(yield* fs.readFileString(resolved.harnessPath!)).toBe(harnessContents);
  expect((yield* installation.state).installedVersion).toBe(previousVersion);
});

// Node error codes behind each tag Effect reports for a locked Windows removal.
const cleanupErrorCodes = {
  Unknown: "EPERM",
  PermissionDenied: "EACCES",
  Busy: "EBUSY",
} as const;

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("Antigravity installation", (it) => {
  // SCIENT-FORK:START — Scient installs the paired ACP server and harness from its registry, so it records revisions, repairs damaged generations and migrates paired installs to the agy CLI.
  it.effect("records a newer registry revision without downloading the same archive again", () =>
    Effect.gen(function* () {
      const asset = { ...(yield* releaseAsset()), registryVersion: "1.0.0" };
      const h = yield* makeHarness({ asset });
      yield* h.installation.start;
      expect((yield* terminalState(h.installation)).phase).toBe("succeeded");
      expect((yield* h.installation.resolve()).registryVersion).toBe("1.0.0");
      yield* h.installation.startRelease({ ...asset, registryVersion: "1.1.0" });
      expect((yield* terminalState(h.installation)).phase).toBe("succeeded");
      expect((yield* h.installation.resolve()).registryVersion).toBe("1.1.0");
      expect(h.requests).toHaveLength(1);
      const rejected = yield* h.installation.startRelease(asset).pipe(Effect.flip);
      expect(rejected.message).toContain("newer Antigravity runtime is already installed");
      expect((yield* h.installation.resolve()).registryVersion).toBe("1.1.0");
      expect(h.requests).toHaveLength(1);
    }),
  );

  // SCIENT-FORK: Scient's catalog moves a paired install to the agy CLI, never back.
  it.effect(
    "switches a paired install to the agy CLI while its running session keeps its copy",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const digest = yield* Digest.Digest;
        const paired = { ...(yield* releaseAsset()), registryVersion: "1.5.2" };
        const first = yield* makeHarness({ asset: paired });
        yield* first.installation.startRelease(paired);
        expect((yield* terminalState(first.installation)).phase).toBe("succeeded");
        yield* Deferred.await(first.stagingReleased);

        const second = yield* makeHarness({
          baseDir: first.baseDir,
          asset: paired,
          archive: nativeCliArchive,
        });
        const scope = yield* Scope.make();
        const session = yield* second.installation.acquire().pipe(Scope.provide(scope));
        expect(session.harnessPath).not.toBeNull();
        const cli = {
          version: "1.5.14",
          url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.14-1/linux-x64/cli_linux_x64.tar.gz",
          sha512: Hex.encode(
            yield* digest.digest(Digest.sha512, nativeCliArchive).pipe(Effect.orDie),
          ),
          executable: { name: hostPlatform === "win32" ? "agy.exe" : "antigravity" },
          format: hostPlatform === "win32" ? ("executable" as const) : ("tar.gz" as const),
        };
        yield* second.installation.startRelease(cli);
        expect(yield* terminalState(second.installation)).toMatchObject({
          phase: "succeeded",
          installedVersion: "1.5.14",
        });
        yield* Deferred.await(second.stagingReleased);
        expect(yield* second.installation.resolve()).toMatchObject({
          harnessPath: null,
          version: "1.5.14",
          source: "managed",
        });
        expect(yield* fs.exists(session.executablePath)).toBe(true);
        yield* Scope.close(scope, Exit.void);

        const refused = yield* second.installation.startRelease(paired).pipe(Effect.flip);
        expect(refused.message).toContain("newer Antigravity runtime is already installed");
        expect((yield* second.installation.resolve()).harnessPath).toBeNull();
      }),
  );

  it.effect("does not join a different immutable artifact with the same version label", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const asset = yield* releaseAsset();
      const h = yield* makeHarness({
        asset,
        validate: () =>
          Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
      });
      const started = yield* h.installation.start;
      yield* Deferred.await(entered);
      expect((yield* h.installation.startRelease(asset)).operationId).toBe(started.operationId);
      const refused = yield* h.installation
        .startRelease({ ...asset, sha256: "2".repeat(64) })
        .pipe(Effect.flip);
      expect(refused.detail).toContain("Another Antigravity release");
      yield* Deferred.succeed(release, undefined);
      expect((yield* terminalState(h.installation)).phase).toBe("succeeded");
      expect(h.requests).toHaveLength(1);
    }),
  );

  it.effect("repairs only a damaged pinned generation after its replacement verifies", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const h = yield* makeHarness({
        validate: () =>
          Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
      });
      const asset = yield* releaseAsset();
      yield* writeRelease(h.installation.managedDirectory, asset);
      const directory = h.path.join(h.installation.managedDirectory, "versions", asset.sha256);
      const harness = h.path.join(directory, asset.harness.name);
      yield* h.fs.writeFileString(harness, "damaged");
      yield* h.installation.start;
      yield* Deferred.await(entered);
      expect(yield* h.fs.readFileString(harness)).toBe("damaged");
      yield* Deferred.succeed(release, undefined);
      expect((yield* terminalState(h.installation)).phase).toBe("succeeded");
      yield* Deferred.await(h.stagingReleased);
      expect(yield* h.fs.readFileString(harness)).toBe(harnessContents);
      expect((yield* h.installation.resolve()).version).toBe(asset.version);
      expect(yield* h.fs.readDirectory(h.path.dirname(directory))).toEqual([asset.sha256]);
    }),
  );

  it.effect.each(["download", "verification"] as const)(
    "preserves a damaged generation when repair %s fails",
    (stage) =>
      Effect.gen(function* () {
        const h = yield* makeHarness(
          stage === "download"
            ? { body: Stream.make(new Uint8Array([0])) }
            : {
                validate: () =>
                  Effect.fail(
                    new AntigravityInstallationError({
                      operation: "verify",
                      detail: "Fixture validation failed",
                    }),
                  ),
              },
        );
        const asset = yield* releaseAsset();
        yield* writeRelease(h.installation.managedDirectory, asset);
        const harness = h.path.join(
          h.installation.managedDirectory,
          "versions",
          asset.sha256,
          asset.harness.name,
        );
        const activePath = h.path.join(h.installation.managedDirectory, "active.json");
        const active = yield* h.fs.readFileString(activePath);
        yield* h.fs.writeFileString(harness, "damaged");
        yield* h.installation.start;
        expect((yield* terminalState(h.installation)).phase).toBe("failed");
        yield* Deferred.await(h.stagingReleased);
        expect(yield* h.fs.readFileString(harness)).toBe("damaged");
        expect(yield* h.fs.readFileString(activePath)).toBe(active);
      }),
  );

  it.effect("restores the prior generation when publishing a repaired copy fails", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const h = yield* makeHarness({
        fileSystem: FileSystem.FileSystem.of({
          ...fs,
          rename: (source, destination) =>
            source.includes(".install-") && source.endsWith("runtime")
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag: "PermissionDenied",
                    module: "FileSystem",
                    method: "rename",
                    description: "fixture locked destination",
                  }),
                )
              : fs.rename(source, destination),
        }),
      });
      const asset = yield* releaseAsset();
      yield* writeRelease(h.installation.managedDirectory, asset);
      const versions = h.path.join(h.installation.managedDirectory, "versions");
      const harness = h.path.join(versions, asset.sha256, asset.harness.name);
      yield* h.fs.writeFileString(harness, "damaged");
      yield* h.installation.start;
      const result = yield* terminalState(h.installation);
      expect(result.phase).toBe("failed");
      expect(result.message).toContain("previous copy was restored");
      yield* Deferred.await(h.stagingReleased);
      expect(yield* h.fs.readFileString(harness)).toBe("damaged");
      expect(yield* h.fs.readDirectory(versions)).toEqual([asset.sha256]);
    }),
  );

  it.effect("does not replace an in-use generation during repair", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({
        validate: (executable) =>
          executable.executablePath.includes(".install-")
            ? Effect.void
            : Effect.fail(
                new AntigravityInstallationError({
                  operation: "verify",
                  detail: "Fixture existing runtime failed startup",
                }),
              ),
      });
      yield* writeRelease(h.installation.managedDirectory, yield* releaseAsset());
      const leaseScope = yield* Scope.make();
      const leased = yield* h.installation
        .acquire()
        .pipe(Effect.provideService(Scope.Scope, leaseScope));
      yield* h.installation.start;
      const result = yield* terminalState(h.installation);
      expect(result.phase).toBe("failed");
      expect(result.message).toContain("Stop Antigravity sessions");
      yield* Deferred.await(h.stagingReleased);
      // An installed release always has its harness; only a custom `agy` CLI has none.
      expect(leased.harnessPath).not.toBeNull();
      expect(yield* h.fs.readFileString(leased.harnessPath ?? "")).toBe(harnessContents);
      yield* Scope.close(leaseScope, Exit.void);
    }),
  );

  it.effect.each([...new Set(["win32", hostPlatform])] as NodeJS.Platform[])(
    "migrates the legacy managed runtime to the native CLI on %s and retains the old release",
    (platform) =>
      Effect.gen(function* () {
        const archive =
          platform === "win32"
            ? Buffer.from(serverContents)
            : Buffer.from(
                "H4sIAAAAAAACE+3RMQ7CQAwEQNe8Ik8wgYj3XIFQCiiOCxK/56CJRA9CYqZZrxsXLpc2n2q5ze0en5LdYZpe2b1n5rhf5+d+m+MuY8j4guXaSu3n4z+V9f9DXXo5HzcBAAAAAAAAAADAz3sA56lbdQAoAAA=",
                "base64",
              );
        const { installation, validations, requests, fs, baseDir, stagingReleased } =
          yield* makeHarness({ native: true, archive, platform, previous: true });
        yield* installation.start;
        expect(yield* terminalState(installation)).toMatchObject({
          phase: "succeeded",
          installedVersion: "1.5.7",
        });
        yield* Deferred.await(stagingReleased);
        const resolved = yield* installation.resolve();
        expect(resolved).toMatchObject({ source: "managed", version: "1.5.7", harnessPath: null });
        expect(validations[0]?.executable.harnessPath).toBeNull();
        expect(yield* fs.readFileString(resolved.executablePath)).toBe(serverContents);
        expect(requests.some((url) => url.includes("/manifests/"))).toBe(true);
        const restarted = yield* makeHarness({
          baseDir,
          native: true,
          archive,
          platform,
          nativeVersion: "1.5.6",
        });
        expect(yield* restarted.installation.start).toMatchObject({
          phase: "verifying",
          message: "Checking the installed runtime.",
        });
        expect(yield* terminalState(restarted.installation)).toMatchObject({
          phase: "succeeded",
          installedVersion: "1.5.7",
        });
        expect(restarted.requests.filter((url) => url.includes("storage.googleapis.com"))).toEqual(
          [],
        );
        expect((yield* restarted.installation.resolve()).executablePath).toBe(
          resolved.executablePath,
        );
      }),
  );
  // SCIENT-FORK:END

  // These tar fixtures exercise the POSIX extraction path; Windows downloads one executable.
  it.effect.skipIf(hostPlatform === "win32")(
    "rejects unsafe native tar members before activation",
    () =>
      Effect.gen(function* () {
        for (const archive of [
          "H4sIAAAAAAACE+3OMQqDQBAFUI/iCYxZJPdZMIRtFHQN5PYOKbW2EN5j4P9iYCZPtXyW/C3111ylD69h+Gc45rk/U4r1NnXdI2be6lrG90XPbWvNS5xvAAAAAAAAAAAA4D523kNDtgAoAAA=",
          "H4sIAAAAAAACE+3RMQ7CMBAEQNe8Ii8IBhzxHhcIpYDCcSLxewwNiJ4IiZlmb6+54vp+m691PJe8jPUWviI2x2F4ZvOZMe7Ta37sdzGlQ+hiWME81Vza+fCf3p7flbmVy2kTAAAAAAAAAAAA+Hl3jhn2/wAoAAA=",
          "H4sIAAAAAAACE+3TPQrCQBAG0K09RY4wRoPn2UJCClOsG8Hbu6YJ2CtI3mvmp5li+PJcp7Hkx1Sf6VuiuQzDWpvPGtGft/69P0Z/itRF+oHlXnNp59M+5e3/XVnacLseEnv8v/zLv/wDAAAAAAAAAPyZF/c+VksAKAAA",
        ]) {
          const { installation, validations } = yield* makeHarness({
            native: true,
            archive: Buffer.from(archive, "base64"),
            platform: "linux",
            previous: true,
          });
          yield* installation.start;
          expect((yield* terminalState(installation)).phase).toBe("failed");
          expect(validations).toEqual([]);
          yield* expectPreviousRelease(installation);
        }
      }),
  );

  it.effect.each([true, false])(
    "respects background update checks (%s) while allowing explicit installation",
    (enabled) =>
      Effect.gen(function* () {
        const { installation, requests } = yield* makeHarness({
          native: true,
          archive: Buffer.from(serverContents),
          platform: "win32",
          updateChecksEnabled: Effect.succeed(enabled),
        });
        yield* installation.checkForUpdate;
        if (enabled) {
          yield* installation.changes.pipe(
            Stream.filter((value) => value.version === "1.5.7"),
            Stream.runHead,
          );
          yield* installation.state;
          expect(requests).toHaveLength(1);
          yield* installation.checkForUpdate;
          expect(requests).toHaveLength(1);
          yield* installation.invalidateUpdateCheck;
          yield* installation.checkForUpdate;
          expect(requests).toHaveLength(2);
        } else {
          yield* installation.changes.pipe(Stream.runHead);
          expect(requests).toEqual([]);
        }
        yield* installation.start;
        expect((yield* terminalState(installation)).phase).toBe("succeeded");
      }),
  );

  it.effect(
    "offers no removal when the managed directory holds only an empty versions folder",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-test-" });
        yield* fs.makeDirectory(
          path.join(baseDir, "tools", "antigravity-acp", `${hostPlatform}-x64`, "versions"),
          { recursive: true },
        );
        const { installation } = yield* makeHarness({ baseDir });
        expect((yield* installation.state).canRemove).toBe(false);
      }),
  );

  it.effect.skipIf(hostPlatform === "win32" || process.getuid?.() === 0)(
    "still offers removal when a nonempty versions folder cannot be listed",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-test-" });
        const versionsDir = path.join(
          baseDir,
          "tools",
          "antigravity-acp",
          `${hostPlatform}-x64`,
          "versions",
        );
        yield* fs.makeDirectory(path.join(versionsDir, ".install-partial"), { recursive: true });
        yield* fs.chmod(versionsDir, 0o300);
        yield* Effect.addFinalizer(() => fs.chmod(versionsDir, 0o700).pipe(Effect.ignore));
        const { installation } = yield* makeHarness({ baseDir });
        expect((yield* installation.state).canRemove).toBe(true);
      }),
  );

  it.effect("keeps withdrawn native releases from activating or launching", () =>
    Effect.gen(function* () {
      let withdrawn = false;
      const manifest = Effect.sync(() =>
        withdrawn
          ? ({
              ...ModelManifest.BUNDLED_MODEL_MANIFEST,
              compatibility: [
                {
                  driver: "antigravity",
                  t3CodeRange: ">=0.0.42",
                  ranges: [{ range: ">=1.5.7", status: "broken" }],
                },
              ],
            } satisfies ModelManifest.ModelManifestData)
          : ModelManifest.BUNDLED_MODEL_MANIFEST,
      );
      const first = yield* makeHarness({
        native: true,
        archive: Buffer.from(serverContents),
        platform: "win32",
        previous: true,
        manifest,
        validate: () =>
          Effect.sync(() => {
            withdrawn = true;
          }),
      });
      const beforeFailed = yield* first.installation.state;
      yield* first.installation.start;
      expect(yield* terminalState(first.installation)).toMatchObject({
        phase: "failed",
        source: beforeFailed.source,
        installedVersion: beforeFailed.installedVersion,
        executablePath: beforeFailed.executablePath,
        // The withdrawn release is no longer offered once its install fails.
        version: beforeFailed.installedVersion,
      });
      yield* expectPreviousRelease(first.installation);
      withdrawn = false;
      const retry = yield* makeHarness({
        baseDir: first.baseDir,
        native: true,
        archive: Buffer.from(serverContents),
        platform: "win32",
        manifest,
      });
      yield* retry.installation.start;
      expect((yield* terminalState(retry.installation)).phase).toBe("succeeded");
      withdrawn = true;
      expect(yield* retry.installation.fetchChannelVersion).toBe("1.5.7");
      expect(yield* retry.installation.latestVersion).toBeNull();
      expect((yield* retry.installation.state).version).toBeNull();
      expect(yield* retry.installation.resolve().pipe(Effect.flip)).toMatchObject({
        operation: "resolve",
      });
      expect(yield* retry.installation.start.pipe(Effect.flip)).toMatchObject({
        operation: "start",
      });
      const recovery = yield* makeHarness({
        baseDir: first.baseDir,
        native: true,
        nativeVersion: "1.5.6",
        archive: Buffer.from("recovery runtime"),
        platform: "win32",
        manifest,
      });
      yield* recovery.installation.checkForUpdate;
      expect(yield* recovery.installation.state).toMatchObject({
        installedVersion: "1.5.7",
        version: "1.5.6",
      });
      yield* recovery.installation.start;
      expect(yield* terminalState(recovery.installation)).toMatchObject({
        phase: "succeeded",
        installedVersion: "1.5.6",
      });
    }),
  );

  it.effect("syncs managed state when active.json changes outside the process", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const asset = yield* releaseAsset();
      const { installation } = yield* makeHarness({
        previous: true,
        asset: { ...asset, version: previousVersion },
      });
      expect(yield* installation.state).toMatchObject({
        source: "managed",
        installedVersion: previousVersion,
        version: previousVersion,
        canRemove: true,
      });
      const nextReleaseId = "3".repeat(64);
      // SCIENT-FORK:START — Scient's fixture versions are not semver, so these order around
      // `fixture-old` as text; its releases are written from a paired-runtime asset.
      const nextVersion = "fixture-recent";
      const olderVersion = "fixture-early";
      yield* writeRelease(installation.managedDirectory, {
        ...asset,
        sha256: nextReleaseId,
        version: nextVersion,
      });
      // SCIENT-FORK:END
      const nextExecutablePath = path.join(
        installation.managedDirectory,
        "versions",
        nextReleaseId,
        executableName,
      );
      // An update check reads active.json and raises the offered version to the newer install.
      yield* installation.checkForUpdate;
      expect(yield* installation.state).toMatchObject({
        source: "managed",
        installedVersion: nextVersion,
        executablePath: nextExecutablePath,
        version: nextVersion,
        canRemove: true,
      });
      const resolved = yield* installation.resolve();
      expect(resolved).toMatchObject({
        source: "managed",
        version: nextVersion,
        executablePath: nextExecutablePath,
      });
      // An older active release is reported as installed while the eligible release stays offered.
      const olderReleaseId = "4".repeat(64);
      // SCIENT-FORK:START — Scient's releases are written from a paired-runtime asset.
      yield* writeRelease(installation.managedDirectory, {
        ...asset,
        sha256: olderReleaseId,
        version: olderVersion,
      });
      const older = yield* installation.resolve();
      expect(older.version).toBe(olderVersion);
      expect(yield* installation.state).toMatchObject({
        source: "managed",
        installedVersion: olderVersion,
        // SCIENT-FORK:END
        executablePath: older.executablePath,
        version: previousVersion,
        canRemove: true,
      });
      // Removing the active pointer externally clears the installed state but keeps removal
      // available while the versions directory still holds runtimes.
      yield* fs.remove(path.join(installation.managedDirectory, "active.json"), { force: true });
      expect(yield* installation.resolve().pipe(Effect.option)).toEqual(Option.none());
      expect(yield* installation.state).toMatchObject({
        source: null,
        installedVersion: null,
        executablePath: null,
        version: previousVersion,
        canRemove: true,
      });
      const versionsDirectory = path.join(installation.managedDirectory, "versions");
      for (const entry of yield* fs.readDirectory(versionsDirectory)) {
        yield* fs.chmod(path.join(versionsDirectory, entry), 0o700);
      }
      yield* fs.remove(installation.managedDirectory, { recursive: true, force: true });
      expect(yield* installation.resolve().pipe(Effect.option)).toEqual(Option.none());
      expect(yield* installation.state).toMatchObject({
        source: null,
        installedVersion: null,
        executablePath: null,
        version: previousVersion,
        canRemove: false,
      });
    }),
  );

  it.effect("discovers subsequent native releases from Google's CLI channel", () =>
    Effect.gen(function* () {
      const first = yield* makeHarness({
        native: true,
        archive: Buffer.from(serverContents),
        platform: "win32",
      });
      yield* first.installation.start;
      expect((yield* terminalState(first.installation)).phase).toBe("succeeded");
      const initialPath = (yield* first.installation.resolve()).executablePath;
      const next = yield* makeHarness({
        baseDir: first.baseDir,
        native: true,
        nativeVersion: "1.5.8",
        archive: Buffer.from("next runtime"),
        platform: "win32",
      });
      yield* next.installation.start;
      expect(yield* terminalState(next.installation)).toMatchObject({
        phase: "succeeded",
        installedVersion: "1.5.8",
      });
      const nextPath = (yield* next.installation.resolve()).executablePath;
      expect(nextPath).not.toBe(initialPath);
      const republished = yield* makeHarness({
        baseDir: first.baseDir,
        native: true,
        nativeVersion: "1.5.8",
        archive: Buffer.from("republished runtime"),
        platform: "win32",
      });
      yield* republished.installation.start;
      expect((yield* terminalState(republished.installation)).phase).toBe("succeeded");
      expect((yield* republished.installation.resolve()).executablePath).not.toBe(nextPath);
      const offline = yield* makeHarness({
        baseDir: first.baseDir,
        native: true,
        nativeManifest: () => ({}),
        archive: Buffer.from("unused"),
        platform: "win32",
      });
      yield* offline.installation.start;
      expect(yield* terminalState(offline.installation)).toMatchObject({
        phase: "succeeded",
        installedVersion: "1.5.8",
      });
      expect(offline.requests.filter((url) => url.includes("storage.googleapis.com"))).toEqual([]);
    }),
  );

  it.effect.each([
    {
      name: "invalid checksum",
      change: (manifest: { version: string; url: string; sha512: string }) => ({
        ...manifest,
        sha512: "0".repeat(128),
      }),
    },
    {
      name: "foreign download",
      change: (manifest: { version: string; url: string; sha512: string }) => ({
        ...manifest,
        url: "https://example.com/agy.exe",
      }),
    },
  ])("rejects a native $name and preserves the previous release", ({ change }) =>
    Effect.gen(function* () {
      const { installation, validations } = yield* makeHarness({
        native: true,
        nativeManifest: change,
        archive: Buffer.from(serverContents),
        platform: "win32",
        previous: true,
      });
      const result = yield* Effect.result(installation.start);
      if (result._tag === "Success")
        expect((yield* terminalState(installation)).phase).toBe("failed");
      expect(validations).toEqual([]);
      yield* expectPreviousRelease(installation);
    }),
  );

  // SCIENT-FORK:START — Scient's archive carries the server and its harness; both are verified before activation.
  it.effect("verifies both files before activating a streamed download", () =>
    Effect.gen(function* () {
      const enteredValidation = yield* Deferred.make<void>();
      const finishValidation = yield* Deferred.make<void>();
      const { installation, fs, path, validations, requests, stagingReleased } = yield* makeHarness(
        {
          previous: true,
          validate: () =>
            Deferred.succeed(enteredValidation, undefined).pipe(
              Effect.andThen(Deferred.await(finishValidation)),
            ),
        },
      );
      const initial = yield* installation.changes.pipe(
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
      expect(initial).toMatchObject({ phase: "idle", installedVersion: previousVersion });
      const started = yield* installation.start;
      expect(started).toMatchObject({ phase: "downloading", downloadedBytes: 0 });
      yield* Deferred.await(enteredValidation);
      yield* expectPreviousRelease(installation);
      const validation = validations[0];
      expect(validation?.version).toBe("fixture-new");
      if (!validation) return yield* Effect.die("Expected runtime validation.");
      expect(yield* fs.readFileString(validation.executable.executablePath)).toBe(serverContents);
      expect(yield* fs.readFileString(validation.executable.harnessPath!)).toBe(harnessContents);

      yield* Deferred.succeed(finishValidation, undefined);
      expect(yield* terminalState(installation)).toMatchObject({
        phase: "succeeded",
        operationId: started.operationId,
        downloadedBytes: completeArchive.byteLength,
        installedVersion: "fixture-new",
      });
      yield* Deferred.await(stagingReleased);
      const selected = yield* installation.resolve();
      expect(selected).toMatchObject({ source: "managed", version: "fixture-new" });
      expect(path.dirname(selected.harnessPath!)).toBe(path.dirname(selected.executablePath));
      expect(yield* fs.readFileString(selected.executablePath)).toBe(serverContents);
      expect(yield* fs.readFileString(selected.harnessPath!)).toBe(harnessContents);
      expect(yield* fs.readDirectory(path.join(installation.managedDirectory, "versions"))).toEqual(
        [(yield* releaseAsset()).sha256],
      );
      expect(requests).toEqual([(yield* releaseAsset()).url]);
    }),
  );
  // SCIENT-FORK:END

  // SCIENT-FORK:START — Scient validates a paired runtime with an ACP initialize before activating it.
  it.effect.each(
    [
      {
        name: "the expected release with protocol 1",
        protocolVersion: 1,
        agentName: "antigravity-acp",
        version: "fixture-new",
        valid: true,
      },
      {
        name: "an unsupported protocol version",
        protocolVersion: 3,
        agentName: "antigravity-acp",
        version: "fixture-new",
        valid: false,
      },
      { name: "a different agent", agentName: "other-agent", version: "fixture-new", valid: false },
      {
        name: "a different version",
        agentName: "antigravity-acp",
        version: "other-version",
        valid: false,
      },
      {
        name: "the Windows ARM release with locked child processes",
        platform: "win32" as const,
        arch: "arm64" as const,
        agentName: "antigravity-acp",
        version: "fixture-new",
        valid: true,
      },
      {
        name: "a cancelled Windows ARM verification with locked child processes",
        platform: "win32" as const,
        arch: "arm64" as const,
        agentName: "antigravity-acp",
        version: "fixture-new",
        cancel: true,
        valid: false,
      },
      {
        name: "a Windows ARM verification that runs out of time with locked child processes",
        platform: "win32" as const,
        arch: "arm64" as const,
        agentName: "antigravity-acp",
        version: "fixture-new",
        timeout: true,
        valid: false,
      },
    ].flatMap((testCase) => {
      const cleanupErrorTags =
        testCase.platform === "win32"
          ? (["Unknown", "PermissionDenied", "Busy"] as const)
          : (["Unknown"] as const);
      return cleanupErrorTags.map((cleanupErrorTag) => ({
        ...testCase,
        cleanupErrorTag,
        name: `${cleanupErrorTag}: ${testCase.name}`,
      }));
    }),
  )("validates $name with initialize only and removes the disposable profile", (testCase) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const platform = testCase.platform ?? hostPlatform;
      const encoder = new TextEncoder();
      const decodeRequest = Schema.decodeUnknownEffect(
        Schema.fromJsonString(
          Schema.Struct({
            id: Schema.Union([Schema.String, Schema.Number]),
            method: Schema.String,
          }),
        ),
      );
      const methods: string[] = [];
      const profiles = new Set<string>();
      const cleanupRetryStarted = yield* Deferred.make<void>();
      const initializationStarted = yield* Deferred.make<void>();
      let childProcessesRunning = false;
      let profileRemovalAttempts = 0;
      let closedRuntimes = 0;
      const taskkillCommands: ReadonlyArray<string>[] = [];
      let stopNative: Effect.Effect<void> = Effect.void;
      const spawner = ChildProcessSpawner.make(
        Effect.fn("test.spawnAntigravityValidator")(function* (command) {
          if (command._tag !== "StandardCommand") {
            return yield* Effect.die("Expected one validation process.");
          }
          if (command.command.endsWith(String.raw`\System32\taskkill.exe`)) {
            taskkillCommands.push(command.args.map(String));
            // The validator tree is stopped here, before its pipes close.
            childProcessesRunning = false;
            yield* stopNative;
            return ChildProcessSpawner.makeHandle({
              pid: ChildProcessSpawner.ProcessId(2_000_000_001),
              exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
              exitStatus: Effect.map(Effect.succeed(ChildProcessSpawner.ExitCode(0)), (code) => ({
                _tag: "Exited" as const,
                code,
              })),
              isRunning: Effect.succeed(false),
              kill: () => Effect.void,
              unref: Effect.succeed(Effect.void),
              stdin: Sink.drain,
              stdout: Stream.empty,
              stderr: Stream.empty,
              all: Stream.empty,
              getInputFd: () => Sink.drain,
              getOutputFd: () => Stream.empty,
            });
          }
          const profile = command.options.env?.GEMINI_HOME?.toString();
          if (!profile) return yield* Effect.die("Expected a disposable validation profile.");
          profiles.add(profile);
          const helper = command.args[0] === "-e";
          if (!helper) childProcessesRunning = true;
          const output = yield* Queue.unbounded<Uint8Array>();
          const exited = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
          const terminate = Deferred.succeed(exited, ChildProcessSpawner.ExitCode(0)).pipe(
            Effect.asVoid,
          );
          if (!helper) {
            // The real host decides, not the simulated platform: Windows owns the
            // tree with taskkill, and detaching there would show a console.
            expect(command.options.detached).toBe(hostPlatform !== "win32");
            stopNative = terminate;
          }
          yield* Effect.addFinalizer(() =>
            terminate.pipe(
              Effect.andThen(Queue.shutdown(output)),
              Effect.andThen(
                Effect.sync(() => {
                  if (!helper) closedRuntimes += 1;
                }),
              ),
            ),
          );
          return ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(helper ? 2_000_000_001 : 2_000_000_000),
            exitCode: helper
              ? Effect.succeed(ChildProcessSpawner.ExitCode(0))
              : Deferred.await(exited),
            exitStatus: Effect.map(
              helper ? Effect.succeed(ChildProcessSpawner.ExitCode(0)) : Deferred.await(exited),
              (code) => ({ _tag: "Exited" as const, code }),
            ),
            isRunning: Deferred.isDone(exited).pipe(Effect.map((done) => !done)),
            kill: () =>
              Effect.sync(() => {
                if (!helper) childProcessesRunning = false;
              }).pipe(Effect.andThen(terminate)),
            unref: Effect.succeed(Effect.void),
            stdin: Sink.forEach((bytes: Uint8Array) =>
              Effect.gen(function* () {
                const request = yield* decodeRequest(new TextDecoder().decode(bytes)).pipe(
                  Effect.orDie,
                );
                methods.push(request.method);
                if (testCase.cancel || testCase.timeout) {
                  yield* Deferred.succeed(initializationStarted, undefined);
                  return;
                }
                yield* Queue.offer(
                  output,
                  encoder.encode(
                    `${encodeJsonString({
                      jsonrpc: "2.0",
                      id: request.id,
                      ...(request.method === "initialize"
                        ? {
                            result: {
                              ...antigravityInitialize,
                              protocolVersion: testCase.protocolVersion ?? 2,
                              agentInfo: { name: testCase.agentName, version: testCase.version },
                            },
                          }
                        : {
                            error: {
                              code: -32601,
                              message: "Validation must not sign in or create sessions.",
                            },
                          }),
                    })}\n`,
                  ),
                );
              }),
            ),
            stdout: helper ? Stream.empty : Stream.fromQueue(output),
            stderr: helper
              ? Stream.make(
                  encoder.encode(
                    `${ANTIGRAVITY_AUTH_BROWSER_MARKER}${encodeJsonString(command.args.at(-1))}\n`,
                  ),
                )
              : Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          });
        }),
      );
      const { installation, stagingReleased } = yield* makeHarness({
        previous: true,
        useDefaultValidation: true,
        platform,
        ...(testCase.arch ? { arch: testCase.arch } : {}),
        archive:
          platform === "win32" ? Buffer.from(zipFixtures.windows, "base64") : completeArchive,
        fileSystem: FileSystem.FileSystem.of({
          ...fs,
          remove: (target, options) =>
            Effect.suspend(() => {
              if (platform === "win32" && profiles.has(target)) {
                profileRemovalAttempts += 1;
                expect(childProcessesRunning).toBe(false);
                // Even after the tree exits, Windows can briefly retain a DLL handle.
                if (profileRemovalAttempts === 1) {
                  return Deferred.succeed(cleanupRetryStarted, undefined).pipe(
                    Effect.andThen(
                      Effect.fail(
                        PlatformError.systemError({
                          _tag: testCase.cleanupErrorTag,
                          module: "FileSystem",
                          method: "remove",
                          description: "Unpacked DLL is in use",
                          // The installer filesystem retries by the host's error code.
                          cause: Object.assign(new Error("Unpacked DLL is in use"), {
                            code: cleanupErrorCodes[testCase.cleanupErrorTag],
                          }),
                        }),
                      ),
                    ),
                  );
                }
              }
              return fs.remove(target, options);
            }),
        }),
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
      const started = yield* installation.start;
      const cancellation = testCase.cancel
        ? yield* Deferred.await(initializationStarted).pipe(
            Effect.andThen(installation.cancel(started.operationId!)),
            Effect.forkChild,
          )
        : undefined;
      if (testCase.timeout) {
        yield* Deferred.await(initializationStarted);
        yield* TestClock.adjust("5 minutes");
      }
      if (platform === "win32") {
        yield* Effect.raceFirst(
          Deferred.await(cleanupRetryStarted).pipe(Effect.andThen(TestClock.adjust("100 millis"))),
          terminalState(installation),
        );
      }
      if (cancellation) yield* Fiber.join(cancellation);
      expect((yield* terminalState(installation)).phase).toBe(
        testCase.cancel ? "cancelled" : testCase.valid ? "succeeded" : "failed",
      );
      if (testCase.timeout) {
        expect((yield* terminalState(installation)).message).toBe(
          "Antigravity didn't finish starting within 5 minutes while Scient was checking it. Starting it can take a while on some computers. Try again.",
        );
      }
      yield* Deferred.await(stagingReleased);
      expect(methods).toEqual(["initialize"]);
      expect(closedRuntimes).toBe(1);
      expect(taskkillCommands).toEqual(
        platform === "win32" ? [["/PID", "2000000000", "/T", "/F"]] : [],
      );
      expect(profiles.size).toBe(1);
      if (platform === "win32") expect(profileRemovalAttempts).toBe(2);
      for (const profile of profiles) {
        expect(yield* fs.exists(profile)).toBe(false);
      }
      if (testCase.valid) {
        expect((yield* installation.resolve()).version).toBe("fixture-new");
      } else {
        yield* expectPreviousRelease(installation);
      }
    }),
  );
  // SCIENT-FORK:END

  // SCIENT-FORK:START — Scient's zip download can arrive compressed.
  it.effect("accepts an encoded Content-Length when the body is compressed", () =>
    Effect.gen(function* () {
      // dl.google.com reports the gzip-encoded size; byte and hash checks use the decoded stream.
      const { installation, validations } = yield* makeHarness({
        contentLength: completeArchive.byteLength - 1_000,
        contentEncoding: "gzip",
      });
      yield* installation.start;
      const state = yield* terminalState(installation);
      expect(state.phase).toBe("succeeded");
      expect(validations).toHaveLength(1);
    }),
  );
  // SCIENT-FORK:END

  it.effect("resumes a download after the connection drops mid-stream", () =>
    Effect.gen(function* () {
      const archive = completeArchive;
      const asset = yield* releaseAsset(archive);
      const dropAfter = 10;
      let attempts = 0;
      const { installation } = yield* makeHarness({
        archive,
        asset,
        previous: true,
        download: (request) => {
          attempts += 1;
          const range = /^bytes=(\d+)-$/u.exec(request.headers["range"] ?? "");
          const start = range ? Number(range[1]) : 0;
          const body = archive.subarray(start);
          const response = HttpClientResponse.fromWeb(
            request,
            new Response(null, {
              status: range ? 206 : 200,
              headers: {
                "accept-ranges": "bytes",
                etag: '"antigravity-test"',
                "content-length": String(body.byteLength),
                ...(range
                  ? {
                      "content-range": `bytes ${start}-${archive.byteLength - 1}/${archive.byteLength}`,
                    }
                  : {}),
              },
            }),
          );
          const stream =
            attempts === 1
              ? Stream.make(body.subarray(0, dropAfter)).pipe(
                  Stream.concat(
                    Stream.fail(
                      new HttpClientError.HttpClientError({
                        reason: new HttpClientError.DecodeError({
                          request,
                          response,
                          cause: new TypeError("terminated"),
                        }),
                      }),
                    ),
                  ),
                )
              : Stream.make(body);
          return Object.defineProperty(response, "stream", { value: stream });
        },
      });
      yield* installation.start;
      expect(yield* terminalState(installation)).toMatchObject({ phase: "succeeded" });
      // SCIENT-FORK: Scient's pinned release fixture carries its own version.
      expect((yield* installation.resolve()).version).toBe(asset.version);
    }),
  );

  it.effect.each([
    { name: "checksum mismatch", completeAsset: { sha256: "2".repeat(64) } },
    { name: "wrong Content-Length", contentLength: completeArchive.byteLength + 1 },
    { name: "missing harness", archive: Buffer.from(zipFixtures.missingHarness, "base64") },
    { name: "duplicate executable", archive: Buffer.from(zipFixtures.duplicate, "base64") },
    { name: "path traversal", archive: Buffer.from(zipFixtures.traversal, "base64") },
    { name: "symbolic link", archive: Buffer.from(zipFixtures.symlink, "base64") },
    { name: "oversized member", archive: Buffer.from(zipFixtures.oversizedMember, "base64") },
  ])("rejects $name before runtime validation", ({ completeAsset, ...options }) =>
    Effect.gen(function* () {
      const asset =
        completeAsset === undefined ? undefined : { ...(yield* releaseAsset()), ...completeAsset };
      const { installation, validations, stagingReleased, fs, path } = yield* makeHarness({
        ...options,
        ...(asset === undefined ? {} : { asset }),
        previous: true,
      });
      yield* installation.start;
      const state = yield* terminalState(installation);
      expect(state.phase).toBe("failed");
      expect(state.message).toBeTruthy();
      expect(validations).toEqual([]);
      yield* Deferred.await(stagingReleased);
      yield* expectPreviousRelease(installation);
      expect(yield* fs.readDirectory(path.join(installation.managedDirectory, "versions"))).toEqual(
        [previousReleaseId],
      );
    }),
  );

  // SCIENT-FORK:START — the paired runtime cannot run on 16 KiB-page linux-arm64 kernels.
  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "refuses a 16 KiB-page linux-arm64 kernel before downloading the runtime",
    () =>
      Effect.gen(function* () {
        const realSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const spawner = ChildProcessSpawner.make((command) =>
          ChildProcess.isStandardCommand(command) && command.command === "getconf"
            ? realSpawner.spawn(ChildProcess.make("sh", ["-c", "echo 16384"], command.options))
            : realSpawner.spawn(command),
        );
        const { installation, requests } = yield* makeHarness({ arch: "arm64", spawner });
        yield* installation.start;
        const state = yield* terminalState(installation);
        expect(state.phase).toBe("failed");
        expect(state.message).toMatch(/4 KiB/);
        expect(requests).toEqual([]);
      }),
  );
  // SCIENT-FORK:END

  it.effect.each(["downloaded", "existing", "concurrent"] as const)(
    "reports a verification timeout for a %s runtime without changing the active release",
    (source) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const asset = yield* releaseAsset();
        const entered = yield* Queue.unbounded<void>();
        let verificationCount = 0;
        const { installation, stagingReleased, requests, validations } = yield* makeHarness({
          previous: true,
          asset,
          fileSystem: FileSystem.FileSystem.of({
            ...fs,
            rename: (from, to) =>
              source === "concurrent" && path.basename(path.dirname(to)) === "versions"
                ? writeRelease(path.dirname(path.dirname(to)), asset, false).pipe(
                    Effect.provideService(FileSystem.FileSystem, fs),
                    Effect.provideService(Path.Path, path),
                    Effect.andThen(
                      Effect.fail(
                        PlatformError.systemError({
                          _tag: "AlreadyExists",
                          module: "FileSystem",
                          method: "rename",
                          pathOrDescriptor: to,
                        }),
                      ),
                    ),
                  )
                : fs.rename(from, to),
          }),
          validate: () =>
            Effect.suspend(() =>
              source === "concurrent" && verificationCount++ === 0
                ? Effect.void
                : Queue.offer(entered, undefined).pipe(Effect.andThen(Effect.never)),
            ),
        });
        if (source === "existing") {
          yield* writeRelease(installation.managedDirectory, asset, false);
        }
        yield* installation.start;
        yield* Queue.take(entered);
        yield* TestClock.adjust("5 minutes");
        // SCIENT-FORK: a failed check of the installed copy downloads a verified replacement.
        if (source === "existing") {
          yield* Queue.take(entered);
          yield* TestClock.adjust("5 minutes");
        }
        expect(yield* terminalState(installation)).toMatchObject({
          phase: "failed",
          message:
            "Antigravity didn't finish starting within 5 minutes while Scient was checking it. Starting it can take a while on some computers. Try again.",
        });
        yield* Deferred.await(stagingReleased);
        yield* expectPreviousRelease(installation);
        expect(requests).toHaveLength(1);
        expect(validations).toHaveLength(source === "downloaded" ? 1 : 2);
      }),
  );

  it.effect.each(["downloading", "extracting", "verifying"] as const)(
    "cancels during %s and waits for open resources to close",
    (phase) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const interrupted = yield* Deferred.make<void>();
        const barrier = Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
        );
        const { installation, stagingReleased, path, validations } = yield* makeHarness({
          previous: true,
          body:
            phase === "downloading"
              ? Stream.concat(
                  Stream.make(completeArchive.subarray(0, 31)),
                  Stream.fromEffect(barrier.pipe(Effect.as(completeArchive.subarray(31)))),
                )
              : undefined,
          validate: phase === "verifying" ? () => barrier : undefined,
          fileSystem: FileSystem.FileSystem.of({
            ...fs,
            sink: (target, options) =>
              phase === "extracting" && target.endsWith(executableName)
                ? fs
                    .sink(target, options)
                    .pipe(
                      Sink.mapInputEffect((chunk: Uint8Array) => barrier.pipe(Effect.as(chunk))),
                    )
                : fs.sink(target, options),
          }),
        });
        const started = yield* installation.start;
        yield* Deferred.await(entered);
        expect((yield* installation.state).phase).toBe(phase);
        expect(
          (yield* installation.cancel(started.operationId ?? "missing-operation-id")).phase,
        ).toBe("cancelled");
        yield* Deferred.await(interrupted);
        yield* Deferred.await(stagingReleased);
        yield* expectPreviousRelease(installation);
        expect(validations).toHaveLength(phase === "verifying" ? 1 : 0);
        expect(
          yield* fs.readDirectory(path.join(installation.managedDirectory, "versions")),
        ).toEqual([previousReleaseId]);
      }),
  );

  it.effect(
    "shares one install across callers and keeps it alive after the caller scope closes",
    () =>
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const { installation, requests, stagingReleased } = yield* makeHarness({
          body: Stream.fromEffect(
            Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.as(completeArchive),
            ),
          ),
        });
        const callerScope = yield* Scope.make();
        const started = yield* installation.start.pipe(Scope.provide(callerScope));
        yield* Deferred.await(entered);
        yield* Scope.close(callerScope, Exit.void);
        const concurrent = yield* Effect.all([installation.start, installation.start], {
          concurrency: "unbounded",
        });
        expect(concurrent.map((state) => state.operationId)).toEqual([
          started.operationId,
          started.operationId,
        ]);
        expect(
          yield* installation.changes.pipe(Stream.runHead, Effect.map(Option.getOrThrow)),
        ).toMatchObject({ phase: "downloading", operationId: started.operationId });
        yield* Deferred.succeed(release, undefined);
        expect((yield* terminalState(installation)).phase).toBe("succeeded");
        yield* Deferred.await(stagingReleased);

        const next = yield* installation.start;
        expect(next.operationId).not.toBe(started.operationId);
        expect(
          yield* installation
            .cancel(started.operationId ?? "missing-operation-id")
            .pipe(Effect.flip),
        ).toMatchObject({ operation: "cancel" });
        expect((yield* terminalState(installation)).phase).toBe("succeeded");
        expect(requests).toHaveLength(1);
      }),
  );

  // SCIENT-FORK:START — the paired runtime is re-signed ad hoc on Intel Macs.
  // A simulated Mac install needs POSIX execute bits, which Windows files lack.
  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "re-signs the Intel Mac runtime ad hoc and records the signed sizes",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const signed: Array<ReadonlyArray<string>> = [];
        const spawner = ChildProcessSpawner.make((command) =>
          Effect.gen(function* () {
            if (!ChildProcess.isStandardCommand(command))
              return yield* Effect.die("Unexpected spawn.");
            const args = command.args.map(String);
            signed.push([String(command.command), ...args]);
            // codesign rewrites the signature, which changes each file's size.
            for (const file of args.slice(3)) {
              yield* fs.writeFileString(file, "signature", { flag: "a" });
            }
            return ChildProcessSpawner.makeHandle({
              pid: ChildProcessSpawner.ProcessId(900_000_301),
              exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
              exitStatus: Effect.map(Effect.succeed(ChildProcessSpawner.ExitCode(0)), (code) => ({
                _tag: "Exited" as const,
                code,
              })),
              isRunning: Effect.succeed(false),
              kill: () => Effect.void,
              unref: Effect.succeed(Effect.void),
              stdin: Sink.drain,
              stdout: Stream.empty,
              stderr: Stream.empty,
              all: Stream.empty,
              getInputFd: () => Sink.drain,
              getOutputFd: () => Stream.empty,
            });
          }).pipe(Effect.orDie),
        );
        const { installation, validations } = yield* makeHarness({
          platform: "darwin",
          arch: "x64",
          spawner,
        });
        yield* installation.start;
        expect((yield* terminalState(installation)).phase).toBe("succeeded");
        const validated = validations[0]?.executable;
        expect(signed).toEqual([
          [
            "/usr/bin/codesign",
            "--force",
            "--sign",
            "-",
            validated?.executablePath,
            validated?.harnessPath,
          ],
        ]);
        const selected = yield* installation.resolve();
        expect(yield* fs.readFileString(selected.executablePath)).toBe(
          `${serverContents}signature`,
        );
      }),
  );
  // SCIENT-FORK:END

  // SCIENT-FORK:START — other custom binaries need their harness beside them.
  // The mocked Linux PATH walk needs POSIX paths; Windows temp paths contain colons.
  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "accepts the agy CLI without a harness sibling but still requires one for other binaries",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs
          .makeTempDirectoryScoped({ prefix: "t3-agy-cli-test-" })
          .pipe(Effect.flatMap((directory) => fs.realPath(directory)));
        const cliDirectory = path.join(baseDir, 'cli" ');
        yield* fs.makeDirectory(cliDirectory);
        const siblingDirectory = path.join(baseDir, 'cli"');
        yield* fs.makeDirectory(siblingDirectory);
        yield* fs.writeFileString(path.join(siblingDirectory, "agy"), "other cli", { mode: 0o755 });
        const cli = path.join(cliDirectory, "antigravity");
        const alias = path.join(cliDirectory, "agy");
        const other = path.join(cliDirectory, "custom-acp");
        yield* fs.writeFileString(cli, "cli", { mode: 0o755 });
        yield* fs.symlink(cli, alias);
        yield* fs.writeFileString(other, "other", { mode: 0o755 });
        const { installation } = yield* makeHarness({ baseDir });

        expect(yield* installation.resolve(cli)).toMatchObject({
          executablePath: cli,
          harnessPath: null,
          source: "override",
          version: null,
        });
        expect(yield* installation.resolve(alias)).toMatchObject({
          executablePath: alias,
          harnessPath: null,
        });
        expect(yield* installation.resolve("agy", { PATH: cliDirectory })).toMatchObject({
          executablePath: alias,
          harnessPath: null,
        });
        expect(yield* installation.resolve(undefined, { PATH: cliDirectory })).toMatchObject({
          executablePath: alias,
          harnessPath: null,
          source: "path",
        });
        expect(yield* installation.resolve(other).pipe(Effect.flip)).toMatchObject({
          operation: "resolve",
        });

        // Version-manager shims dispatch by their invoked name, so the shim path is what runs.
        const shims = path.join(baseDir, "shims");
        const mise = path.join(baseDir, "mise");
        yield* fs.makeDirectory(shims);
        yield* fs.writeFileString(mise, "mise", { mode: 0o755 });
        yield* fs.symlink(mise, path.join(shims, "agy"));
        expect(yield* installation.resolve("agy", { PATH: shims })).toMatchObject({
          executablePath: path.join(shims, "agy"),
          harnessPath: null,
        });

        const { installation: windows } = yield* makeHarness({ baseDir, platform: "win32" });
        for (const name of ["agy.EXE", "agy.cmd"]) {
          const windowsDirectory = path.join(baseDir, `windows-${name}`);
          yield* fs.makeDirectory(windowsDirectory);
          yield* fs.writeFileString(path.join(windowsDirectory, name), "cli");
          const selected = yield* windows.resolve("agy", { PATH: `"${windowsDirectory}"` });
          expect(selected.harnessPath).toBeNull();
          expect((yield* fs.realPath(selected.executablePath)).toLowerCase()).toBe(
            (yield* fs.realPath(path.join(windowsDirectory, name))).toLowerCase(),
          );
        }
      }),
  );
  // SCIENT-FORK:END

  // The mocked Linux PATH walk needs POSIX paths; Windows temp paths contain colons.
  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "accepts only the agy CLI as a custom or PATH executable",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs
          .makeTempDirectoryScoped({ prefix: "t3-agy-cli-test-" })
          .pipe(Effect.flatMap((directory) => fs.realPath(directory)));
        const cliDirectory = path.join(baseDir, 'cli" ');
        yield* fs.makeDirectory(cliDirectory);
        const siblingDirectory = path.join(baseDir, 'cli"');
        yield* fs.makeDirectory(siblingDirectory);
        yield* fs.writeFileString(path.join(siblingDirectory, "agy"), "other cli", { mode: 0o755 });
        const cli = path.join(cliDirectory, "antigravity");
        const alias = path.join(cliDirectory, "agy");
        const other = path.join(cliDirectory, "custom-acp");
        yield* fs.writeFileString(
          cli,
          "#!/bin/sh\ncase \"$1\" in\n--version) printf '1.5.18\\n';;\nacp) exit 0;;\n*) exit 1;;\nesac\n",
          { mode: 0o755 },
        );
        yield* fs.symlink(cli, alias);
        yield* fs.writeFileString(other, "other", { mode: 0o755 });
        const { installation } = yield* makeHarness({ baseDir });

        expect(yield* installation.resolve(cli)).toMatchObject({
          executablePath: cli,
          source: "override",
          version: null,
        });
        expect(yield* installation.resolve(alias)).toMatchObject({
          executablePath: alias,
          source: "override",
          version: null,
        });
        expect(yield* installation.resolve("agy", { PATH: cliDirectory })).toMatchObject({
          executablePath: alias,
          source: "override",
          version: null,
        });
        expect(
          yield* installation.resolve(undefined, {
            PATH: `${siblingDirectory}:${cliDirectory}`,
          }),
        ).toMatchObject({
          executablePath: alias,
          source: "path",
          version: "1.5.18",
        });
        expect(yield* installation.resolve(other).pipe(Effect.flip)).toMatchObject({
          operation: "resolve",
        });

        // Version-manager shims dispatch by their invoked name, so the shim path is what runs.
        const shims = path.join(baseDir, "shims");
        const mise = path.join(baseDir, "mise");
        yield* fs.makeDirectory(shims);
        yield* fs.writeFileString(mise, "mise", { mode: 0o755 });
        yield* fs.symlink(mise, path.join(shims, "agy"));
        expect(yield* installation.resolve("agy", { PATH: shims })).toMatchObject({
          executablePath: path.join(shims, "agy"),
          version: null,
        });

        // A synchronous spawn ENOEXEC defect on a non-ELF decoy file must not abort resolution.
        const enoexecSpawner = ChildProcessSpawner.make(() =>
          Effect.die(Object.assign(new Error("spawn ENOEXEC"), { code: "ENOEXEC" })),
        );
        const { installation: enoexecInstallation } = yield* makeHarness({
          baseDir,
          spawner: enoexecSpawner,
        });
        expect(yield* enoexecInstallation.resolve(path.join(shims, "agy"))).toMatchObject({
          executablePath: path.join(shims, "agy"),
          source: "override",
          version: null,
        });
        // An unprobeable PATH agy stays usable as an unversioned fallback, as before probing.
        expect(yield* enoexecInstallation.resolve(undefined, { PATH: shims })).toMatchObject({
          executablePath: path.join(shims, "agy"),
          source: "path",
          version: null,
        });

        const { installation: windows } = yield* makeHarness({ baseDir, platform: "win32" });
        for (const name of ["agy.EXE", "agy.cmd"]) {
          const windowsDirectory = path.join(baseDir, `windows-${name}`);
          yield* fs.makeDirectory(windowsDirectory);
          yield* fs.writeFileString(path.join(windowsDirectory, name), "cli");
          const selected = yield* windows.resolve("agy", { PATH: `"${windowsDirectory}"` });
          expect((yield* fs.realPath(selected.executablePath)).toLowerCase()).toBe(
            (yield* fs.realPath(path.join(windowsDirectory, name))).toLowerCase(),
          );
        }
      }),
  );

  // The mocked Linux PATH walk needs POSIX paths; Windows temp paths contain colons.
  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "honors explicit paths, prefers compatible PATH agy over managed, and falls back when PATH agy is incompatible",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs
          .makeTempDirectoryScoped({ prefix: "t3-agy-path-test-" })
          .pipe(Effect.flatMap((directory) => fs.realPath(directory)));
        const externalDirectory = path.join(baseDir, "external");
        const externalExecutable = path.join(externalDirectory, "agy");
        const probeLog = path.join(baseDir, "agy-probes.txt");
        yield* fs.makeDirectory(externalDirectory);
        const writeFakeAgy = (target: string, version: string) =>
          fs.writeFileString(
            target,
            `#!/bin/sh\nprintf '%s|%s\\n' "$*" "$AGY_CLI_DISABLE_AUTO_UPDATE" >> '${probeLog}'\ncase "$1" in\n--version) printf '%s\\n' '${version}';;\nacp) exit 0;;\n*) exit 1;;\nesac\n`,
            { mode: 0o755 },
          );
        yield* writeFakeAgy(externalExecutable, "1.5.18");
        const { installation } = yield* makeHarness({
          baseDir,
          path: externalDirectory,
          previous: true,
        });
        expect(yield* installation.resolve(undefined, { PATH: externalDirectory })).toMatchObject({
          source: "path",
          executablePath: externalExecutable,
          version: "1.5.18",
          managedVersionDirectory: null,
        });
        // Repeated resolution uses the fingerprinted cache without re-spawning.
        expect(yield* installation.resolve(undefined, { PATH: externalDirectory })).toMatchObject({
          source: "path",
          version: "1.5.18",
        });
        expect((yield* fs.readFileString(probeLog)).trim().split("\n")).toEqual([
          "--version|true",
          "acp --help|true",
        ]);
        expect(yield* installation.resolve(externalExecutable)).toMatchObject({
          executablePath: externalExecutable,
          source: "override",
          version: null,
          managedVersionDirectory: null,
        });
        expect(yield* installation.resolve("agy")).toMatchObject({ source: "override" });
        expect(
          yield* installation
            .resolve("~/external/agy")
            .pipe(Effect.provideService(HostProcess.HomeDirectory, baseDir)),
        ).toMatchObject({ source: "override", executablePath: externalExecutable });
        expect(
          yield* installation.resolve(path.join(baseDir, "missing")).pipe(Effect.flip),
        ).toMatchObject({
          operation: "resolve",
        });

        // SCIENT-FORK:START — Scient runs agy 1.4.5 and 1.5.0 (it identifies as Zed to them), so
        // only a withdrawn PATH agy falls back to the managed runtime.
        const staleDirectory = path.join(baseDir, "stale");
        const staleExecutable = path.join(staleDirectory, "agy");
        yield* fs.makeDirectory(staleDirectory);
        for (const staleVersion of ["1.4.5", "1.5.0"]) {
          yield* writeFakeAgy(staleExecutable, staleVersion);
          yield* installation.invalidateUpdateCheck;
          expect(yield* installation.resolve(undefined, { PATH: staleDirectory })).toMatchObject({
            source: "path",
            executablePath: staleExecutable,
            version: staleVersion,
          });
        }
        // SCIENT-FORK:END

        // Removing the managed runtime leaves PATH resolution working, including surfacing an
        // incompatible PATH agy (even one that predates `acp --help`) so setup can offer `agy update`.
        yield* installation.remove();
        expect(yield* installation.resolve()).toMatchObject({
          source: "path",
          executablePath: externalExecutable,
          version: "1.5.18",
        });
        expect((yield* installation.state).canRemove).toBe(false);
        expect(yield* installation.resolve(undefined, { PATH: staleDirectory })).toMatchObject({
          source: "path",
          executablePath: staleExecutable,
          version: "1.5.0",
        });

        const preAcpDirectory = path.join(baseDir, "pre-acp");
        const preAcpExecutable = path.join(preAcpDirectory, "agy");
        yield* fs.makeDirectory(preAcpDirectory);
        yield* fs.writeFileString(
          preAcpExecutable,
          "#!/bin/sh\ncase \"$1\" in\n--version) printf '1.4.5\\n';;\n*) exit 1;;\nesac\n",
          { mode: 0o755 },
        );
        // SCIENT-FORK: 1.4.5 serves Scient, so a 1.4.5 whose `acp --help` fails takes T3's
        // supported-but-unverified branch instead of surfacing as incompatible.
        expect(yield* installation.resolve(undefined, { PATH: preAcpDirectory })).toMatchObject({
          source: "path",
          executablePath: preAcpExecutable,
          version: null,
        });

        // Launcher shims cache per effective environment so two instances do not share one payload.
        const envShimDirectory = path.join(baseDir, "env-shim");
        const envShimExecutable = path.join(envShimDirectory, "agy");
        yield* fs.makeDirectory(envShimDirectory);
        yield* fs.writeFileString(
          envShimExecutable,
          '#!/bin/sh\ncase "$1" in\n--version) printf \'%s\\n\' "$FAKE_AGY_VERSION";;\nacp) exit 0;;\n*) exit 1;;\nesac\n',
          { mode: 0o755 },
        );
        expect(
          yield* installation.resolve(undefined, {
            PATH: envShimDirectory,
            FAKE_AGY_VERSION: "1.5.11",
          }),
        ).toMatchObject({ source: "path", executablePath: envShimExecutable, version: "1.5.11" });
        expect(
          yield* installation.resolve(undefined, {
            PATH: envShimDirectory,
            FAKE_AGY_VERSION: "1.5.18",
          }),
        ).toMatchObject({ source: "path", executablePath: envShimExecutable, version: "1.5.18" });

        // Invalidating caches re-probes a launcher script whose payload changed in place.
        yield* writeFakeAgy(externalExecutable, "1.5.19");
        yield* installation.invalidateUpdateCheck;
        expect(yield* installation.resolve(undefined, { PATH: externalDirectory })).toMatchObject({
          source: "path",
          executablePath: externalExecutable,
          version: "1.5.19",
        });

        const isolated = yield* makeHarness({ baseDir });
        expect(yield* isolated.installation.resolve().pipe(Effect.flip)).toMatchObject({
          operation: "resolve",
        });
        expect(
          yield* isolated.installation.resolve(undefined, { PATH: externalDirectory }),
        ).toMatchObject({
          source: "path",
          executablePath: externalExecutable,
          version: "1.5.19",
        });
        expect(
          yield* isolated.installation.resolve("agy", { PATH: externalDirectory }),
        ).toMatchObject({
          source: "override",
          executablePath: externalExecutable,
          version: null,
        });

        // A timed-out probe must escalate past SIGTERM and retry after the bounded cooldown.
        let timeoutAttempts = 0;
        const slowBinDir = path.join(baseDir, "slow-bin");
        const slowAgy = path.join(slowBinDir, "agy");
        yield* fs.makeDirectory(slowBinDir);
        yield* fs.writeFileString(slowAgy, "\x7fELF-fake-agy", { mode: 0o755 });
        const hungSpawned = yield* Deferred.make<void>();
        const observedForceKillAfter: Array<unknown> = [];
        const retryingSpawner = ChildProcessSpawner.make((command) =>
          Effect.gen(function* () {
            if (command._tag !== "StandardCommand") {
              return yield* Effect.die("unexpected command");
            }
            observedForceKillAfter.push(command.options.forceKillAfter);
            timeoutAttempts += 1;
            const isVersion = command.args[0] === "--version";
            const shouldHang = timeoutAttempts === 1;
            if (shouldHang) {
              yield* Deferred.succeed(hungSpawned, undefined);
            }
            return ChildProcessSpawner.makeHandle({
              pid: ChildProcessSpawner.ProcessId(999),
              stdin: Sink.drain,
              stdout: shouldHang
                ? Stream.never
                : Stream.fromIterable([new TextEncoder().encode(isVersion ? "1.5.18\n" : "acp\n")]),
              stderr: Stream.empty,
              all: Stream.empty,
              exitCode: shouldHang ? Effect.never : Effect.succeed(ChildProcessSpawner.ExitCode(0)),
              exitStatus: shouldHang
                ? Effect.never
                : Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(0) }),
              isRunning: Effect.succeed(shouldHang),
              kill: () => Effect.void,
              unref: Effect.succeed(Effect.void),
              getInputFd: () => Sink.drain,
              getOutputFd: () => Stream.empty,
            });
          }),
        );
        const { installation: retryInstallation } = yield* makeHarness({
          baseDir,
          spawner: retryingSpawner,
        });
        const unversioned = { source: "path", executablePath: slowAgy, version: null };
        const firstAttempt = yield* retryInstallation
          .resolve(undefined, { PATH: slowBinDir })
          .pipe(Effect.forkScoped);
        yield* Deferred.await(hungSpawned);
        yield* Effect.yieldNow;
        yield* TestClock.adjust("5 seconds");
        // A slow probe keeps the PATH CLI as an unversioned fallback instead of "not installed".
        expect(yield* Fiber.join(firstAttempt)).toMatchObject(unversioned);
        expect(timeoutAttempts).toBe(1);
        // Within the cooldown, passive lookups reuse the cached miss without respawning.
        expect(yield* retryInstallation.resolve(undefined, { PATH: slowBinDir })).toMatchObject(
          unversioned,
        );
        expect(timeoutAttempts).toBe(1);
        // Once the cooldown elapses, the next lookup re-probes and succeeds.
        yield* TestClock.adjust("60 seconds");
        expect(yield* retryInstallation.resolve(undefined, { PATH: slowBinDir })).toMatchObject({
          source: "path",
          executablePath: slowAgy,
          version: "1.5.18",
        });
        expect(timeoutAttempts).toBe(3);
        expect(observedForceKillAfter).toEqual(["1 second", "1 second", "1 second"]);

        // Launcher shims expire in memory so upgrading the underlying tool does not stay stale.
        const launcherDir = path.join(baseDir, "launcher-ttl-bin");
        const launcherAgy = path.join(launcherDir, "agy");
        yield* fs.makeDirectory(launcherDir);
        yield* fs.writeFileString(launcherAgy, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
        let launcherVersion = "1.5.11";
        const launcherSpawner = ChildProcessSpawner.make((command) => {
          if (command._tag !== "StandardCommand") return Effect.die("unexpected command");
          const isVersion = command.args[0] === "--version";
          return Effect.succeed(
            ChildProcessSpawner.makeHandle({
              pid: ChildProcessSpawner.ProcessId(1000),
              stdin: Sink.drain,
              stdout: Stream.fromIterable([
                new TextEncoder().encode(isVersion ? `${launcherVersion}\n` : "acp\n"),
              ]),
              stderr: Stream.empty,
              all: Stream.empty,
              exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
              exitStatus: Effect.succeed({
                _tag: "Exited",
                code: ChildProcessSpawner.ExitCode(0),
              }),
              isRunning: Effect.succeed(false),
              kill: () => Effect.void,
              unref: Effect.succeed(Effect.void),
              getInputFd: () => Sink.drain,
              getOutputFd: () => Stream.empty,
            }),
          );
        });
        const { installation: launcherInstallation } = yield* makeHarness({
          baseDir,
          spawner: launcherSpawner,
        });
        expect(yield* launcherInstallation.resolve(undefined, { PATH: launcherDir })).toMatchObject(
          { source: "path", executablePath: launcherAgy, version: "1.5.11" },
        );
        launcherVersion = "1.5.22";
        yield* TestClock.adjust("5 minutes");
        expect(yield* launcherInstallation.resolve(undefined, { PATH: launcherDir })).toMatchObject(
          { source: "path", executablePath: launcherAgy, version: "1.5.22" },
        );
      }),
  );

  // SCIENT-FORK:START — the user's choice of the managed runtime outranks a compatible PATH agy.
  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "prefers the managed runtime over a compatible PATH agy once the user chooses it",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs
          .makeTempDirectoryScoped({ prefix: "t3-agy-select-test-" })
          .pipe(Effect.flatMap((directory) => fs.realPath(directory)));
        const externalDirectory = path.join(baseDir, "external");
        const externalExecutable = path.join(externalDirectory, "agy");
        yield* fs.makeDirectory(externalDirectory);
        yield* fs.writeFileString(
          externalExecutable,
          "#!/bin/sh\ncase \"$1\" in\n--version) printf '1.5.18\\n';;\nacp) exit 0;;\n*) exit 1;;\nesac\n",
          { mode: 0o755 },
        );
        const { installation } = yield* makeHarness({
          baseDir,
          path: externalDirectory,
          previous: true,
        });
        const environment = { PATH: externalDirectory };
        expect(yield* installation.resolve(undefined, environment)).toMatchObject({
          source: "path",
        });
        yield* installation.selectManaged;
        expect(yield* installation.resolve(undefined, environment)).toMatchObject({
          source: "managed",
        });
        // An explicit path still outranks the choice.
        expect(yield* installation.resolve(externalExecutable, environment)).toMatchObject({
          source: "override",
        });
        // Removing the runtime removes the choice with it.
        yield* installation.remove();
        expect(yield* installation.resolve(undefined, environment)).toMatchObject({
          source: "path",
        });
        expect(yield* installation.selectManaged.pipe(Effect.flip)).toMatchObject({
          operation: "activate",
        });
      }),
  );
  // SCIENT-FORK:END

  // SCIENT-FORK:START — Windows launchers find the harness beside the executable they run.
  it.effect("pairs a Windows launcher script with the helper beside the executable it runs", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs
        .makeTempDirectoryScoped({ prefix: "t3-agy-launcher-$$-test-" })
        .pipe(Effect.flatMap((directory) => fs.realPath(directory)));
      const runtimeDirectory = path.join(baseDir, "runtime (x64)");
      const launcherDirectory = path.join(baseDir, "launchers");
      const runtimeExecutable = path.join(runtimeDirectory, "agy_acp_server.exe");
      const runtimeHarness = path.join(runtimeDirectory, "localharness_external.exe");
      yield* fs.makeDirectory(runtimeDirectory);
      yield* fs.makeDirectory(launcherDirectory);
      yield* fs.writeFileString(runtimeExecutable, "external server");
      yield* fs.writeFileString(runtimeHarness, "external harness");
      const { installation } = yield* makeHarness({ baseDir, platform: "win32", previous: true });
      const writeLauncher = Effect.fn("test.writeAntigravityLauncher")(function* (
        name: string,
        launch: string,
      ) {
        const launcher = path.join(launcherDirectory, name);
        yield* fs.writeFileString(
          launcher,
          `@echo off\r\nrem Runtime launcher\r\n:: Keep environment setup\r\nset AGY_EXTRA=1\r\n${launch} %*\r\nexit /b\r\n`,
        );
        return launcher;
      });

      const absolute = yield* writeLauncher("agy.cmd", `"${runtimeExecutable}"`);
      expect(yield* installation.resolve(absolute)).toMatchObject({
        executablePath: absolute,
        harnessPath: runtimeHarness,
        source: "override",
        managedVersionDirectory: null,
      });
      const quoted = yield* writeLauncher(
        "quoted.cmd",
        `set "PATH=C:\\Program Files (x86)\\SDK;%PATH%"\r\n"${runtimeExecutable}"`,
      );
      expect(yield* installation.resolve(quoted)).toMatchObject({
        executablePath: quoted,
        harnessPath: runtimeHarness,
      });
      const relative = yield* writeLauncher(
        "relative.BAT",
        `"%~dp0../runtime (x64)/agy_acp_server.exe"`,
      );
      expect(yield* installation.resolve(relative)).toMatchObject({
        executablePath: relative,
        harnessPath: runtimeHarness,
      });

      const managed = yield* installation.resolve();
      const intoManaged = yield* writeLauncher("managed.cmd", `"${managed.executablePath}"`);
      expect(yield* installation.resolve(intoManaged)).toMatchObject({
        executablePath: intoManaged,
        harnessPath: managed.harnessPath,
        version: previousVersion,
        managedVersionDirectory: managed.managedVersionDirectory,
      });
      expect(yield* installation.remove([intoManaged]).pipe(Effect.flip)).toMatchObject({
        operation: "remove",
      });

      const ambiguous = yield* writeLauncher(
        "ambiguous.cmd",
        `"${managed.executablePath}" --version\r\n"${runtimeExecutable}"`,
      );
      expect(yield* installation.resolve(ambiguous).pipe(Effect.flip)).toMatchObject({
        operation: "resolve",
      });

      for (const [name, launch] of [
        ["comment.cmd", `rem Previous runtime: "${runtimeExecutable}"\r\n"%AGY_TARGET%"`],
        ["label-comment.cmd", `:: "${runtimeExecutable}"\r\n"%AGY_TARGET%"`],
        ["echo.cmd", `echo "${runtimeExecutable}"`],
        [
          "conditional.cmd",
          `if defined AGY_TARGET "%AGY_TARGET%" %* & exit /b\r\n"${runtimeExecutable}"`,
        ],
        ["early-exit.cmd", `exit /b\r\n"${runtimeExecutable}"`],
        ["continued-set.cmd", `set IGNORED=1^\r\n"${runtimeExecutable}"`],
        [
          "chained-comment.cmd",
          `rem setup & "${managed.executablePath}"\r\n"${runtimeExecutable}"`,
        ],
        ["chained.cmd", `"${runtimeExecutable}" --version && "%AGY_TARGET%"`],
        ["unquoted-parens.cmd", `set PATH=C:\\Program Files (x86)\\SDK\r\n"${runtimeExecutable}"`],
        [
          "quoted-chained.cmd",
          `set "PATH=C:\\Program Files (x86)" & "${managed.executablePath}"\r\n"${runtimeExecutable}"`,
        ],
        ["quoted-redirect.cmd", `set "AGY_MODE=1" > nul\r\n"${runtimeExecutable}"`],
        ["quoted-block.cmd", `(set "AGY_MODE=1")\r\n"${runtimeExecutable}"`],
        ["quoted-expansion.cmd", `set Q="\r\nset "X=%Q%&exit /b&rem ()"\r\n"${runtimeExecutable}"`],
      ] as const) {
        const uncertain = yield* writeLauncher(name, launch);
        expect(yield* installation.resolve(uncertain).pipe(Effect.flip)).toMatchObject({
          operation: "resolve",
        });
      }

      const win32 = yield* Path.Path.pipe(Effect.provide(NodePath.layerWin32));
      const serverOnC: Path.Path = {
        ...win32,
        resolve: (...segments) => win32.resolve("C:\\t3", ...segments),
      };
      const launcherOnD = "D:\\launchers\\agy.cmd";
      for (const [written, expected] of [
        ["\\runtime\\agy_acp_server.exe", null],
        ["C:runtime\\agy_acp_server.exe", null],
        ["%~dp0runtime\\agy_acp_server.exe", "D:\\launchers\\runtime\\agy_acp_server.exe"],
        ["\\\\server\\share\\agy_acp_server.exe", "\\\\server\\share\\agy_acp_server.exe"],
        ["D:/runtime/agy_acp_server.exe", "D:\\runtime\\agy_acp_server.exe"],
        ["//server/share/agy_acp_server.exe", "\\\\server\\share\\agy_acp_server.exe"],
      ] as const) {
        expect(AntigravityInstallation.launcherTargetPath(serverOnC, launcherOnD, written)).toBe(
          expected,
        );
      }
    }),
  );
  // SCIENT-FORK:END

  // process.env enumeration costs O(N) getenv scans per key, so each copy is O(N²) in its size.
  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "does not copy the process environment once per PATH entry when resolving PATH agy",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs
          .makeTempDirectoryScoped({ prefix: "t3-agy-env-test-" })
          .pipe(Effect.flatMap((directory) => fs.realPath(directory)));
        const emptyDirectories = ["a", "b", "c", "d", "e"].map((name) => path.join(baseDir, name));
        for (const directory of emptyDirectories) yield* fs.makeDirectory(directory);
        const agyDirectory = path.join(baseDir, "bin");
        yield* fs.makeDirectory(agyDirectory);
        yield* fs.writeFileString(
          path.join(agyDirectory, "agy"),
          `#!/bin/sh\ncase "$1" in\n--version) printf '%s\\n' '1.5.18';;\nacp) exit 0;;\n*) exit 1;;\nesac\n`,
          { mode: 0o755 },
        );
        let enumerations = 0;
        const environment = new Proxy<NodeJS.ProcessEnv>(
          { PATH: [...emptyDirectories, agyDirectory].join(":"), HOME: baseDir },
          {
            ownKeys: (target) => {
              enumerations += 1;
              return Reflect.ownKeys(target);
            },
          },
        );
        const { installation } = yield* makeHarness({ baseDir });
        expect(yield* installation.resolve(undefined, environment)).toMatchObject({
          source: "path",
          version: "1.5.18",
        });
        // The script is a launcher: a cached resolution reads PATH and reuses its env hash.
        enumerations = 0;
        expect(yield* installation.resolve(undefined, environment)).toMatchObject({
          source: "path",
          version: "1.5.18",
        });
        expect(enumerations).toBe(0);
      }),
  );

  it.effect("keeps leased releases available while new sessions resolve the new release", () =>
    Effect.gen(function* () {
      const manifestEntered = yield* Deferred.make<void>();
      const releaseManifest = yield* Deferred.make<void>();
      const { installation, fs, baseDir, stagingReleased } = yield* makeHarness({
        native: true,
        platform: "win32",
        archive: Buffer.from(serverContents),
        previous: true,
        beforeManifest: Deferred.succeed(manifestEntered, undefined).pipe(
          Effect.andThen(Deferred.await(releaseManifest)),
        ),
      });
      const processScope = yield* Scope.make();
      const oldExecutable = yield* installation.acquire().pipe(Scope.provide(processScope));
      const starting = yield* installation.start.pipe(Effect.forkScoped);
      yield* Deferred.await(manifestEntered);
      const concurrent = yield* installation.acquire().pipe(Scope.provide(processScope));
      expect(concurrent.executablePath).toBe(oldExecutable.executablePath);
      yield* Deferred.succeed(releaseManifest, undefined);
      yield* Fiber.join(starting);
      expect((yield* terminalState(installation)).phase).toBe("succeeded");
      yield* Deferred.await(stagingReleased);
      const current = yield* installation.resolve();
      expect(current.version).toBe("1.5.7");
      expect(current.executablePath).not.toBe(oldExecutable.executablePath);
      expect(yield* fs.readFileString(oldExecutable.executablePath)).toBe(serverContents);
      expect(yield* installation.remove().pipe(Effect.flip)).toMatchObject({ operation: "remove" });
      yield* Scope.close(processScope, Exit.void);
      yield* makeHarness({ native: true, platform: "win32", baseDir });
      expect(yield* fs.exists(oldExecutable.managedVersionDirectory!)).toBe(false);
      expect(yield* fs.readFileString(current.executablePath)).toBe(serverContents);
      yield* installation.remove();
      expect(yield* fs.exists(installation.managedDirectory)).toBe(false);
    }),
  );

  it.effect(
    "blocks removal of custom managed paths and leaves external executables and profiles intact",
    () =>
      Effect.gen(function* () {
        let externalSpawns = 0;
        const trackingSpawner = ChildProcessSpawner.make(() => {
          externalSpawns += 1;
          return Effect.die("remove() must not spawn external CLIs while checking protected paths");
        });
        const { installation, fs, path, baseDir } = yield* makeHarness({
          previous: true,
          spawner: trackingSpawner,
        });
        const managed = yield* installation.resolve();
        const externalDirectory = path.join(baseDir, "external");
        const profileDirectory = path.join(baseDir, "providers", "antigravity", "profile");
        yield* fs.makeDirectory(externalDirectory);
        yield* fs.makeDirectory(profileDirectory, { recursive: true });
        const externalExecutable = path.join(externalDirectory, executableName);
        const externalHarness = path.join(externalDirectory, harnessName);
        const profilePath = path.join(profileDirectory, "preferences.json");
        yield* fs.writeFileString(externalExecutable, "external server", { mode: 0o755 });
        yield* fs.writeFileString(externalHarness, "external harness", { mode: 0o755 });
        yield* fs.writeFileString(profilePath, "{}");
        expect(
          yield* installation.remove([managed.executablePath]).pipe(Effect.flip),
        ).toMatchObject({
          operation: "remove",
        });
        yield* expectPreviousRelease(installation);
        yield* installation.remove([externalExecutable]);
        expect(externalSpawns).toBe(0);
        expect(yield* installation.state).toMatchObject({
          phase: "idle",
          operationId: null,
          installedVersion: null,
        });
        expect(yield* fs.readFileString(externalExecutable)).toBe("external server");
        expect(yield* fs.readFileString(externalHarness)).toBe("external harness");
        expect(yield* fs.readFileString(profilePath)).toBe("{}");
      }),
  );

  // SCIENT-FORK:START — upstream's test, against Scient's own process-tree cleanup.
  it.effect.each([
    { name: "installs when the process had already exited", exitCode: 128, phase: "succeeded" },
    { name: "refuses when the process could not be stopped", exitCode: 5, phase: "failed" },
  ])("after a Windows validation, $name", ({ exitCode, phase }) =>
    Effect.gen(function* () {
      const nodeSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const initializeResult = {
        protocolVersion: 1,
        agentInfo: { name: "antigravity-acp", version: "fixture-new" },
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: { resume: {} },
          auth: { logout: {} },
        },
        authMethods: [{ id: "oauth-personal", name: "Google" }],
      };
      const agent = `
        const result = ${JSON.stringify(initializeResult)};
        require("node:readline")
          .createInterface({ input: process.stdin })
          .once("line", (line) => {
            const { id } = JSON.parse(line);
            const response = JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n";
            process.stdout.write(response, () => ${exitCode === 128 ? "process.exit(0)" : "{}"});
          });
      `;
      const node = yield* HostProcess.ExecutablePath;
      const { installation } = yield* makeHarness({
        platform: "win32",
        archive: Buffer.from(zipFixtures.windows, "base64"),
        useDefaultValidation: true,
        spawner: ChildProcessSpawner.make((command) => {
          if (!ChildProcess.isStandardCommand(command)) return nodeSpawner.spawn(command);
          if (command.command.endsWith("agy_acp_server.exe")) {
            return nodeSpawner.spawn(ChildProcess.make(node, ["-e", agent]));
          }
          if (command.command.endsWith("taskkill.exe")) {
            return nodeSpawner.spawn(ChildProcess.make(node, ["-e", `process.exit(${exitCode})`]));
          }
          return nodeSpawner.spawn(command);
        }),
      });
      yield* installation.start;
      expect(yield* terminalState(installation)).toMatchObject({
        phase,
        installedVersion: exitCode === 128 ? "fixture-new" : null,
      });
    }),
  );
  // SCIENT-FORK:END

  // SCIENT-FORK: real time, because Scient's installer retry checks the filesystem between waits.
  it.effect("publishes a Windows release once a transient EPERM on the release rename clears", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const archive = Buffer.from(zipFixtures.windows, "base64");
      const releaseRenameDenied = yield* Deferred.make<void>();
      let releaseRenameDenials = 3;
      const { installation } = yield* makeHarness({
        platform: "win32",
        archive,
        fileSystem: FileSystem.FileSystem.of({
          ...fs,
          rename: (source, target) =>
            Effect.suspend(() => {
              if (
                path.basename(path.dirname(target)) !== "versions" ||
                releaseRenameDenials === 0
              ) {
                return fs.rename(source, target);
              }
              releaseRenameDenials -= 1;
              return Deferred.succeed(releaseRenameDenied, undefined).pipe(
                Effect.andThen(
                  Effect.fail(
                    PlatformError.systemError({
                      _tag: "Unknown",
                      module: "FileSystem",
                      method: "rename",
                      pathOrDescriptor: source,
                      description: "EPERM: operation not permitted, rename",
                      // SCIENT-FORK: Node's EPERM carries its code, which Scient's installer retry reads.
                      cause: Object.assign(new Error("EPERM: operation not permitted, rename"), {
                        code: "EPERM",
                      }),
                    }),
                  ),
                ),
              );
            }),
        }),
      });
      yield* installation.start;
      const terminal = yield* terminalState(installation).pipe(Effect.forkChild);
      yield* Deferred.await(releaseRenameDenied);
      expect(yield* Fiber.join(terminal)).toMatchObject({
        phase: "succeeded",
        installedVersion: "fixture-new",
      });
      expect((yield* installation.resolve()).version).toBe("fixture-new");
    }).pipe(TestClock.withLive),
  );

  it.effect(
    "locks CLI releases on POSIX, detects on-disk changes, and recovers on same-releaseId reinstall",
    () =>
      Effect.gen(function* () {
        const { installation, fs, path, baseDir, stagingReleased } = yield* makeHarness({
          native: true,
          archive: nativeCliArchive,
        });
        yield* installation.start;
        expect(yield* terminalState(installation)).toMatchObject({
          phase: "succeeded",
          installedVersion: "1.5.7",
        });
        yield* Deferred.await(stagingReleased);

        const installed = yield* installation.resolve();
        const releaseDir = installed.managedVersionDirectory!;
        const recordPath = path.join(releaseDir, ".install-complete.json");

        if (hostPlatform !== "win32") {
          expect((yield* fs.stat(releaseDir)).mode & 0o777).toBe(0o500);
          expect((yield* fs.stat(installed.executablePath)).mode & 0o777).toBe(0o555);
          expect((yield* fs.stat(recordPath)).mode & 0o777).toBe(0o400);
          if (process.getuid?.() !== 0) {
            const stagingAttempt = yield* fs
              .makeDirectory(path.join(releaseDir, "auto-update-staging"))
              .pipe(Effect.exit);
            expect(Exit.isFailure(stagingAttempt)).toBe(true);
          }

          // Existing writable CLI releases are re-locked on startup.
          yield* fs.chmod(releaseDir, 0o700);
          yield* fs.chmod(installed.executablePath, 0o755);
          yield* fs.chmod(recordPath, 0o600);
          const relocked = yield* makeHarness({ baseDir, native: true, archive: nativeCliArchive });
          expect(yield* relocked.installation.state).toMatchObject({
            phase: "idle",
            installedVersion: "1.5.7",
          });
          expect((yield* fs.stat(releaseDir)).mode & 0o777).toBe(0o500);
          expect((yield* fs.stat(installed.executablePath)).mode & 0o777).toBe(0o555);
          expect((yield* fs.stat(recordPath)).mode & 0o777).toBe(0o400);
        }

        // Simulate an external self-update mutating the managed binary in place.
        if (hostPlatform !== "win32") {
          yield* fs.chmod(releaseDir, 0o700);
          yield* fs.chmod(installed.executablePath, 0o755);
        }
        yield* fs.writeFileString(installed.executablePath, `${serverContents}self-updated\n`, {
          mode: 0o755,
        });

        const resolveError = yield* installation.resolve().pipe(Effect.flip);
        expect(resolveError.detail).toContain("changed on disk");

        const restarted = yield* makeHarness({ baseDir, native: true, archive: nativeCliArchive });
        expect(yield* restarted.installation.state).toMatchObject({
          phase: "failed",
          installedVersion: null,
        });
        expect((yield* restarted.installation.state).message).toContain("changed on disk");

        // Reinstalling the same releaseId replaces the damaged directory cleanly.
        yield* restarted.installation.start;
        expect(yield* terminalState(restarted.installation)).toMatchObject({
          phase: "succeeded",
          installedVersion: "1.5.7",
        });
        yield* Deferred.await(restarted.stagingReleased);

        const repaired = yield* restarted.installation.resolve();
        expect(repaired.version).toBe("1.5.7");
        expect(yield* fs.readFileString(repaired.executablePath)).toBe(serverContents);
        if (hostPlatform !== "win32") {
          expect((yield* fs.stat(releaseDir)).mode & 0o777).toBe(0o500);
          expect((yield* fs.stat(repaired.executablePath)).mode & 0o777).toBe(0o555);
        }

        // remove() unlocks and deletes read-only CLI releases cleanly.
        yield* restarted.installation.remove();
        expect(yield* fs.exists(restarted.installation.managedDirectory)).toBe(false);
      }),
  );
});
