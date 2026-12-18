// oxlint-disable effecttsgo/node-builtin-import -- The install is exercised against a local HTTP server serving a fixture archive.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import { ChildProcessSpawner } from "effect/process";

import * as ServerConfig from "../../config.ts";
import { processOutput, recordingRunner, spawnFailure } from "./latexProcess.testkit.ts";
import { observeManagedInstall } from "../managedInstall.testkit.ts";
import {
  LatexArchiveUnpackError,
  LatexArchiveUnpacker,
  type LatexArchiveUnpackInput,
} from "./LatexArchiveUnpacker.ts";
import {
  LatexManagedToolchain,
  artifactUrlRejection,
  make as makeManagedToolchain,
} from "./LatexManagedToolchain.ts";
import {
  LatexPackageInstaller,
  type LatexPackageInstallInput,
  type LatexPackageInstallResult,
} from "./LatexPackageInstaller.ts";
import { LatexToolchain, make as makeToolchain } from "./LatexToolchain.ts";
import { decodeManagedLatexInstallRecord, managedLatexPaths } from "./managedLatexInstall.ts";
import {
  TinyTexManifestRef,
  type TinyTexManifest,
  type TinyTexPlatformArch,
} from "./tinytexManifest.ts";

const VERSION = "2026.08";
const EXECUTABLE_RELATIVE_PATH = "TinyTeX/bin/windows/latexmk.exe";
const LATEXMK_BANNER = "Latexmk, John Collins, 9 March 2026. Version 4.88\n";
/** Stands in for the 70 MB bundle; nothing here downloads the real one. */
const ARTIFACT_BODY = new TextEncoder().encode("pretend this is a LaTeX distribution");
const ARTIFACT_DIGEST = NodeCrypto.createHash("sha256").update(ARTIFACT_BODY).digest("hex");

interface ArtifactServer {
  readonly url: string;
  readonly requests: () => number;
  /** Lets a held response finish, for the single-flight case. */
  readonly release: () => void;
}

const startArtifactServer = (options: { readonly hold?: boolean } = {}) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      let requests = 0;
      let release = (): void => undefined;
      const held = new Promise<void>((resolve) => {
        release = () => resolve();
      });
      const server = NodeHttp.createServer((_request, response) => {
        requests += 1;
        const send = () => {
          response.writeHead(200, {
            "content-type": "application/octet-stream",
            "content-length": String(ARTIFACT_BODY.byteLength),
          });
          response.end(Buffer.from(ARTIFACT_BODY));
        };
        if (options.hold === true) void held.then(send);
        else send();
      });
      await new Promise<void>((resolve) => {
        server.listen(0, "127.0.0.1", resolve);
      });
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      return {
        server,
        handle: {
          url: `http://127.0.0.1:${String(port)}/TinyTeX-1-windows.exe`,
          requests: () => requests,
          release: () => release(),
        } satisfies ArtifactServer,
      };
    }),
    ({ server, handle }) =>
      Effect.promise(async () => {
        handle.release();
        server.closeAllConnections();
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
        });
      }),
  );

const manifestFor = (input: {
  readonly url: string;
  readonly sha256?: string;
  /** Which pair the fixture asset is pinned for; every other pair stays null. */
  readonly platformArch?: TinyTexPlatformArch;
}): TinyTexManifest => {
  const asset = {
    fileName: "TinyTeX-1-windows.exe",
    url: input.url,
    sha256: input.sha256 ?? ARTIFACT_DIGEST,
    sizeBytes: ARTIFACT_BODY.byteLength,
    archive: "seven-zip-sfx" as const,
    executableRelativePath: EXECUTABLE_RELATIVE_PATH,
  };
  const platformArch = input.platformArch ?? "win32-x64";
  return {
    version: VERSION,
    assets: {
      "win32-x64": null,
      "win32-arm64": null,
      "darwin-x64": null,
      "darwin-arm64": null,
      "linux-x64": null,
      "linux-arm64": null,
      [platformArch]: asset,
    },
  };
};

