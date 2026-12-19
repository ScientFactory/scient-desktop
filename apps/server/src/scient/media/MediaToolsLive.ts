// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch-in-effect -- The reviewed download boundary for Scient's pinned media tools, as for wacli and Pandoc: a streamed body under a host allowlist over compile-time-constant URLs, hashed by the host.
/**
 * The order is the configured FFmpeg (SERVE_EMU_FFMPEG), then FFmpeg on PATH, then Scient's own
 * copy, downloaded on first use. Size and SHA-256 are checked before unpacking, and both
 * programs' `-version` before the record (the commit point) names a tree, so a failed install
 * keeps the previous one. One install at a time.
 */
import * as NodeCrypto from "node:crypto";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../config.ts";
import { AnalyticsService } from "../../telemetry/AnalyticsService.ts";
import { runMediaTool } from "../../transcription/subtitleMedia.ts";
import { artifactUrlRejection } from "../latex/LatexManagedToolchain.ts";
import * as PandocArchiveUnpacker from "../pandoc/PandocArchiveUnpacker.ts";
import { MediaTools, MediaToolsError, type MediaToolPaths } from "./MediaTools.ts";
import {
  MEDIA_TOOLS_ALLOWED_HOSTS,
  MediaToolsManifestRef,
  resolveMediaToolsAsset,
  type MediaToolsAsset,
} from "./mediaToolsManifest.ts";

const MAX_REDIRECTS = 5;
/** Ceiling over the whole install: download, unpack and the version checks. */
const INSTALL_TIMEOUT = "5 minutes";
const VERSION_CHECK_TIMEOUT_MS = 15_000;
/** A PATH lookup that failed is tried again after this, so a newly installed FFmpeg is found. */
const SYSTEM_RETRY = Duration.seconds(30);
const INSTALL_DIR_PREFIX = "tools-";
const RECORD_FILE = "install.json";

const InstallRecord = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  release: Schema.String.check(Schema.isNonEmpty()),
  /** The pinned archive digest the tree was unpacked from. */
  sha256: Schema.String.check(Schema.isNonEmpty()),
  installedAtEpochMs: Schema.Number,
  /** Absolute path of the unpacked tree. */
  root: Schema.String.check(Schema.isNonEmpty()),
});
const InstallRecordJson = Schema.fromJsonString(InstallRecord);
const decodeRecord = Schema.decodeUnknownEffect(InstallRecordJson);
const encodeRecord = Schema.encodeEffect(InstallRecordJson);

const DOWNLOAD_FAILED =
  "Scient could not download its audio tools. Check your internet connection and try again.";
const DOWNLOAD_MISMATCH =
  "The audio tools download was not the file Scient expected, so it was not installed. Try again later.";
const SETUP_FAILED = "Scient could not set up its audio tools on this computer. Try again.";

/** `message` is what the person sees; `detail` goes only to the log. */
class InstallStepFailure extends Schema.TaggedError<InstallStepFailure>()("InstallStepFailure", {
  message: Schema.String,
  detail: Schema.String,
}) {}

const failStep = (message: string, detail: string) =>
  Effect.fail(new InstallStepFailure({ message, detail }));

const INSTALL_TIMED_OUT =
  "Downloading Scient's audio tools took too long and was stopped. Try again.";

/** The step a failed install stopped at, read from the fixed message the person sees. */
function mediaToolsInstallStep(message: string): string {
  if (message === DOWNLOAD_FAILED) return "download";
  if (message === DOWNLOAD_MISMATCH) return "verify";
  if (message === INSTALL_TIMED_OUT) return "timeout";
  return message === SETUP_FAILED ? "setup" : "unknown";
}

function executableNames(platform: NodeJS.Platform) {
  const suffix = platform === "win32" ? ".exe" : "";
  return { ffmpeg: `ffmpeg${suffix}`, ffprobe: `ffprobe${suffix}` };
}

/** FFprobe beside a configured absolute FFmpeg, as transcription already looks for it. */
export function configuredTools(value: string | undefined): MediaToolPaths | null {
  const ffmpeg = value?.trim();
  if (!ffmpeg) return null;
  const sibling = ffmpeg.replace(/ffmpeg(\.exe)?$/iu, "ffprobe$1");
  return {
    ffmpeg,
    // A path, Windows or POSIX, has FFprobe beside it; a bare name is looked up on PATH.
    ffprobe: /[\\/]/u.test(ffmpeg) && sibling !== ffmpeg ? sibling : "ffprobe",
    source: "configured",
  };
}

