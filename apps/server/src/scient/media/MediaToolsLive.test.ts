// oxlint-disable effecttsgo/node-builtin-import -- The install is exercised against a local HTTP server serving a real tar.gz fixture.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerConfig from "../../config.ts";
import { AnalyticsService } from "../../telemetry/AnalyticsService.ts";
import { MediaTools } from "./MediaTools.ts";
import * as MediaToolsLive from "./MediaToolsLive.ts";
import {
  MediaToolsManifestRef,
  type MediaToolsManifest,
  type MediaToolsPlatformArch,
} from "./mediaToolsManifest.ts";
import { makeTestAnalytics } from "../../../testkit/AnalyticsFixtures.ts";

const HOST_PLATFORM = HostProcess.Platform.defaultValue();
const HOST_ARCH = HostProcess.Architecture.defaultValue();
const HOST_PAIR = `${HOST_PLATFORM}-${HOST_ARCH}` as MediaToolsPlatformArch;
const RELEASE = "9.0.3-scient1";

const ensureOf = Effect.gen(function* () {
  return yield* (yield* MediaTools).ensure;
});

const mediaDirOf = Effect.gen(function* () {
  return NodePath.join((yield* ServerConfig.ServerConfig).stateDir, "media-tools");
});

const temporaryDirectory = (prefix: string) =>
  Effect.acquireRelease(
    Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix))),
    (directory) => Effect.sync(() => NodeFS.rmSync(directory, { recursive: true, force: true })),
  );

/** Stand-ins that answer `-version` the way the pinned build does. */
function writePrograms(directory: string, release: string, mode: number) {
  for (const program of ["ffmpeg", "ffprobe"]) {
    NodeFS.writeFileSync(
      NodePath.join(directory, program),
      `#!/bin/sh\necho "${program} version ${release} Copyright (c) the FFmpeg developers"\n`,
      { mode },
    );
  }
}

/** A release-shaped archive: `./ffmpeg` and `./ffprobe` at the top level. */
function makeArchive(release: string): Uint8Array {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-media-fixture-"));
  try {
    const tree = NodePath.join(dir, "tree");
    NodeFS.mkdirSync(tree);
    // Packed without the execute bit: the install must make the programs runnable itself.
    writePrograms(tree, release, 0o644);
    NodeFS.writeFileSync(NodePath.join(tree, "LICENSE.ffmpeg.txt"), "LGPL\n");
    const archive = NodePath.join(dir, "tools.tar.gz");
    NodeChildProcess.execFileSync("tar", ["-czf", archive, "-C", tree, "."]);
    return new Uint8Array(NodeFS.readFileSync(archive));
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
}

const sha256 = (bytes: Uint8Array) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");

const GOOD_ARCHIVE = makeArchive(RELEASE);

const startArtifactServer = (archive: Uint8Array = GOOD_ARCHIVE) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      let requests = 0;
      const server = NodeHttp.createServer((_request, response) => {
        requests += 1;
        response.writeHead(200, {
          "content-type": "application/octet-stream",
          "content-length": String(archive.byteLength),
        });
        response.end(Buffer.from(archive));
      });
      const listening = Promise.withResolvers<void>();
      server.listen(0, "127.0.0.1", () => listening.resolve());
      await listening.promise;
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      return {
        server,
        url: `http://127.0.0.1:${String(port)}/tools.tar.gz`,
        requests: () => requests,
      };
    }),
    ({ server }) =>
      Effect.promise(async () => {
        server.closeAllConnections();
        const closed = Promise.withResolvers<void>();
        server.close(() => closed.resolve());
        await closed.promise;
      }),
  );

const manifestFor = (url: string, archive: Uint8Array = GOOD_ARCHIVE): MediaToolsManifest => ({
  release: RELEASE,
  assets: {
    "win32-x64": null,
    "win32-arm64": null,
    "darwin-x64": null,
    "darwin-arm64": null,
    "linux-x64": null,
    "linux-arm64": null,
    [HOST_PAIR]: {
      fileName: "tools.tar.gz",
      url,
      sha256: sha256(archive),
      sizeBytes: archive.byteLength,
    },
  },
});

/** The live layer over a temp state directory, with `PATH` as given. */
const liveLayer = (input: {
  readonly baseDir: string;
  readonly manifest: MediaToolsManifest;
  readonly environment: NodeJS.ProcessEnv;
}) =>
  MediaToolsLive.layer.pipe(
    Layer.provideMerge(ServerConfig.layerTest(input.baseDir, input.baseDir)),
    Layer.provideMerge(NodeServices.layer),
    Layer.provide(Layer.succeed(HostProcess.Environment, input.environment)),
    Layer.provide(Layer.succeed(MediaToolsManifestRef, input.manifest)),
  );