const unpackerLayer = (input: {
  /** The first unpack fails this way; later ones succeed. */
  readonly firstUnpack?: "tar-fails" | "no-engine";
  readonly seen: Ref.Ref<ReadonlyArray<LatexArchiveUnpackInput>>;
  readonly unpackedBytes: Ref.Ref<string | null>;
}) =>
  Layer.effect(
    LatexArchiveUnpacker,
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      return LatexArchiveUnpacker.of({
        unpack: (unpackInput) =>
          Effect.gen(function* () {
            const attempt = (yield* Ref.updateAndGet(input.seen, (previous) => [
              ...previous,
              unpackInput,
            ])).length;
            if (attempt === 1 && input.firstUnpack === "tar-fails") {
              return yield* new LatexArchiveUnpackError({
                reason: "unpack-failed",
                detail:
                  "Scient could not unpack the LaTeX download: tar.exe: Error opening archive:\n  Unrecognized archive format",
              });
            }
            if (attempt === 1 && input.firstUnpack === "no-engine") return;
            // Reading the staged archive proves the download landed where the
            // unpacker was pointed, not merely that a file was created.
            const contents = yield* fileSystem
              .readFileString(unpackInput.archivePath)
              .pipe(Effect.orDie);
            yield* Ref.set(input.unpackedBytes, contents);
            const target = path.join(unpackInput.destination, EXECUTABLE_RELATIVE_PATH);
            yield* fileSystem
              .makeDirectory(path.dirname(target), { recursive: true })
              .pipe(Effect.orDie);
            yield* fileSystem.writeFileString(target, "engine").pipe(Effect.orDie);
          }),
      });
    }),
  );

const makeHarness = (
  input: {
    readonly server?: ArtifactServer;
    readonly hold?: boolean;
    readonly platformArch?: TinyTexPlatformArch;
    readonly sha256?: string;
    readonly platform?: NodeJS.Platform;
    readonly arch?: NodeJS.Architecture;
    readonly firstUnpack?: "tar-fails" | "no-engine";
    readonly engineValidationCode?: number;
    /** The eager collections fetch; everything asked for lands unless a test says otherwise. */
    readonly installPackages?: (
      request: LatexPackageInstallInput,
    ) => Effect.Effect<LatexPackageInstallResult>;
  } = {},
) =>
  Effect.gen(function* () {
    const server =
      input.server ?? (yield* startArtifactServer({ hold: input.hold === true })).handle;
    const manifest = manifestFor({ ...input, url: server.url });
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "scient-latex-managed-" });
    const latexDir = path.join(baseDir, "userdata", "latex");
    const paths = managedLatexPaths({ latexDir, join: path.join });
    const seen = yield* Ref.make<ReadonlyArray<LatexArchiveUnpackInput>>([]);
    const unpackedBytes = yield* Ref.make<string | null>(null);
    const packageRequests = yield* Ref.make<ReadonlyArray<LatexPackageInstallInput>>([]);
    const completion = yield* observeManagedInstall("LatexManagedToolchain.runInstall");
    // A probe only succeeds for a binary the fake unpacker put on disk.
    const { layer: processRunnerLayer, calls: processRequests } = yield* recordingRunner(
      (request) =>
        Effect.gen(function* () {
          const present = yield* fileSystem
            .exists(request.command)
            .pipe(Effect.orElseSucceed(() => false));
          if (!present) return yield* spawnFailure(request.command, request.args.length);
          return processOutput({
            stdout: LATEXMK_BANNER,
            code: ChildProcessSpawner.ExitCode(input.engineValidationCode ?? 0),
          });
        }),
    );

    const serviceLayer = Layer.effect(LatexManagedToolchain, makeManagedToolchain).pipe(
      Layer.provide(processRunnerLayer),
      Layer.provide(
        Layer.succeed(
          LatexPackageInstaller,
          LatexPackageInstaller.of({
            install: (request) =>
              Ref.update(packageRequests, (previous) => [...previous, request]).pipe(
                Effect.andThen(
                  (
                    input.installPackages ??
                    ((asked) => Effect.succeed({ installed: asked.packages, failed: [] }))
                  )(request),
                ),
              ),
            // The collections fetch names no file, so the visibility gate is
            // never reached from here.
            unresolvedFiles: () => Effect.succeed([]),
          }),
        ),
      ),
      Layer.provide(
        unpackerLayer({
          seen,
          unpackedBytes,
          ...(input.firstUnpack === undefined ? {} : { firstUnpack: input.firstUnpack }),
        }),
      ),
      Layer.provideMerge(
        Layer.effect(LatexToolchain, makeToolchain).pipe(Layer.provide(processRunnerLayer)),
      ),
      Layer.provideMerge(ServerConfig.layerTest(baseDir, baseDir)),
      Layer.provideMerge(NodeServices.layer),
      Layer.provide(Layer.succeed(HostProcess.Platform, input.platform ?? "win32")),
      Layer.provide(Layer.succeed(HostProcess.Architecture, input.arch ?? "x64")),
      Layer.provide(Layer.succeed(TinyTexManifestRef, manifest)),
      Layer.provideMerge(completion.layer),
    );

    const context = yield* Layer.build(serviceLayer);
    const managed = Context.get(context, LatexManagedToolchain);
    // Keep the completion tracer in scope when the installer forks its worker.
    const install = managed.install.pipe(Effect.provide(context));
    const awaitInstall = Effect.gen(function* () {
      while (true) {
        const state = yield* managed.status;
        if (state.state === "ready" || state.state === "failed") return state;
        if (state.state === "idle") return yield* Effect.die("No LaTeX install was requested.");
        yield* completion.awaitCompletion;
      }
    });

    return {
      server,
      fileSystem,
      path,
      managed,
      install,
      toolchain: Context.get(context, LatexToolchain),
      awaitInstall,
      installAndWait: install.pipe(Effect.andThen(awaitInstall)),
      paths,
      currentRoot: currentInstallRoot(paths.statePath),
      stagingEntries: fileSystem
        .readDirectory(paths.stagingRoot)
        .pipe(Effect.orElseSucceed(() => [])),
      enginePath: (root: string) => path.join(root, EXECUTABLE_RELATIVE_PATH),
      seen,
      unpackedBytes,
      packageRequests,
      processRequests,
    };
  });