/** `ffmpeg -version` starts with the program's name and the pinned release. */
export function reportsRelease(stdout: string, program: string, release: string): boolean {
  return stdout.startsWith(`${program} version ${release} `);
}

/** A tampered record cannot point the server at an executable outside the install directory. */
function isContained(root: string, directory: string, resolve: (path: string) => string): boolean {
  const resolvedRoot = resolve(root).replaceAll("\\", "/");
  const resolvedDirectory = resolve(directory).replaceAll("\\", "/").replace(/\/$/u, "");
  return resolvedRoot.startsWith(`${resolvedDirectory}/`);
}

const make = Effect.gen(function* () {
  const manifest = yield* MediaToolsManifestRef;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const unpacker = yield* PandocArchiveUnpacker.PandocArchiveUnpacker;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const asset = resolveMediaToolsAsset(platform, yield* HostProcess.Architecture, manifest);
  const names = executableNames(platform);
  const analytics = Option.getOrUndefined(yield* Effect.serviceOption(AnalyticsService));
  /** One download of Scient's FFmpeg: whether it worked, the step it failed at, how long it took. */
  const observeInstall = <A>(effect: Effect.Effect<A, MediaToolsError>) =>
    analytics === undefined
      ? effect
      : Effect.flatMap(Clock.currentTimeMillis, (startedAt) =>
          effect.pipe(
            Effect.onExit((exit) =>
              Effect.flatMap(Clock.currentTimeMillis, (endedAt) =>
                analytics
                  .record("feature.used", {
                    feature: "media_tools.install",
                    outcome: Exit.isSuccess(exit)
                      ? "ok"
                      : Exit.hasInterrupts(exit)
                        ? "cancelled"
                        : "error",
                    ...Exit.match(exit, {
                      onSuccess: () => ({}),
                      onFailure: (cause) => {
                        const error = Option.getOrUndefined(Cause.findErrorOption(cause));
                        return error === undefined
                          ? {}
                          : { failureClass: mediaToolsInstallStep(error.message) };
                      },
                    }),
                    durationMs: Math.max(0, endedAt - startedAt),
                  })
                  .pipe(Effect.ignoreCause),
              ),
            ),
          ),
        );

  const directory = path.join(config.stateDir, "media-tools");
  const recordPath = path.join(directory, RECORD_FILE);
  // Dot-prefixed so a half-finished install is never mistaken for an install.
  const stagingRoot = path.join(directory, ".staging");
  const gate = yield* Semaphore.make(1);

  const runsWithVersion = (command: string, program: string, release?: string) =>
    Effect.tryPromise({
      try: (signal) =>
        runMediaTool(command, ["-version"], {
          signal: AbortSignal.any([signal, AbortSignal.timeout(VERSION_CHECK_TIMEOUT_MS)]),
          env: environment,
        }),
      // Missing, not executable, crashed or too slow: all mean this FFmpeg cannot be used.
      catch: () => null,
    }).pipe(
      Effect.map(({ stdout }) =>
        release === undefined ? true : reportsRelease(String(stdout), program, release),
      ),
      Effect.orElseSucceed(() => false),
    );

  const system = yield* Effect.cachedWithTTL(
    Effect.gen(function* () {
      if (!(yield* runsWithVersion("ffmpeg", "ffmpeg"))) return yield* Effect.fail(null);
      return { ffmpeg: "ffmpeg", ffprobe: "ffprobe", source: "system" } as const;
    }),
    (exit) => (Exit.isSuccess(exit) ? Duration.infinity : SYSTEM_RETRY),
  );

  /** The recorded install, or `null` when it is missing, stale, outside the directory or gone. */
  const installed = Effect.fn("MediaTools.installed")(function* (pinned: MediaToolsAsset) {
    const contents = yield* fileSystem
      .readFileString(recordPath)
      .pipe(Effect.orElseSucceed(() => null));
    if (contents === null) return null;
    const record = yield* decodeRecord(contents).pipe(Effect.orElseSucceed(() => null));
    if (
      record === null ||
      record.release !== manifest.release ||
      record.sha256 !== pinned.sha256 ||
      !isContained(record.root, directory, path.resolve)
    ) {
      return null;
    }
    const tools = {
      ffmpeg: path.join(record.root, names.ffmpeg),
      ffprobe: path.join(record.root, names.ffprobe),
      source: "scient",
    } as const;
    for (const executable of [tools.ffmpeg, tools.ffprobe]) {
      const present = yield* fileSystem.exists(executable).pipe(Effect.orElseSucceed(() => false));
      if (!present) return null;
    }
    return tools;
  });

  const openArtifact = Effect.fn("MediaTools.openArtifact")(function* (url: string) {
    let current = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const rejection = artifactUrlRejection(current, MEDIA_TOOLS_ALLOWED_HOSTS);
      if (rejection !== null) return yield* failStep(DOWNLOAD_FAILED, rejection);
      const response = yield* Effect.tryPromise({
        try: (signal) => fetch(current, { redirect: "manual", signal }),
        catch: (cause) =>
          new InstallStepFailure({ message: DOWNLOAD_FAILED, detail: String(cause) }),
      });
      if (response.status < 300 || response.status >= 400) return response;
      const location = response.headers.get("location");
      yield* Effect.promise(async () => {
        await response.body?.cancel().catch(() => undefined);
      });
      if (location === null) return yield* failStep(DOWNLOAD_FAILED, "redirect without location");
      current = new URL(location, current).href;
    }
    return yield* failStep(DOWNLOAD_FAILED, "too many redirects");
  });

  /** Streams the archive to `destination`, checking its size and digest on the way. */
  const download = Effect.fn("MediaTools.download")(function* (
    pinned: MediaToolsAsset,
    destination: string,
  ) {
    const response = yield* openArtifact(pinned.url);
    const body = response.body;
    const declared = Number.parseInt(response.headers.get("content-length") ?? "", 10);
    const declaredMismatch = Number.isSafeInteger(declared) && declared !== pinned.sizeBytes;
    if (!response.ok || body === null || declaredMismatch) {
      yield* Effect.promise(async () => {
        await response.body?.cancel().catch(() => undefined);
      });
      return yield* declaredMismatch
        ? failStep(DOWNLOAD_MISMATCH, `declared ${String(declared)} bytes`)
        : failStep(DOWNLOAD_FAILED, `HTTP ${String(response.status)}`);
    }
    const hash = NodeCrypto.createHash("sha256");
    const receivedRef = yield* Ref.make(0);
    yield* Stream.fromReadableStream<Uint8Array, InstallStepFailure>({
      evaluate: () => body,
      onError: (cause) =>
        new InstallStepFailure({ message: DOWNLOAD_FAILED, detail: String(cause) }),
    }).pipe(
      Stream.tap((chunk) =>
        Effect.gen(function* () {
          const received = yield* Ref.updateAndGet(receivedRef, (total) => total + chunk.length);
          if (received > pinned.sizeBytes) {
            return yield* failStep(DOWNLOAD_MISMATCH, "larger than pinned");
          }
          hash.update(chunk);
        }),
      ),
      Stream.run(fileSystem.sink(destination, { flag: "wx" })),
    );
    const received = yield* Ref.get(receivedRef);
    if (received !== pinned.sizeBytes) {
      return yield* failStep(DOWNLOAD_MISMATCH, `received ${String(received)} bytes`);
    }
    const digest = hash.digest("hex");
    if (digest !== pinned.sha256.toLowerCase()) {
      return yield* failStep(DOWNLOAD_MISMATCH, `sha256 ${digest}`);
    }
  });

  /** Unpacks into `payloadPath` and proves both programs start and are the pinned release. */
  const unpackAndVerify = Effect.fn("MediaTools.unpackAndVerify")(function* (
    archivePath: string,
    payloadPath: string,
  ) {
    yield* fileSystem.makeDirectory(payloadPath, { recursive: true });
    yield* unpacker
      .unpack({ archivePath, destination: payloadPath, archive: "tar-gz" })
      .pipe(Effect.catch((cause) => failStep(SETUP_FAILED, cause.detail)));
    for (const [program, file] of [
      ["ffmpeg", names.ffmpeg],
      ["ffprobe", names.ffprobe],
    ] as const) {
      const executable = path.join(payloadPath, file);
      const present = yield* fileSystem.exists(executable).pipe(Effect.orElseSucceed(() => false));
      if (!present) return yield* failStep(SETUP_FAILED, `archive has no ${file}`);
      if (platform !== "win32") yield* fileSystem.chmod(executable, 0o755);
      if (!(yield* runsWithVersion(executable, program, manifest.release))) {
        return yield* failStep(SETUP_FAILED, `${program} failed its version check`);
      }
    }
  });

  /** Moves the verified tree into place and commits it by writing the record. */
  const activate = Effect.fn("MediaTools.activate")(function* (
    pinned: MediaToolsAsset,
    payloadPath: string,
  ) {
    const root = path.join(
      directory,
      `${INSTALL_DIR_PREFIX}${manifest.release}-${NodeCrypto.randomUUID().slice(0, 8)}`,
    );
    yield* fileSystem.rename(payloadPath, root);
    const contents = yield* encodeRecord({
      schemaVersion: 1,
      release: manifest.release,
      sha256: pinned.sha256,
      installedAtEpochMs: yield* Clock.currentTimeMillis,
      root,
    }).pipe(Effect.orDie);
    yield* writeFileStringAtomically({ filePath: recordPath, contents }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
    return root;
  });

  /** Best-effort removal of trees the record no longer names; a busy one waits for next time. */
  const removeSuperseded = (keep: string) =>
    fileSystem.readDirectory(directory).pipe(
      Effect.flatMap((entries) =>
        Effect.forEach(
          entries.filter((entry) => entry.startsWith(INSTALL_DIR_PREFIX)),
          (entry) => {
            const candidate = path.join(directory, entry);
            return candidate === keep
              ? Effect.void
              : fileSystem.remove(candidate, { recursive: true, force: true });
          },
          { discard: true, concurrency: 1 },
        ),
      ),
      Effect.ignoreCause,
    );

  const install = Effect.fn("MediaTools.install")(
    function* (pinned: MediaToolsAsset) {
      // Only this process's gated install uses staging, so anything left there is a crash's.
      yield* fileSystem
        .remove(stagingRoot, { recursive: true, force: true })
        .pipe(Effect.ignoreCause);
      yield* fileSystem.makeDirectory(stagingRoot, { recursive: true });
      const staging = yield* fileSystem.makeTempDirectory({
        directory: stagingRoot,
        prefix: "install-",
      });
      const root = yield* Effect.gen(function* () {
        const archivePath = path.join(staging, pinned.fileName);
        const payloadPath = path.join(staging, "payload");
        yield* download(pinned, archivePath);
        yield* unpackAndVerify(archivePath, payloadPath);
        return yield* activate(pinned, payloadPath);
      }).pipe(
        Effect.ensuring(
          fileSystem.remove(staging, { recursive: true, force: true }).pipe(Effect.ignoreCause),
        ),
      );
      yield* removeSuperseded(root);
      return {
        ffmpeg: path.join(root, names.ffmpeg),
        ffprobe: path.join(root, names.ffprobe),
        source: "scient",
      } as const;
    },
    (effect) =>
      effect.pipe(
        Effect.catchTags({
          PlatformError: (cause) => failStep(SETUP_FAILED, cause.message),
        }),
        Effect.timeoutOption(INSTALL_TIMEOUT),
        Effect.flatMap(
          Option.match({
            onNone: () => failStep(INSTALL_TIMED_OUT, "timed out"),
            onSome: Effect.succeed,
          }),
        ),
        Effect.tapError((failure) =>
          Effect.logWarning("scient media tools: install failed", { detail: failure.detail }),
        ),
        Effect.mapError(
          (failure) => new MediaToolsError({ reason: "install-failed", message: failure.message }),
        ),
      ),
  );

  const configured = configuredTools(environment.SERVE_EMU_FFMPEG);
  const current: MediaTools["Service"]["current"] = Effect.gen(function* () {
    if (configured) return Option.some<MediaToolPaths>(configured);
    const found = yield* system.pipe(Effect.option);
    if (Option.isSome(found)) return found;
    return Option.fromNullishOr(asset ? yield* installed(asset) : null);
  });

  const ensure: MediaTools["Service"]["ensure"] = Effect.gen(function* () {
    const ready = yield* current;
    if (Option.isSome(ready)) return ready.value;
    if (!asset) {
      return yield* new MediaToolsError({
        reason: "unsupported-platform",
        message:
          "Scient has no audio tools for this computer yet. Install FFmpeg on the computer running Scient and try again.",
      });
    }
    return yield* gate.withPermits(1)(
      Effect.gen(function* () {
        // A caller that waited on the gate finds the install the previous holder made.
        const found = yield* installed(asset);
        return found ?? (yield* observeInstall(install(asset)));
      }),
    );
  });

  return MediaTools.of({ installable: configured !== null || asset !== null, current, ensure });
});

export const layer = Layer.effect(MediaTools, make).pipe(
  Layer.provide(PandocArchiveUnpacker.layer),
);