describe.skipIf(HOST_PLATFORM === "win32")("MediaToolsLive", () => {
  it.live("downloads Scient's copy once when the computer has no FFmpeg", () =>
    Effect.gen(function* () {
      const baseDir = yield* temporaryDirectory("scient-media-state-");
      const emptyPath = yield* temporaryDirectory("scient-media-path-");
      const artifacts = yield* startArtifactServer();
      const layer = liveLayer({
        baseDir,
        manifest: manifestFor(artifacts.url),
        environment: { PATH: emptyPath },
      });
      const { before, concurrent, after, mediaDir } = yield* Effect.gen(function* () {
        const media = yield* MediaTools;
        const before = yield* media.current;
        const concurrent = yield* Effect.all([media.ensure, media.ensure], {
          concurrency: "unbounded",
        });
        const after = yield* media.current;
        return { before, concurrent, after, mediaDir: yield* mediaDirOf };
      }).pipe(Effect.provide(layer));

      expect(Option.isNone(before)).toBe(true);
      const [first, second] = concurrent;
      expect(first.source).toBe("scient");
      expect(second).toEqual(first);
      expect(first.ffmpeg.startsWith(`${mediaDir}${NodePath.sep}tools-${RELEASE}-`)).toBe(true);
      expect(NodePath.dirname(first.ffprobe)).toBe(NodePath.dirname(first.ffmpeg));
      expect(
        NodeChildProcess.execFileSync(first.ffprobe, ["-version"], { encoding: "utf8" }),
      ).toContain(`ffprobe version ${RELEASE}`);
      expect(Option.getOrUndefined(after)).toEqual(first);
      expect(artifacts.requests()).toBe(1);

      // A restarted server finds the recorded install and downloads nothing.
      const reused = yield* ensureOf.pipe(Effect.provide(layer));
      expect(reused).toEqual(first);
      expect(artifacts.requests()).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.live("prefers the computer's own FFmpeg and downloads nothing", () =>
    Effect.gen(function* () {
      const baseDir = yield* temporaryDirectory("scient-media-state-");
      const systemPath = yield* temporaryDirectory("scient-media-path-");
      writePrograms(systemPath, "7.1", 0o755);
      const artifacts = yield* startArtifactServer();
      const tools = yield* ensureOf.pipe(
        Effect.provide(
          liveLayer({
            baseDir,
            manifest: manifestFor(artifacts.url),
            environment: { PATH: systemPath },
          }),
        ),
      );
      expect(tools).toEqual({ ffmpeg: "ffmpeg", ffprobe: "ffprobe", source: "system" });
      expect(artifacts.requests()).toBe(0);
    }).pipe(Effect.scoped),
  );

  it.live("uses a configured FFmpeg with the FFprobe beside it", () =>
    Effect.gen(function* () {
      const baseDir = yield* temporaryDirectory("scient-media-state-");
      const emptyPath = yield* temporaryDirectory("scient-media-path-");
      const artifacts = yield* startArtifactServer();
      const tools = yield* ensureOf.pipe(
        Effect.provide(
          liveLayer({
            baseDir,
            manifest: manifestFor(artifacts.url),
            environment: { PATH: emptyPath, SERVE_EMU_FFMPEG: "/opt/media/bin/ffmpeg" },
          }),
        ),
      );
      expect(tools).toEqual({
        ffmpeg: "/opt/media/bin/ffmpeg",
        ffprobe: "/opt/media/bin/ffprobe",
        source: "configured",
      });
      expect(artifacts.requests()).toBe(0);
    }).pipe(Effect.scoped),
  );

  it.live("rejects a download that is not the pinned archive, and keeps nothing", () =>
    Effect.gen(function* () {
      const baseDir = yield* temporaryDirectory("scient-media-state-");
      const emptyPath = yield* temporaryDirectory("scient-media-path-");
      const other = makeArchive(RELEASE);
      other[other.length - 1] = (other[other.length - 1]! + 1) % 256;
      const artifacts = yield* startArtifactServer(other);
      const { error, mediaDir } = yield* Effect.gen(function* () {
        return { error: yield* Effect.flip(ensureOf), mediaDir: yield* mediaDirOf };
      }).pipe(
        Effect.provide(
          liveLayer({
            baseDir,
            manifest: manifestFor(artifacts.url),
            environment: { PATH: emptyPath },
          }),
        ),
      );
      expect(error.reason).toBe("install-failed");
      expect(error.message).toContain("was not the file Scient expected");
      expect(NodeFS.readdirSync(mediaDir).filter((entry) => entry !== ".staging")).toEqual([]);
      expect(NodeFS.readdirSync(NodePath.join(mediaDir, ".staging"))).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.live("records each download of Scient's copy and the step a failed one stopped at", () =>
    Effect.gen(function* () {
      const baseDir = yield* temporaryDirectory("scient-media-state-");
      const emptyPath = yield* temporaryDirectory("scient-media-path-");
      const other = makeArchive(RELEASE);
      other[other.length - 1] = (other[other.length - 1]! + 1) % 256;
      const artifacts = yield* startArtifactServer(other);
      const recorded: Array<Readonly<Record<string, unknown>> | undefined> = [];
      yield* Effect.flip(ensureOf).pipe(
        Effect.provide(
          liveLayer({
            baseDir,
            manifest: manifestFor(artifacts.url),
            environment: { PATH: emptyPath },
          }),
        ),
        Effect.provideService(
          AnalyticsService,
          AnalyticsService.of({
            ...makeTestAnalytics(),
            record: (_name, properties) =>
              Effect.sync(() => {
                recorded.push(properties);
                return true;
              }),
            flush: Effect.void,
          }),
        ),
      );
      expect(recorded).toEqual([
        {
          feature: "media_tools.install",
          outcome: "error",
          failureClass: "verify",
          durationMs: expect.any(Number),
        },
      ]);
    }).pipe(Effect.scoped),
  );

  it.live("refuses programs that are not the pinned release", () =>
    Effect.gen(function* () {
      const baseDir = yield* temporaryDirectory("scient-media-state-");
      const emptyPath = yield* temporaryDirectory("scient-media-path-");
      const stale = makeArchive("8.0");
      const artifacts = yield* startArtifactServer(stale);
      const error = yield* ensureOf.pipe(
        Effect.flip,
        Effect.provide(
          liveLayer({
            baseDir,
            manifest: manifestFor(artifacts.url, stale),
            environment: { PATH: emptyPath },
          }),
        ),
      );
      expect(error.reason).toBe("install-failed");
    }).pipe(Effect.scoped),
  );

  it.live("reports a platform without a pinned build without downloading", () =>
    Effect.gen(function* () {
      const baseDir = yield* temporaryDirectory("scient-media-state-");
      const emptyPath = yield* temporaryDirectory("scient-media-path-");
      const artifacts = yield* startArtifactServer();
      const manifest = manifestFor(artifacts.url);
      const { installable, error } = yield* Effect.gen(function* () {
        const media = yield* MediaTools;
        return { installable: media.installable, error: yield* Effect.flip(media.ensure) };
      }).pipe(
        Effect.provide(
          liveLayer({
            baseDir,
            manifest: { ...manifest, assets: { ...manifest.assets, [HOST_PAIR]: null } },
            environment: { PATH: emptyPath },
          }),
        ),
      );
      expect(installable).toBe(false);
      expect(error.reason).toBe("unsupported-platform");
      expect(artifacts.requests()).toBe(0);
    }).pipe(Effect.scoped),
  );
});

describe("configuredTools", () => {
  it("finds FFprobe beside an absolute FFmpeg on every platform", () => {
    expect(MediaToolsLive.configuredTools("C:\\Tools\\ffmpeg.exe")?.ffprobe).toBe(
      "C:\\Tools\\ffprobe.exe",
    );
    expect(MediaToolsLive.configuredTools("ffmpeg")?.ffprobe).toBe("ffprobe");
    expect(MediaToolsLive.configuredTools("  ")).toBeNull();
  });

  it("matches only the pinned release banner", () => {
    const banner = "ffmpeg version 9.0.3-scient1 Copyright (c) 2000-2026 the FFmpeg developers";
    expect(MediaToolsLive.reportsRelease(banner, "ffmpeg", RELEASE)).toBe(true);
    expect(MediaToolsLive.reportsRelease(banner, "ffmpeg", "9.0.3-scient2")).toBe(false);
    expect(MediaToolsLive.reportsRelease(banner, "ffprobe", RELEASE)).toBe(false);
  });
});