/** The install discovery would use: the state file is the only thing that says. */
const currentInstallRoot = (statePath: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const contents = yield* fileSystem.readFileString(statePath).pipe(Effect.orDie);
    const record = yield* decodeManagedLatexInstallRecord(contents).pipe(Effect.orDie);
    return record.root;
  });

const forwardSlashes = (value: string) => value.replaceAll("\\", "/");

describe("artifactUrlRejection", () => {
  it("accepts the pinned release host and refuses anything else", () => {
    expect(
      artifactUrlRejection("https://github.com/rstudio/tinytex-releases/releases/download/x/y.exe"),
    ).toBeNull();
    expect(artifactUrlRejection("http://github.com/rstudio/x.exe")).toBe(
      "Downloads must use HTTPS.",
    );
    expect(artifactUrlRejection("https://example.com/x.exe")).toBe(
      "Downloads from example.com are not allowed.",
    );
    expect(artifactUrlRejection("https://user:pass@github.com/x.exe")).toBe(
      "A download address may not carry credentials.",
    );
    // The loopback exception exists only so this suite can drive the real path.
    expect(artifactUrlRejection("http://127.0.0.1:1234/x.exe")).toBeNull();
  });
});

describe("LatexManagedToolchain", () => {
  it.live("installs the pinned distribution and makes it the toolchain", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();

      expect(harness.managed.canInstall).toBe(true);

      // The engine is genuinely absent before the install.
      const before = yield* harness.toolchain.probe(false);
      expect(before.kind).toBeNull();

      const begun = yield* harness.install;
      expect(begun.state).toBe("downloading");
      expect(begun.version).toBe(VERSION);

      const finished = yield* harness.awaitInstall;
      expect(finished.state).toBe("ready");
      expect(finished.failureReason).toBeNull();
      expect(finished.version).toBe(VERSION);

      expect(yield* Ref.get(harness.unpackedBytes)).toBe(new TextDecoder().decode(ARTIFACT_BODY));

      expect(yield* harness.fileSystem.exists(harness.paths.statePath)).toBe(true);
      const installRoot = yield* harness.currentRoot;
      // One directory per install, under the managed root and nowhere else.
      const rootPrefix = `${forwardSlashes(harness.paths.managedRoot)}/tinytex-${VERSION}-`;
      expect(forwardSlashes(installRoot).startsWith(rootPrefix)).toBe(true);
      expect(forwardSlashes(installRoot).slice(rootPrefix.length)).toMatch(/^[0-9a-f]{8}$/u);
      const installedEngine = harness.enginePath(installRoot);
      expect(yield* harness.fileSystem.exists(installedEngine)).toBe(true);
      expect(yield* harness.stagingEntries).toEqual([]);

      // The install dropped the probe cache before reporting itself ready, so
      // the very next poll sees the engine without asking for a refresh.
      const after = yield* harness.toolchain.probe(false);
      expect(after.kind).toBe("latexmk");
      expect(after.source).toBe("scient-managed");
      expect(after.executable?.replaceAll("\\", "/")).toBe(installedEngine.replaceAll("\\", "/"));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("fetches the recommended collections before it reports itself ready", () =>
    Effect.gen(function* () {
      const hold = yield* Deferred.make<void>();
      // The toolchain publishes `installing-packages` before it calls the
      // installer, so the installer being entered is the receipt that the
      // phase is the published state.
      const entered = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        installPackages: (request) =>
          Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Deferred.await(hold)),
            Effect.as({ installed: request.packages, failed: [] }),
          ),
      });

      yield* harness.install;

      // The phase is reached only after the tree is in place and recorded,
      // so everything from here on can only add to a working install. The
      // installer is gated on `hold`, so the phase cannot have moved past
      // `installing-packages` by the time its entry receipt arrives.
      yield* Deferred.await(entered);
      const installing = yield* harness.managed.status;
      expect(installing.state).toBe("installing-packages");
      expect(yield* harness.fileSystem.exists(harness.paths.statePath)).toBe(true);

      const installRoot = yield* harness.currentRoot;
      expect(yield* Ref.get(harness.packageRequests)).toEqual([
        {
          packages: [
            "collection-latexrecommended",
            "collection-fontsrecommended",
            "collection-xetex",
            "collection-luatex",
            "fontspec",
            "polyglossia",
            "bidi",
          ],
          binDirectory: harness.path.dirname(harness.enginePath(installRoot)),
          timeout: "15 minutes",
        },
      ]);

      yield* Deferred.succeed(hold, undefined);
      const finished = yield* harness.awaitInstall;
      expect(finished.state).toBe("ready");
      expect(finished.packagesWarning).toBeUndefined();
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("uses the same one-click install path on pinned macOS and Linux targets", () =>
    Effect.gen(function* () {
      const { handle: server } = yield* startArtifactServer();
      for (const [platform, platformArch] of [
        ["darwin", "darwin-x64"],
        ["linux", "linux-x64"],
      ] as const) {
        const harness = yield* makeHarness({ server, platformArch, platform });
        expect(harness.managed.canInstall, platformArch).toBe(true);
        expect((yield* harness.installAndWait).state, platformArch).toBe("ready");

        const validation = (yield* Ref.get(harness.processRequests)).find(
          (request) => request.args.length === 1 && request.args[0] === "-v",
        );
        expect(validation?.command.replaceAll("\\", "/")).toContain(
          "/payload/TinyTeX/bin/windows/latexmk.exe",
        );
        expect(validation?.env?.PATH).toContain("payload");
      }
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("refuses to promote an engine that cannot be started", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        engineValidationCode: 1,
      });

      const finished = yield* harness.installAndWait;

      expect(finished.state).toBe("failed");
      expect(finished.failureReason).toBe("unpack-failed");
      expect(finished.failureStep).toBe("engine-failed");
      expect(finished.failureDetail).toMatch(/^The unpacked LaTeX engine did not run: /u);
      expect(yield* harness.fileSystem.exists(harness.paths.statePath)).toBe(false);
      expect(yield* harness.stagingEntries).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("still reports ready when the collections cannot be fetched", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        installPackages: (request) => Effect.succeed({ installed: [], failed: request.packages }),
      });

      const finished = yield* harness.installAndWait;

      // The engine works, and every build installs what it turns out to need,
      // so an unreachable repository is a note rather than a failed install.
      expect(finished.state).toBe("ready");
      expect(finished.failureReason).toBeNull();
      expect(finished.packagesWarning).toBe(
        "Some recommended LaTeX tools or packages could not be preinstalled; document packages may still install on first use.",
      );
      expect((yield* harness.toolchain.probe(false)).source).toBe("scient-managed");
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("puts a second install beside the first instead of over it", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();

      expect((yield* harness.installAndWait).state).toBe("ready");
      const first = yield* harness.currentRoot;

      expect((yield* harness.installAndWait).state).toBe("ready");
      const second = yield* harness.currentRoot;

      // Promoting the second install never reuses the first's path — removing
      // a tree in place is how a working install gets destroyed if an engine
      // still has it open, a removal Windows refuses halfway. The new tree
      // lands beside the old one and only the state file's pointer moves.
      expect(second).not.toBe(first);
      expect(yield* harness.fileSystem.exists(harness.enginePath(second))).toBe(true);
      expect(yield* harness.stagingEntries).toEqual([]);
      // What happens to the old tree afterward is the post-commit cleanup's
      // job (exercised on its own below): by the time the second install reports
      // itself ready, cleanup has already run and nothing in this fake
      // filesystem was holding the old tree open, so it is gone.
      expect(yield* harness.fileSystem.exists(harness.enginePath(first))).toBe(false);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("reclaims superseded managed installs after a successful promotion", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();

      // Two directories from installs this run never made — as if this
      // machine already had leftovers from earlier versions before cleanup
      // existed. Fake, not produced by an install, on purpose: cleanup must
      // reclaim whatever is on disk, not merely what this run remembers.
      const staleA = harness.path.join(harness.paths.managedRoot, "tinytex-2026.06-aaaaaaaa");
      const staleB = harness.path.join(harness.paths.managedRoot, "tinytex-2026.07-bbbbbbbb");
      yield* harness.fileSystem.makeDirectory(staleA, { recursive: true });
      yield* harness.fileSystem.writeFileString(harness.path.join(staleA, "marker"), "old");
      yield* harness.fileSystem.makeDirectory(staleB, { recursive: true });
      yield* harness.fileSystem.writeFileString(harness.path.join(staleB, "marker"), "older");

      expect((yield* harness.installAndWait).state).toBe("ready");
      const current = yield* harness.currentRoot;

      // Both fakes are gone, and only the tree the state file now names is
      // left — nothing here trusts what this run remembers over what the
      // state file actually says.
      expect(yield* harness.fileSystem.exists(staleA)).toBe(false);
      expect(yield* harness.fileSystem.exists(staleB)).toBe(false);
      expect(yield* harness.fileSystem.exists(harness.enginePath(current))).toBe(true);

      const entries = yield* harness.fileSystem.readDirectory(harness.paths.managedRoot);
      const versionDirectories = entries.filter((entry) => entry.startsWith("tinytex-"));
      expect(versionDirectories).toEqual([harness.path.join(current).split(/[\\/]/u).at(-1)]);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("discards a download whose digest is not the pinned one", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        sha256: "b".repeat(64),
      });

      const finished = yield* harness.installAndWait;

      expect(finished.state).toBe("failed");
      expect(finished.failureReason).toBe("checksum-mismatch");
      // Nothing was unpacked, and the partial download did not survive.
      expect(yield* Ref.get(harness.seen)).toEqual([]);
      expect(yield* harness.stagingEntries).toEqual([]);
      expect(yield* harness.fileSystem.exists(harness.paths.statePath)).toBe(false);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("answers a second request with the install already running", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ hold: true });

      const first = yield* harness.install;
      const second = yield* harness.install;

      expect(first.state).toBe("downloading");
      expect(second.state).toBe("downloading");
      expect(second.updatedAtEpochMs).toBe(first.updatedAtEpochMs);

      harness.server.release();
      const finished = yield* harness.awaitInstall;
      expect(finished.state).toBe("ready");
      // One install ran, so the artifact was fetched once.
      expect(harness.server.requests()).toBe(1);
      expect(yield* Ref.get(harness.seen)).toHaveLength(1);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live(
    "refuses on an architecture Scient has pinned nothing for, even on a pinned platform",
    () =>
      Effect.gen(function* () {
        // win32-x64 is pinned; win32-arm64 is not. The platform matching is not
        // enough on its own — an Arm64 Windows machine must never be told it can
        // install the x64 bundle.
        const harness = yield* makeHarness({
          platformArch: "win32-x64",
          platform: "win32",
          arch: "arm64",
        });

        expect(harness.managed.canInstall).toBe(false);
        expect(harness.managed.downloadBytes).toBeNull();
        const refused = yield* harness.install;

        expect(refused.state).toBe("failed");
        expect(refused.failureReason).toBe("unsupported-platform");
        expect(harness.server.requests()).toBe(0);
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("says which unpack step failed, in one line, and forgets it on the next try", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        firstUnpack: "tar-fails",
      });

      const failed = yield* harness.installAndWait;
      expect(failed).toMatchObject({
        state: "failed",
        failureReason: "unpack-failed",
        failureStep: "extract",
        failureDetail:
          "Scient could not unpack the LaTeX download: tar.exe: Error opening archive: Unrecognized archive format",
      });

      const retried = yield* harness.installAndWait;
      expect(retried.state).toBe("ready");
      expect(retried).not.toHaveProperty("failureStep");
      expect(retried).not.toHaveProperty("failureDetail");
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("tells an archive without the engine apart from one that could not be opened", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        firstUnpack: "no-engine",
      });

      expect(yield* harness.installAndWait).toMatchObject({
        state: "failed",
        failureReason: "unpack-failed",
        failureStep: "engine-missing",
      });
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});
