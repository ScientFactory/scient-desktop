// @effect-diagnostics nodeBuiltinImport:off -- the tests hash and generate bytes with node:crypto.
import * as NodeCrypto from "node:crypto";
import * as PlatformNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  ATTACHMENT_UPLOAD_URL_TTL_MS,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  SCIENT_CHUNKED_UPLOAD_CHUNK_BYTES,
  SCIENT_CHUNKED_UPLOAD_ROUTE_PREFIX,
  SCIENT_CHUNKED_UPLOAD_SESSION_IDLE_MS,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as References from "effect/References";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientRequest, HttpRouter } from "effect/http";

import * as AssetSigner from "../../assets/AssetSigner.ts";
import {
  ATTACHMENT_UPLOAD_ROUTE_PREFIX,
  FreeDiskBytes,
  issueAttachmentUploadUrl,
  storeAttachmentUpload,
  validateAttachmentUploadToken,
} from "../../assets/AttachmentUpload.ts";
import { resolveAttachmentPathById } from "../../attachmentStore.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as DocumentText from "../../provider/DocumentText.ts";
import {
  type ChunkedAttachmentUploads,
  chunkedAttachmentUploadRouteLayer,
  makeChunkedAttachmentUploads,
} from "./ChunkedAttachmentUpload.ts";

const CHUNK = SCIENT_CHUNKED_UPLOAD_CHUNK_BYTES;
const GiB = 1024 ** 3;

const layerTest = AssetSigner.layer.pipe(
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-chunked-upload-" })),
  Layer.provideMerge(
    DocumentText.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, PlatformNodeCrypto.layer)),
    ),
  ),
);

const sha256 = (bytes: Uint8Array) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");

const chunkOf = (file: Uint8Array, index: number) =>
  file.subarray(index * CHUNK, Math.min(file.byteLength, (index + 1) * CHUNK));

const mint = Effect.fn(function* (sizeBytes: number) {
  const issued = yield* issueAttachmentUploadUrl({
    type: "file",
    name: "recording.mp4",
    mimeType: "video/mp4",
    sizeBytes,
  });
  return {
    attachmentId: issued.attachmentId,
    token: issued.relativeUrl.slice(`${ATTACHMENT_UPLOAD_ROUTE_PREFIX}/`.length),
  };
});

const sendChunk = (
  uploads: ChunkedAttachmentUploads,
  token: string,
  file: Uint8Array,
  index: number,
) => {
  const bytes = chunkOf(file, index);
  return uploads.receiveChunk({ token, index, sha256: sha256(bytes), body: Stream.make(bytes) });
};

const sendAll = Effect.fn(function* (
  uploads: ChunkedAttachmentUploads,
  token: string,
  file: Uint8Array,
) {
  for (let index = 0; index * CHUNK < file.byteLength; index++) {
    expect(yield* sendChunk(uploads, token, file, index)).toEqual({ ok: true });
  }
});

/** The one session directory in progress. */
const sessionDirectory = Effect.fn(function* (uploads: ChunkedAttachmentUploads) {
  const fileSystem = yield* FileSystem.FileSystem;
  const entries = yield* fileSystem.readDirectory(uploads.sessionsRoot);
  expect(entries).toHaveLength(1);
  return `${uploads.sessionsRoot}/${entries[0]}`;
});

/** A file system whose stats of session chunks wait for `gate` once `armed` is set. */
const gatedChunkStats = (
  fileSystem: FileSystem.FileSystem,
  gate: { armed: boolean; started: Deferred.Deferred<void>; open: Deferred.Deferred<void> },
): FileSystem.FileSystem => ({
  ...fileSystem,
  stat: (target) =>
    gate.armed && target.includes("attachment-upload-sessions")
      ? Deferred.succeed(gate.started, undefined).pipe(
          Effect.andThen(Deferred.await(gate.open)),
          Effect.andThen(fileSystem.stat(target)),
        )
      : fileSystem.stat(target),
});

/** Free disk space whose first sample waits until the test lets it finish. */
const firstSampleWaits = Effect.fn(function* (freeDiskBytes: number) {
  const sampling = yield* Deferred.make<void>();
  const sampled = yield* Deferred.make<void>();
  let samples = 0;
  const read = () =>
    Effect.suspend(() => {
      samples += 1;
      return samples === 1
        ? Deferred.succeed(sampling, undefined).pipe(
            Effect.andThen(Deferred.await(sampled)),
            Effect.as(freeDiskBytes),
          )
        : Effect.succeed(freeDiskBytes);
    });
  return { sampling, sampled, read, samples: () => samples };
});

/** The signer, signalling `checked` once a token is checked: a `complete` past its first step. */
const signalsTokenCheck = Effect.fn(function* (checked: Deferred.Deferred<void>) {
  const signer = yield* AssetSigner.AssetSigner;
  return {
    ...signer,
    verify: (payload: string, signature: string) =>
      signer
        .verify(payload, signature)
        .pipe(Effect.tap(() => Deferred.succeed(checked, undefined))),
  };
});

/**
 * A file system that counts the partial chunks on disk as each one starts, and whose first removal
 * of one once `armed` is set waits for `open`.
 */
const trackPartials = Effect.fn(function* (fileSystem: FileSystem.FileSystem) {
  const partials = new Set<string>();
  const partialsAtStart: Array<number> = [];
  const gate = {
    armed: false,
    started: yield* Deferred.make<void>(),
    open: yield* Deferred.make<void>(),
  };
  const isPartial = (target: string) =>
    target.includes("attachment-upload-sessions") && target.endsWith(".part");
  const tracked: FileSystem.FileSystem = {
    ...fileSystem,
    sink: (target, options) => {
      if (isPartial(target)) {
        partialsAtStart.push(partials.size);
        partials.add(target);
      }
      return fileSystem.sink(target, options);
    },
    // Decided as the removal runs: an effect may be built before its partial exists.
    remove: (target, options) =>
      Effect.suspend(() => {
        const removal = fileSystem
          .remove(target, options)
          .pipe(Effect.tap(() => Effect.sync(() => partials.delete(target))));
        if (!gate.armed || !partials.has(target)) return removal;
        gate.armed = false;
        return Deferred.succeed(gate.started, undefined).pipe(
          Effect.andThen(Deferred.await(gate.open)),
          Effect.andThen(removal),
        );
      }),
    rename: (fromPath, toPath) =>
      fileSystem
        .rename(fromPath, toPath)
        .pipe(Effect.tap(() => Effect.sync(() => partials.delete(fromPath)))),
  };
  return { fileSystem: tracked, partialsAtStart, gate };
});

/** What a chunk request logs as it waits for the chunk's earlier copy to go. */
const CHUNK_WAIT = "Waiting for a chunk's earlier copy to be removed.";

/**
 * Counts the logs saying `message`; `reached(count)` waits until there have been that many. Run
 * what logs it under `provide`.
 */
const countLogs = (message: string) => {
  let count = 0;
  const waiting = new Set<{ readonly count: number; readonly reached: Deferred.Deferred<void> }>();
  const layer = Logger.layer([
    Logger.make(({ message: logged }) => {
      if (!Array.isArray(logged) || logged[0] !== message) return;
      count += 1;
      for (const entry of waiting) {
        if (entry.count > count) continue;
        waiting.delete(entry);
        Deferred.doneUnsafe(entry.reached, Exit.void);
      }
    }),
  ]);
  const reached = Effect.fn(function* (target: number) {
    if (count >= target) return;
    const entry = { count: target, reached: yield* Deferred.make<void>() };
    waiting.add(entry);
    yield* Deferred.await(entry.reached);
  });
  const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.provide(layer), Effect.provideService(References.MinimumLogLevel, "Debug"));
  return { reached, provide };
};

const storedBytes = Effect.fn(function* (attachmentId: string) {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const filePath = resolveAttachmentPathById({
    attachmentsDir: config.attachmentsDir,
    attachmentId,
  });
  return filePath ? yield* fileSystem.readFile(filePath) : null;
});

describe("ChunkedAttachmentUpload", () => {
  it.effect("assembles a large file sent in many chunks, in any order", () =>
    Effect.gen(function* () {
      const uploads = yield* makeChunkedAttachmentUploads;
      const fileSystem = yield* FileSystem.FileSystem;
      // Seven chunks and a short tail, past the single-request cap.
      const file = new Uint8Array(
        NodeCrypto.randomBytes(PROVIDER_SEND_TURN_MAX_FILE_BYTES + CHUNK + 4321),
      );
      const chunkCount = Math.ceil(file.byteLength / CHUNK);
      const { attachmentId, token } = yield* mint(file.byteLength);

      const order = Array.from({ length: chunkCount }, (_, index) => index).toReversed();
      for (const index of order) {
        expect(yield* sendChunk(uploads, token, file, index)).toEqual({ ok: true });
      }
      // A resent chunk replaces its copy, as a retry after a lost response does.
      expect(yield* sendChunk(uploads, token, file, 2)).toEqual({ ok: true });

      expect(yield* uploads.complete({ token, sha256: sha256(file) })).toEqual({ ok: true });
      const stored = yield* storedBytes(attachmentId);
      expect(stored?.byteLength).toBe(file.byteLength);
      expect(sha256(stored!)).toBe(sha256(file));
      expect(uploads.sessionCount()).toBe(0);
      expect(yield* fileSystem.exists(uploads.sessionsRoot)).toBe(true);
      expect(yield* fileSystem.readDirectory(uploads.sessionsRoot)).toEqual([]);

      // A complete whose response was lost is answered the same way.
      expect(yield* uploads.complete({ token, sha256: sha256(file) })).toEqual({ ok: true });
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("names missing chunks and retries an interrupted chunk", () =>
    Effect.gen(function* () {
      const uploads = yield* makeChunkedAttachmentUploads;
      const fileSystem = yield* FileSystem.FileSystem;
      const file = new Uint8Array(NodeCrypto.randomBytes(CHUNK * 2 + 17));
      const { attachmentId, token } = yield* mint(file.byteLength);

      expect(yield* sendChunk(uploads, token, file, 0)).toEqual({ ok: true });
      expect(yield* sendChunk(uploads, token, file, 2)).toEqual({ ok: true });

      // The connection drops halfway through chunk 1.
      const middle = chunkOf(file, 1);
      const halfRead = yield* Deferred.make<void>();
      const interrupted = yield* uploads
        .receiveChunk({
          token,
          index: 1,
          sha256: sha256(middle),
          body: Stream.make(middle.subarray(0, CHUNK / 2)).pipe(
            Stream.tap(() => Deferred.succeed(halfRead, undefined)),
            Stream.concat(Stream.never),
          ),
        })
        .pipe(Effect.forkChild);
      yield* Deferred.await(halfRead);
      yield* Fiber.interrupt(interrupted);

      // A short body is refused too, and neither leaves a partial chunk behind.
      expect(
        yield* uploads.receiveChunk({
          token,
          index: 1,
          sha256: sha256(middle),
          body: Stream.make(middle.subarray(0, 10)),
        }),
      ).toMatchObject({ ok: false, status: 400 });
      expect(
        (yield* fileSystem.readDirectory(yield* sessionDirectory(uploads))).toSorted(),
      ).toEqual(["0", "2"]);

      expect(yield* uploads.complete({ token, sha256: sha256(file) })).toEqual({
        ok: false,
        status: 409,
        detail: "Some chunks are missing.",
        missingChunks: [1],
      });

      // Only the missing chunk is sent again.
      expect(yield* sendChunk(uploads, token, file, 1)).toEqual({ ok: true });
      expect(yield* uploads.complete({ token, sha256: sha256(file) })).toEqual({ ok: true });
      expect(sha256((yield* storedBytes(attachmentId))!)).toBe(sha256(file));
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("rejects a chunk or a file whose bytes do not match the SHA-256", () =>
    Effect.gen(function* () {
      const uploads = yield* makeChunkedAttachmentUploads;
      const fileSystem = yield* FileSystem.FileSystem;
      const file = new Uint8Array(NodeCrypto.randomBytes(CHUNK + 5));
      const { attachmentId, token } = yield* mint(file.byteLength);

      const first = chunkOf(file, 0);
      const corrupted = Uint8Array.from(first);
      corrupted[1000] = corrupted[1000]! ^ 0xff;
      expect(
        yield* uploads.receiveChunk({
          token,
          index: 0,
          sha256: sha256(first),
          body: Stream.make(corrupted),
        }),
      ).toMatchObject({ ok: false, status: 422 });
      expect(yield* uploads.complete({ token, sha256: sha256(file) })).toMatchObject({
        status: 409,
        missingChunks: [0, 1],
      });

      yield* sendChunk(uploads, token, file, 0);
      yield* sendChunk(uploads, token, file, 1);
      // Every chunk matched, but the file's own SHA-256 does not: nothing is published.
      expect(yield* uploads.complete({ token, sha256: "0".repeat(64) })).toMatchObject({
        ok: false,
        status: 422,
      });
      expect(yield* storedBytes(attachmentId)).toBeNull();
      const config = yield* ServerConfig.ServerConfig;
      expect(
        (yield* fileSystem.readDirectory(config.attachmentsDir)).filter((entry) =>
          entry.endsWith(".part"),
        ),
      ).toEqual([]);
      expect(uploads.sessionCount()).toBe(0);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("drops an abandoned session and gives its disk room back", () => {
    const sizeBytes = PROVIDER_SEND_TURN_MAX_FILE_BYTES + 1;
    // Room for one large upload: its size twice, on top of the 1 GiB reserve.
    const freeDiskBytes = sizeBytes * 2 + GiB;
    return Effect.gen(function* () {
      const uploads = yield* makeChunkedAttachmentUploads;
      const fileSystem = yield* FileSystem.FileSystem;
      const abandoned = yield* mint(sizeBytes);
      const firstChunk = new Uint8Array(CHUNK);
      expect(
        yield* uploads.receiveChunk({
          token: abandoned.token,
          index: 0,
          sha256: sha256(firstChunk),
          body: Stream.make(firstChunk),
        }),
      ).toEqual({ ok: true });

      // The session holds its room, so a second large upload has none for now.
      const waiting = yield* mint(sizeBytes);
      expect(
        yield* uploads.receiveChunk({
          token: waiting.token,
          index: 0,
          sha256: sha256(firstChunk),
          body: Stream.make(firstChunk),
        }),
      ).toMatchObject({ ok: false, status: 507 });

      yield* TestClock.adjust(SCIENT_CHUNKED_UPLOAD_SESSION_IDLE_MS);
      yield* uploads.sweep;
      expect(uploads.sessionCount()).toBe(0);
      // The sweep waits for no session's end; its files and room go once that settles.
      yield* uploads.settled;
      expect(yield* fileSystem.readDirectory(uploads.sessionsRoot)).toEqual([]);

      // Its token's start window has passed, so the abandoned upload cannot come back.
      expect(
        yield* uploads.receiveChunk({
          token: abandoned.token,
          index: 1,
          sha256: sha256(firstChunk),
          body: Stream.make(firstChunk),
        }),
      ).toMatchObject({ ok: false, status: 404 });

      // Its room is free again for a fresh upload.
      const fresh = yield* mint(sizeBytes);
      expect(
        yield* uploads.receiveChunk({
          token: fresh.token,
          index: 0,
          sha256: sha256(firstChunk),
          body: Stream.make(firstChunk),
        }),
      ).toEqual({ ok: true });
    }).pipe(
      Effect.scoped,
      Effect.provideService(FreeDiskBytes, () => Effect.succeed(freeDiskBytes)),
      Effect.provide(layerTest),
    );
  });

  it.effect("shares the disk room with single-request uploads", () => {
    const sizeBytes = PROVIDER_SEND_TURN_MAX_FILE_BYTES + 1;
    const freeDiskBytes = sizeBytes * 2 + GiB;
    return Effect.gen(function* () {
      const uploads = yield* makeChunkedAttachmentUploads;
      const chunked = yield* mint(sizeBytes);
      const firstChunk = new Uint8Array(CHUNK);
      expect(
        yield* uploads.receiveChunk({
          token: chunked.token,
          index: 0,
          sha256: sha256(firstChunk),
          body: Stream.make(firstChunk),
        }),
      ).toEqual({ ok: true });

      const direct = yield* mint(sizeBytes);
      const directClaims = yield* validateAttachmentUploadToken(direct.token);
      expect(
        yield* storeAttachmentUpload(
          directClaims!,
          Stream.die("A refused upload must not be read."),
        ),
      ).toMatchObject({ ok: false, status: 507 });

      // Aborting gives the room back at once.
      yield* uploads.abort(chunked.token);
      expect(uploads.sessionCount()).toBe(0);
      expect(
        yield* storeAttachmentUpload(directClaims!, Stream.make(new Uint8Array(1))),
      ).toMatchObject({ ok: false, status: 400 });
    }).pipe(
      Effect.scoped,
      Effect.provideService(FreeDiskBytes, () => Effect.succeed(freeDiskBytes)),
      Effect.provide(layerTest),
    );
  });

  it.effect("lets one request write a chunk at a time, the latest replacing a stalled one", () =>
    Effect.gen(function* () {
      const uploads = yield* makeChunkedAttachmentUploads;
      const fileSystem = yield* FileSystem.FileSystem;
      const file = new Uint8Array(NodeCrypto.randomBytes(CHUNK + 5));
      const { attachmentId, token } = yield* mint(file.byteLength);
      const first = chunkOf(file, 0);

      // A request whose connection went quiet halfway, still open on the server.
      const halfRead = yield* Deferred.make<void>();
      const stalled = yield* uploads
        .receiveChunk({
          token,
          index: 0,
          sha256: sha256(first),
          body: Stream.make(first.subarray(0, CHUNK / 2)).pipe(
            Stream.tap(() => Deferred.succeed(halfRead, undefined)),
            Stream.concat(Stream.never),
          ),
        })
        .pipe(Effect.forkChild);
      yield* Deferred.await(halfRead);

      // The client's resend replaces it; its partial copy is gone before the resend is kept.
      expect(yield* sendChunk(uploads, token, file, 0)).toEqual({ ok: true });
      expect(
        (yield* fileSystem.readDirectory(yield* sessionDirectory(uploads))).toSorted(),
      ).toEqual(["0"]);
      expect(yield* Fiber.join(stalled)).toMatchObject({ ok: false, status: 503 });

      expect(yield* sendChunk(uploads, token, file, 1)).toEqual({ ok: true });
      expect(yield* uploads.complete({ token, sha256: sha256(file) })).toEqual({ ok: true });
      expect(sha256((yield* storedBytes(attachmentId))!)).toBe(sha256(file));
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("drops each chunk as it is assembled, before the file is published", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const chunksLeftAtPublish: Array<ReadonlyArray<string>> = [];
      let sessionDirectoryPath = "";
      // A file system without hard links: the store moves the assembled file into place instead.
      const withoutLinks: FileSystem.FileSystem = {
        ...fileSystem,
        link: (fromPath, toPath) =>
          fileSystem.readDirectory(sessionDirectoryPath).pipe(
            Effect.orElseSucceed(() => []),
            Effect.tap((entries) => Effect.sync(() => chunksLeftAtPublish.push(entries))),
            Effect.andThen(
              Effect.fail(
                PlatformError.systemError({
                  _tag: "Unknown",
                  module: "FileSystem",
                  method: "link",
                  pathOrDescriptor: `${fromPath} -> ${toPath}`,
                  cause: Object.assign(new Error("ENOTSUP"), { code: "ENOTSUP" }),
                }),
              ),
            ),
          ),
      };
      return yield* Effect.gen(function* () {
        const uploads = yield* makeChunkedAttachmentUploads;
        const file = new Uint8Array(NodeCrypto.randomBytes(CHUNK * 2 + 17));
        const { attachmentId, token } = yield* mint(file.byteLength);
        yield* sendAll(uploads, token, file);
        sessionDirectoryPath = yield* sessionDirectory(uploads);

        expect(yield* uploads.complete({ token, sha256: sha256(file) })).toEqual({ ok: true });
        expect(chunksLeftAtPublish).toEqual([[]]);
        expect(sha256((yield* storedBytes(attachmentId))!)).toBe(sha256(file));
      }).pipe(Effect.provideService(FileSystem.FileSystem, withoutLinks));
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("frees the session and its room when a client drops during completion", () => {
    const sizeBytes = PROVIDER_SEND_TURN_MAX_FILE_BYTES + 1;
    const freeDiskBytes = sizeBytes * 2 + GiB;
    return Effect.gen(function* () {
      const gate = {
        armed: false,
        started: yield* Deferred.make<void>(),
        open: yield* Deferred.make<void>(),
      };
      const uploads = yield* makeChunkedAttachmentUploads.pipe(
        Effect.provideService(
          FileSystem.FileSystem,
          gatedChunkStats(yield* FileSystem.FileSystem, gate),
        ),
      );
      const dropped = yield* mint(sizeBytes);
      const firstChunk = new Uint8Array(CHUNK);
      expect(
        yield* uploads.receiveChunk({
          token: dropped.token,
          index: 0,
          sha256: sha256(firstChunk),
          body: Stream.make(firstChunk),
        }),
      ).toEqual({ ok: true });

      // The connection drops while the server checks the chunks.
      gate.armed = true;
      const completing = yield* uploads
        .complete({ token: dropped.token, sha256: "0".repeat(64) })
        .pipe(Effect.forkChild);
      yield* Deferred.await(gate.started);
      yield* Fiber.interrupt(completing);

      // The client's abort still ends the session and gives its room back.
      yield* uploads.abort(dropped.token);
      expect(uploads.sessionCount()).toBe(0);
      const next = yield* mint(sizeBytes);
      expect(
        yield* uploads.receiveChunk({
          token: next.token,
          index: 0,
          sha256: sha256(firstChunk),
          body: Stream.make(firstChunk),
        }),
      ).toEqual({ ok: true });
    }).pipe(
      Effect.scoped,
      Effect.provideService(FreeDiskBytes, () => Effect.succeed(freeDiskBytes)),
      Effect.provide(layerTest),
    );
  });

  it.effect("finishes an assembly whose request dropped, and answers the next complete", () =>
    Effect.gen(function* () {
      const gate = {
        armed: false,
        started: yield* Deferred.make<void>(),
        open: yield* Deferred.make<void>(),
      };
      const uploads = yield* makeChunkedAttachmentUploads.pipe(
        Effect.provideService(
          FileSystem.FileSystem,
          gatedChunkStats(yield* FileSystem.FileSystem, gate),
        ),
      );
      const file = new Uint8Array(NodeCrypto.randomBytes(CHUNK + 5));
      const { attachmentId, token } = yield* mint(file.byteLength);
      yield* sendAll(uploads, token, file);

      gate.armed = true;
      const completing = yield* uploads
        .complete({ token, sha256: sha256(file) })
        .pipe(Effect.forkChild);
      yield* Deferred.await(gate.started);
      yield* Fiber.interrupt(completing);
      yield* Deferred.succeed(gate.open, undefined);

      // The retried complete waits for the same assembly.
      expect(yield* uploads.complete({ token, sha256: sha256(file) })).toEqual({ ok: true });
      expect(sha256((yield* storedBytes(attachmentId))!)).toBe(sha256(file));
      expect(uploads.sessionCount()).toBe(0);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("answers a long assembly with 202 and the result once it is done", () =>
    Effect.gen(function* () {
      const gate = {
        armed: false,
        started: yield* Deferred.make<void>(),
        open: yield* Deferred.make<void>(),
      };
      const uploads = yield* makeChunkedAttachmentUploads.pipe(
        Effect.provideService(
          FileSystem.FileSystem,
          gatedChunkStats(yield* FileSystem.FileSystem, gate),
        ),
      );
      const file = new Uint8Array(NodeCrypto.randomBytes(CHUNK + 5));
      const { token } = yield* mint(file.byteLength);
      yield* sendAll(uploads, token, file);

      gate.armed = true;
      const completing = yield* uploads
        .complete({ token, sha256: sha256(file) })
        .pipe(Effect.forkChild);
      yield* Deferred.await(gate.started);
      yield* TestClock.adjust("20 seconds");
      expect(yield* Fiber.join(completing)).toMatchObject({ ok: false, status: 202 });
      // A chunk cannot change the file while it is assembled.
      expect(yield* sendChunk(uploads, token, file, 0)).toMatchObject({ ok: false, status: 409 });

      yield* Deferred.succeed(gate.open, undefined);
      expect(yield* uploads.complete({ token, sha256: sha256(file) })).toEqual({ ok: true });
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect(
    "never strands the disk claim of a chunk request dropped while it opens a session",
    () => {
      const sizeBytes = PROVIDER_SEND_TURN_MAX_FILE_BYTES + 1;
      const freeDiskBytes = sizeBytes * 2 + GiB;
      return Effect.gen(function* () {
        const sampling = yield* Deferred.make<void>();
        const sampled = yield* Deferred.make<void>();
        let samples = 0;
        // The first sample waits until the test lets it finish.
        const readFreeDiskBytes = () =>
          Effect.suspend(() => {
            samples += 1;
            return samples === 1
              ? Deferred.succeed(sampling, undefined).pipe(
                  Effect.andThen(Deferred.await(sampled)),
                  Effect.as(freeDiskBytes),
                )
              : Effect.succeed(freeDiskBytes);
          });
        const uploads = yield* makeChunkedAttachmentUploads;
        const firstChunk = new Uint8Array(CHUNK);
        const send = (token: string) =>
          uploads
            .receiveChunk({
              token,
              index: 0,
              sha256: sha256(firstChunk),
              body: Stream.make(firstChunk),
            })
            .pipe(Effect.provideService(FreeDiskBytes, readFreeDiskBytes));
        const dropped = yield* mint(sizeBytes);
        const request = yield* send(dropped.token).pipe(Effect.forkChild);

        // The connection drops while the server samples the free space.
        yield* Deferred.await(sampling);
        const interrupting = yield* Fiber.interrupt(request).pipe(Effect.forkChild);
        // The interrupt is pending before the sample returns.
        yield* Effect.yieldNow;
        yield* Deferred.succeed(sampled, undefined);
        yield* Fiber.join(interrupting);

        // The session holds the claim it took, so abort or the sweep gives it back.
        yield* uploads.abort(dropped.token);
        const next = yield* mint(sizeBytes);
        expect(yield* send(next.token)).toEqual({ ok: true });
        expect(samples).toBe(2);
      }).pipe(Effect.scoped, Effect.provide(layerTest));
    },
  );

  it.effect("recovers a session lost to a restart after the last chunk", () =>
    Effect.gen(function* () {
      const file = new Uint8Array(NodeCrypto.randomBytes(CHUNK * 2 + 17));
      const { attachmentId, token } = yield* mint(file.byteLength);
      const before = yield* Scope.make();
      const first = yield* makeChunkedAttachmentUploads.pipe(Scope.provide(before));
      yield* sendAll(first, token, file);
      yield* Scope.close(before, Exit.void);

      // The restarted server has no session: every chunk is missing while the token is valid.
      const uploads = yield* makeChunkedAttachmentUploads;
      expect(yield* uploads.complete({ token, sha256: sha256(file) })).toEqual({
        ok: false,
        status: 409,
        detail: "Some chunks are missing.",
        missingChunks: [0, 1, 2],
      });
      yield* sendAll(uploads, token, file);
      expect(yield* uploads.complete({ token, sha256: sha256(file) })).toEqual({ ok: true });
      expect(sha256((yield* storedBytes(attachmentId))!)).toBe(sha256(file));
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("recognises a stored file whose complete response was lost across a restart", () =>
    Effect.gen(function* () {
      const file = new Uint8Array(NodeCrypto.randomBytes(CHUNK + 5));
      const { token } = yield* mint(file.byteLength);
      const before = yield* Scope.make();
      const first = yield* makeChunkedAttachmentUploads.pipe(Scope.provide(before));
      yield* sendAll(first, token, file);
      expect(yield* first.complete({ token, sha256: sha256(file) })).toEqual({ ok: true });
      yield* Scope.close(before, Exit.void);

      const uploads = yield* makeChunkedAttachmentUploads;
      expect(yield* uploads.complete({ token, sha256: "0".repeat(64) })).toMatchObject({
        ok: false,
        status: 409,
      });
      expect(yield* uploads.complete({ token, sha256: sha256(file) })).toEqual({ ok: true });
      expect(uploads.sessionCount()).toBe(0);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("answers a replayed complete only for the SHA-256 it verified", () =>
    Effect.gen(function* () {
      const uploads = yield* makeChunkedAttachmentUploads;
      const file = new Uint8Array(NodeCrypto.randomBytes(CHUNK + 5));
      const { token } = yield* mint(file.byteLength);
      yield* sendAll(uploads, token, file);
      expect(yield* uploads.complete({ token, sha256: sha256(file) })).toEqual({ ok: true });

      expect(yield* uploads.complete({ token, sha256: "0".repeat(64) })).toMatchObject({
        ok: false,
        status: 409,
      });
      expect(yield* uploads.complete({ token, sha256: "abc" })).toMatchObject({
        ok: false,
        status: 400,
      });
      expect(yield* uploads.complete({ token, sha256: sha256(file) })).toEqual({ ok: true });
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect(
    "takes the resend of a first chunk whose request dropped as it opened a session",
    () => {
      const sizeBytes = PROVIDER_SEND_TURN_MAX_FILE_BYTES + 1;
      const freeDiskBytes = sizeBytes * 2 + GiB;
      return Effect.gen(function* () {
        const sampling = yield* Deferred.make<void>();
        const sampled = yield* Deferred.make<void>();
        let samples = 0;
        const readFreeDiskBytes = () =>
          Effect.suspend(() => {
            samples += 1;
            return samples === 1
              ? Deferred.succeed(sampling, undefined).pipe(
                  Effect.andThen(Deferred.await(sampled)),
                  Effect.as(freeDiskBytes),
                )
              : Effect.succeed(freeDiskBytes);
          });
        const uploads = yield* makeChunkedAttachmentUploads;
        const file = new Uint8Array(sizeBytes);
        const chunkCount = Math.ceil(sizeBytes / CHUNK);
        const send = (token: string, index: number) =>
          sendChunk(uploads, token, file, index).pipe(
            Effect.provideService(FreeDiskBytes, readFreeDiskBytes),
          );
        const { token } = yield* mint(sizeBytes);
        const request = yield* send(token, 0).pipe(Effect.forkChild);

        // The connection drops while the first chunk opens the session.
        yield* Deferred.await(sampling);
        const interrupting = yield* Fiber.interrupt(request).pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        yield* Deferred.succeed(sampled, undefined);
        yield* Fiber.join(interrupting);

        // Nothing is left writing: the chunk is missing and its resend is taken at once.
        expect(yield* uploads.complete({ token, sha256: sha256(file) })).toMatchObject({
          status: 409,
          missingChunks: Array.from({ length: chunkCount }, (_, index) => index),
        });
        expect(yield* send(token, 0)).toEqual({ ok: true });

        // Left idle, the session is swept and its room is free again.
        yield* TestClock.adjust(SCIENT_CHUNKED_UPLOAD_SESSION_IDLE_MS);
        yield* uploads.sweep;
        expect(uploads.sessionCount()).toBe(0);
        yield* uploads.settled;
        const next = yield* mint(sizeBytes);
        expect(yield* send(next.token, 0)).toEqual({ ok: true });
      }).pipe(Effect.scoped, Effect.provide(layerTest));
    },
  );

  it.effect("ends a session aborted as its assembly takes its first step", () => {
    const sizeBytes = PROVIDER_SEND_TURN_MAX_FILE_BYTES + 1;
    const freeDiskBytes = sizeBytes * 2 + GiB;
    return Effect.gen(function* () {
      const gate = {
        armed: false,
        started: yield* Deferred.make<void>(),
        open: yield* Deferred.make<void>(),
      };
      const uploads = yield* makeChunkedAttachmentUploads.pipe(
        Effect.provideService(
          FileSystem.FileSystem,
          gatedChunkStats(yield* FileSystem.FileSystem, gate),
        ),
      );
      const firstChunk = new Uint8Array(CHUNK);
      const send = (token: string) =>
        uploads.receiveChunk({
          token,
          index: 0,
          sha256: sha256(firstChunk),
          body: Stream.make(firstChunk),
        });
      const { token } = yield* mint(sizeBytes);
      expect(yield* send(token)).toEqual({ ok: true });

      // The abort arrives while the assembly checks its first chunk.
      gate.armed = true;
      const completing = yield* uploads
        .complete({ token, sha256: "0".repeat(64) })
        .pipe(Effect.forkChild);
      yield* Deferred.await(gate.started);
      yield* uploads.abort(token);
      expect(yield* Fiber.join(completing)).toMatchObject({ ok: false, status: 503 });
      expect(uploads.sessionCount()).toBe(0);
      // An aborted upload stays ended.
      expect(yield* send(token)).toEqual({ ok: false, status: 409, detail: "Upload was aborted." });

      yield* TestClock.adjust(SCIENT_CHUNKED_UPLOAD_SESSION_IDLE_MS);
      yield* uploads.sweep;
      expect(uploads.sessionCount()).toBe(0);
      const next = yield* mint(sizeBytes);
      expect(yield* send(next.token)).toEqual({ ok: true });
    }).pipe(
      Effect.scoped,
      Effect.provideService(FreeDiskBytes, () => Effect.succeed(freeDiskBytes)),
      Effect.provide(layerTest),
    );
  });

  it.effect("removes a replaced request's partial chunk before any later request writes", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      // The first partial chunk removed once `armed` is set goes slowly.
      const { fileSystem: tracked, partialsAtStart, gate } = yield* trackPartials(fileSystem);
      const uploads = yield* makeChunkedAttachmentUploads.pipe(
        Effect.provideService(FileSystem.FileSystem, tracked),
      );
      const file = new Uint8Array(NodeCrypto.randomBytes(CHUNK + 5));
      const { attachmentId, token } = yield* mint(file.byteLength);
      const first = chunkOf(file, 0);
      const stalled = (halfRead: Deferred.Deferred<void>) =>
        uploads.receiveChunk({
          token,
          index: 0,
          sha256: sha256(first),
          body: Stream.make(first.subarray(0, CHUNK / 2)).pipe(
            Stream.tap(() => Deferred.succeed(halfRead, undefined)),
            Stream.concat(Stream.never),
          ),
        });

      const waits = countLogs(CHUNK_WAIT);
      return yield* waits.provide(
        Effect.gen(function* () {
          // A request stalls halfway; its resend stalls too, while the first partial is slow to go.
          const halfRead = yield* Deferred.make<void>();
          const firstRequest = yield* stalled(halfRead).pipe(Effect.forkChild);
          yield* Deferred.await(halfRead);
          gate.armed = true;
          const secondRequest = yield* stalled(yield* Deferred.make<void>()).pipe(Effect.forkChild);
          yield* Deferred.await(gate.started);
          yield* waits.reached(1);

          // A third request waits too while that partial is still on disk, and the latest wins.
          const thirdRequest = yield* sendChunk(uploads, token, file, 0).pipe(Effect.forkChild);
          yield* waits.reached(2);
          yield* Deferred.succeed(gate.open, undefined);

          expect(yield* Fiber.join(thirdRequest)).toEqual({ ok: true });
          expect(yield* Fiber.join(firstRequest)).toMatchObject({ ok: false, status: 503 });
          expect(yield* Fiber.join(secondRequest)).toMatchObject({ ok: false, status: 503 });
          // No request began its partial while another's was on disk.
          expect(partialsAtStart.filter((count) => count > 0)).toEqual([]);
          expect(
            (yield* fileSystem.readDirectory(yield* sessionDirectory(uploads))).toSorted(),
          ).toEqual(["0"]);

          expect(yield* sendChunk(uploads, token, file, 1)).toEqual({ ok: true });
          expect(yield* uploads.complete({ token, sha256: sha256(file) })).toEqual({ ok: true });
          expect(sha256((yield* storedBytes(attachmentId))!)).toBe(sha256(file));
        }).pipe(Effect.ensuring(Deferred.succeed(gate.open, undefined))),
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("publishes nothing while chunks it could not remove are still on disk", () => {
    const sizeBytes = PROVIDER_SEND_TURN_MAX_FILE_BYTES + 1;
    const freeDiskBytes = sizeBytes * 2 + GiB;
    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const chunksLeftAtPublish: Array<ReadonlyArray<string>> = [];
      let sessionDirectoryPath = "";
      const isChunk = (target: string) =>
        sessionDirectoryPath !== "" &&
        path.basename(path.dirname(target)) === path.basename(sessionDirectoryPath) &&
        /^\d+$/.test(path.basename(target));
      const systemError = (method: string, target: string, description: string) =>
        PlatformError.systemError({
          _tag: "Busy",
          module: "FileSystem",
          method,
          pathOrDescriptor: target,
          description,
        });
      // Chunks cannot be removed, and the store records what is left as it publishes.
      const stuckChunks: FileSystem.FileSystem = {
        ...fileSystem,
        remove: (target, options) =>
          isChunk(target)
            ? Effect.fail(systemError("remove", target, "The chunk is in use."))
            : fileSystem.remove(target, options),
        link: (fromPath, toPath) =>
          fileSystem.readDirectory(sessionDirectoryPath).pipe(
            Effect.orElseSucceed(() => []),
            Effect.tap((entries) => Effect.sync(() => chunksLeftAtPublish.push(entries))),
            Effect.andThen(
              Effect.fail(
                systemError("link", `${fromPath} -> ${toPath}`, "Hard links are not supported."),
              ),
            ),
          ),
      };
      return yield* Effect.gen(function* () {
        const uploads = yield* makeChunkedAttachmentUploads;
        const file = new Uint8Array(sizeBytes);
        const { attachmentId, token } = yield* mint(sizeBytes);
        yield* sendAll(uploads, token, file);
        sessionDirectoryPath = yield* sessionDirectory(uploads);

        // Chunks left beside the file would take more room than the claim holds: the upload fails.
        expect(yield* uploads.complete({ token, sha256: sha256(file) })).toMatchObject({
          ok: false,
          status: 500,
        });
        expect(chunksLeftAtPublish).toEqual([]);
        expect(yield* storedBytes(attachmentId)).toBeNull();
        expect(uploads.sessionCount()).toBe(0);

        // Its room is free again.
        const direct = yield* mint(sizeBytes);
        const directClaims = yield* validateAttachmentUploadToken(direct.token);
        expect(
          yield* storeAttachmentUpload(directClaims!, Stream.make(new Uint8Array(1))),
        ).toMatchObject({ ok: false, status: 400 });
      }).pipe(Effect.provideService(FileSystem.FileSystem, stuckChunks));
    }).pipe(
      Effect.scoped,
      Effect.provideService(FreeDiskBytes, () => Effect.succeed(freeDiskBytes)),
      Effect.provide(layerTest),
    );
  });

  it.effect("answers 202 while it checks a stored file after a restart, then the result", () =>
    Effect.gen(function* () {
      const file = new Uint8Array(NodeCrypto.randomBytes(CHUNK + 5));
      const { attachmentId, token } = yield* mint(file.byteLength);
      const before = yield* Scope.make();
      const first = yield* makeChunkedAttachmentUploads.pipe(Scope.provide(before));
      yield* sendAll(first, token, file);
      expect(yield* first.complete({ token, sha256: sha256(file) })).toEqual({ ok: true });
      yield* Scope.close(before, Exit.void);

      // Reading the stored file back is slow.
      const fileSystem = yield* FileSystem.FileSystem;
      const reading = yield* Deferred.make<void>();
      const readable = yield* Deferred.make<void>();
      const slowStoredReads: FileSystem.FileSystem = {
        ...fileSystem,
        stream: (target, options) =>
          target.includes(attachmentId) && !target.includes("attachment-upload-sessions")
            ? Stream.fromEffectDrain(
                Deferred.succeed(reading, undefined).pipe(Effect.andThen(Deferred.await(readable))),
              ).pipe(Stream.concat(fileSystem.stream(target, options)))
            : fileSystem.stream(target, options),
      };
      const uploads = yield* makeChunkedAttachmentUploads.pipe(
        Effect.provideService(FileSystem.FileSystem, slowStoredReads),
      );
      const completing = yield* uploads
        .complete({ token, sha256: sha256(file) })
        .pipe(Effect.forkChild);
      yield* Deferred.await(reading);
      yield* TestClock.adjust("20 seconds");
      // Answered inside the edge's response limit; the client asks again.
      const answered = completing.pollUnsafe();
      expect(answered && Exit.isSuccess(answered) ? answered.value : answered).toMatchObject({
        ok: false,
        status: 202,
      });

      yield* Deferred.succeed(readable, undefined);
      expect(yield* uploads.complete({ token, sha256: sha256(file) })).toEqual({ ok: true });
      expect(uploads.sessionCount()).toBe(0);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("keeps a refused chunk's place until its partial copy is gone", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const { fileSystem: tracked, partialsAtStart, gate } = yield* trackPartials(fileSystem);
      const uploads = yield* makeChunkedAttachmentUploads.pipe(
        Effect.provideService(FileSystem.FileSystem, tracked),
      );
      const file = new Uint8Array(NodeCrypto.randomBytes(CHUNK + 5));
      const { attachmentId, token } = yield* mint(file.byteLength);
      const first = chunkOf(file, 0);
      const corrupted = Uint8Array.from(first);
      corrupted[0] = corrupted[0]! ^ 0xff;
      const waits = countLogs(CHUNK_WAIT);
      return yield* Effect.gen(function* () {
        // A corrupted chunk is refused, and its partial copy is slow to go.
        gate.armed = true;
        const refused = yield* uploads
          .receiveChunk({ token, index: 0, sha256: sha256(first), body: Stream.make(corrupted) })
          .pipe(Effect.forkChild);
        yield* Deferred.await(gate.started);

        // Until it is gone the chunk is still arriving, so nothing is assembled around it.
        expect(yield* uploads.complete({ token, sha256: sha256(file) })).toEqual({
          ok: false,
          status: 503,
          detail: "Upload is still receiving chunks.",
        });
        // A resend never writes beside it: it waits, holding nothing, until the copy is gone.
        const resent = yield* sendChunk(uploads, token, file, 0).pipe(Effect.forkChild);
        yield* waits.reached(1);
        yield* Deferred.succeed(gate.open, undefined);
        expect(yield* Fiber.join(resent)).toEqual({ ok: true });
        expect(yield* Fiber.join(refused)).toMatchObject({ ok: false });
        expect(partialsAtStart.filter((count) => count > 0)).toEqual([]);
        expect(
          (yield* fileSystem.readDirectory(yield* sessionDirectory(uploads))).toSorted(),
        ).toEqual(["0"]);

        expect(yield* sendChunk(uploads, token, file, 1)).toEqual({ ok: true });
        expect(yield* uploads.complete({ token, sha256: sha256(file) })).toEqual({ ok: true });
        expect(sha256((yield* storedBytes(attachmentId))!)).toBe(sha256(file));
      }).pipe(Effect.ensuring(Deferred.succeed(gate.open, undefined)), waits.provide);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("ends a session whose partial chunk cannot be removed, giving its room back", () => {
    const sizeBytes = PROVIDER_SEND_TURN_MAX_FILE_BYTES + 1;
    const freeDiskBytes = sizeBytes * 2 + GiB;
    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const stuckPartials: FileSystem.FileSystem = {
        ...fileSystem,
        remove: (target, options) =>
          target.includes("attachment-upload-sessions") && target.endsWith(".part")
            ? Effect.fail(
                PlatformError.systemError({
                  _tag: "Busy",
                  module: "FileSystem",
                  method: "remove",
                  pathOrDescriptor: target,
                  description: "The partial chunk is in use.",
                }),
              )
            : fileSystem.remove(target, options),
      };
      const uploads = yield* makeChunkedAttachmentUploads.pipe(
        Effect.provideService(FileSystem.FileSystem, stuckPartials),
      );
      const { token } = yield* mint(sizeBytes);
      const firstChunk = new Uint8Array(CHUNK);

      // A refused chunk's partial copy stays on disk, so the session's disk use is unknown.
      expect(
        yield* uploads.receiveChunk({
          token,
          index: 0,
          sha256: "0".repeat(64),
          body: Stream.make(firstChunk),
        }),
      ).toEqual({ ok: false, status: 500, detail: "Failed to store chunk." });
      expect(uploads.sessionCount()).toBe(0);

      // Its room is free again.
      const direct = yield* mint(sizeBytes);
      const directClaims = yield* validateAttachmentUploadToken(direct.token);
      expect(
        yield* storeAttachmentUpload(directClaims!, Stream.make(new Uint8Array(1))),
      ).toMatchObject({ ok: false, status: 400 });
    }).pipe(
      Effect.scoped,
      Effect.provideService(FreeDiskBytes, () => Effect.succeed(freeDiskBytes)),
      Effect.provide(layerTest),
    );
  });

  it.effect("publishes nothing while its session holds anything but its chunks", () =>
    Effect.gen(function* () {
      const uploads = yield* makeChunkedAttachmentUploads;
      const fileSystem = yield* FileSystem.FileSystem;
      const file = new Uint8Array(NodeCrypto.randomBytes(CHUNK * 2 + 17));
      const { attachmentId, token } = yield* mint(file.byteLength);
      yield* sendAll(uploads, token, file);

      // A partial copy no writer accounted for.
      const directory = yield* sessionDirectory(uploads);
      yield* fileSystem.writeFile(`${directory}/1.stray.part`, new Uint8Array(16));
      expect(yield* uploads.complete({ token, sha256: sha256(file) })).toMatchObject({
        ok: false,
        status: 500,
      });
      expect(yield* storedBytes(attachmentId)).toBeNull();
      expect(uploads.sessionCount()).toBe(0);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("ends a session whose abort arrived while it was still opening", () => {
    const sizeBytes = PROVIDER_SEND_TURN_MAX_FILE_BYTES + 1;
    const freeDiskBytes = sizeBytes * 2 + GiB;
    return Effect.gen(function* () {
      const disk = yield* firstSampleWaits(freeDiskBytes);
      const uploads = yield* makeChunkedAttachmentUploads;
      const firstChunk = new Uint8Array(CHUNK);
      const send = (token: string) =>
        uploads
          .receiveChunk({
            token,
            index: 0,
            sha256: sha256(firstChunk),
            body: Stream.make(firstChunk),
          })
          .pipe(Effect.provideService(FreeDiskBytes, disk.read));
      const dropped = yield* mint(sizeBytes);
      const request = yield* send(dropped.token).pipe(Effect.forkChild);

      // The connection drops, and the client aborts, while the server samples the free space.
      yield* Deferred.await(disk.sampling);
      const interrupting = yield* Fiber.interrupt(request).pipe(Effect.forkChild);
      yield* uploads.abort(dropped.token);
      yield* Deferred.succeed(disk.sampled, undefined);
      yield* Fiber.join(interrupting);

      // No session stays to hold its room, and a late chunk cannot open one.
      expect(uploads.sessionCount()).toBe(0);
      expect(yield* send(dropped.token)).toEqual({
        ok: false,
        status: 409,
        detail: "Upload was aborted.",
      });
      // A dropped request answers no one, so its room comes back once its cleanup settles.
      yield* uploads.settled;
      const next = yield* mint(sizeBytes);
      expect(yield* send(next.token)).toEqual({ ok: true });
      expect(disk.samples()).toBe(2);
    }).pipe(Effect.scoped, Effect.provide(layerTest));
  });

  it.effect("answers a complete while another upload is slow to sample the disk", () => {
    const sizeBytes = PROVIDER_SEND_TURN_MAX_FILE_BYTES + 1;
    const freeDiskBytes = sizeBytes * 2 + GiB;
    return Effect.gen(function* () {
      const disk = yield* firstSampleWaits(freeDiskBytes);
      const gate = {
        armed: false,
        started: yield* Deferred.make<void>(),
        open: yield* Deferred.make<void>(),
      };
      const uploads = yield* makeChunkedAttachmentUploads.pipe(
        Effect.provideService(
          FileSystem.FileSystem,
          gatedChunkStats(yield* FileSystem.FileSystem, gate),
        ),
      );
      const file = new Uint8Array(NodeCrypto.randomBytes(CHUNK + 5));
      const ready = yield* mint(file.byteLength);
      yield* sendAll(uploads, ready.token, file);
      const slow = yield* mint(sizeBytes);
      const firstChunk = new Uint8Array(CHUNK);
      const checked = yield* Deferred.make<void>();
      return yield* Effect.gen(function* () {
        // Another upload's first chunk waits on a slow sample of the free space.
        const slowChunk = yield* uploads
          .receiveChunk({
            token: slow.token,
            index: 0,
            sha256: sha256(firstChunk),
            body: Stream.make(firstChunk),
          })
          .pipe(Effect.provideService(FreeDiskBytes, disk.read), Effect.forkChild);
        yield* Deferred.await(disk.sampling);

        // The ready upload's assembly is slow too, and its complete answers in time all the same.
        gate.armed = true;
        const completing = yield* uploads
          .complete({ token: ready.token, sha256: sha256(file) })
          .pipe(
            Effect.provideService(AssetSigner.AssetSigner, yield* signalsTokenCheck(checked)),
            Effect.forkChild,
          );
        yield* Deferred.await(checked);
        yield* TestClock.adjust("20 seconds");
        const answered = completing.pollUnsafe();
        expect(answered && Exit.isSuccess(answered) ? answered.value : answered).toMatchObject({
          ok: false,
          status: 202,
        });
        // Its assembly started while the other upload was still sampling.
        yield* Deferred.await(gate.started);

        yield* Deferred.succeed(disk.sampled, undefined);
        expect(yield* Fiber.join(slowChunk)).toEqual({ ok: true });
        yield* Deferred.succeed(gate.open, undefined);
        expect(yield* uploads.complete({ token: ready.token, sha256: sha256(file) })).toEqual({
          ok: true,
        });
      }).pipe(
        Effect.ensuring(
          Effect.all([
            Deferred.succeed(disk.sampled, undefined),
            Deferred.succeed(gate.open, undefined),
          ]),
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest));
  });

  it.effect("counts the wait for its own session against a complete's deadline", () => {
    const sizeBytes = PROVIDER_SEND_TURN_MAX_FILE_BYTES + 1;
    const freeDiskBytes = sizeBytes * 2 + GiB;
    return Effect.gen(function* () {
      const disk = yield* firstSampleWaits(freeDiskBytes);
      const uploads = yield* makeChunkedAttachmentUploads;
      const file = new Uint8Array(sizeBytes);
      const { token } = yield* mint(sizeBytes);
      const checked = yield* Deferred.make<void>();
      return yield* Effect.gen(function* () {
        // The first chunk opens the session and waits on a slow sample of the free space.
        const firstChunk = yield* sendChunk(uploads, token, file, 0).pipe(
          Effect.provideService(FreeDiskBytes, disk.read),
          Effect.forkChild,
        );
        yield* Deferred.await(disk.sampling);

        // A complete waits for that session, and answers in time all the same.
        const completing = yield* uploads
          .complete({ token, sha256: sha256(file) })
          .pipe(
            Effect.provideService(AssetSigner.AssetSigner, yield* signalsTokenCheck(checked)),
            Effect.forkChild,
          );
        yield* Deferred.await(checked);
        yield* TestClock.adjust("20 seconds");
        const answered = completing.pollUnsafe();
        expect(answered && Exit.isSuccess(answered) ? answered.value : answered).toMatchObject({
          ok: false,
          status: 202,
        });

        yield* Deferred.succeed(disk.sampled, undefined);
        expect(yield* Fiber.join(firstChunk)).toEqual({ ok: true });
      }).pipe(Effect.ensuring(Deferred.succeed(disk.sampled, undefined)));
    }).pipe(Effect.scoped, Effect.provide(layerTest));
  });

  it.effect("ends a session still opening whose abort mark expired meanwhile", () => {
    const sizeBytes = PROVIDER_SEND_TURN_MAX_FILE_BYTES + 1;
    const freeDiskBytes = sizeBytes * 2 + GiB;
    return Effect.gen(function* () {
      const disk = yield* firstSampleWaits(freeDiskBytes);
      const uploads = yield* makeChunkedAttachmentUploads;
      const firstChunk = new Uint8Array(CHUNK);
      const send = (token: string) =>
        uploads
          .receiveChunk({
            token,
            index: 0,
            sha256: sha256(firstChunk),
            body: Stream.make(firstChunk),
          })
          .pipe(Effect.provideService(FreeDiskBytes, disk.read));
      const { token } = yield* mint(sizeBytes);
      return yield* Effect.gen(function* () {
        // The first chunk opens the session a minute before the token's start window closes, and
        // waits on a slow sample of the free space. The client aborts.
        yield* TestClock.adjust(ATTACHMENT_UPLOAD_URL_TTL_MS - 60_000);
        const opening = yield* send(token).pipe(Effect.forkChild);
        yield* Deferred.await(disk.sampling);
        yield* uploads.abort(token);

        // The abort's mark goes with the start window, before the session is listed.
        yield* TestClock.adjust("61 seconds");
        yield* uploads.sweep;
        yield* Deferred.succeed(disk.sampled, undefined);
        expect(yield* Fiber.join(opening)).toEqual({
          ok: false,
          status: 404,
          detail: "Upload expired.",
        });
        expect(uploads.sessionCount()).toBe(0);
        const next = yield* mint(sizeBytes);
        expect(yield* send(next.token)).toEqual({ ok: true });
      }).pipe(Effect.ensuring(Deferred.succeed(disk.sampled, undefined)));
    }).pipe(Effect.scoped, Effect.provide(layerTest));
  });

  it.effect("sweeps and shuts down while a chunk's cleanup hangs", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const { fileSystem: tracked, gate } = yield* trackPartials(fileSystem);
      const uploadsScope = yield* Scope.make();
      const uploads = yield* makeChunkedAttachmentUploads.pipe(
        Effect.provideService(FileSystem.FileSystem, tracked),
        Scope.provide(uploadsScope),
      );
      const file = new Uint8Array(NodeCrypto.randomBytes(CHUNK + 5));
      const stuck = yield* mint(file.byteLength);
      const quiet = yield* mint(file.byteLength);
      const first = chunkOf(file, 0);
      return yield* Effect.gen(function* () {
        // A chunk request stalls halfway, opening the first session.
        const halfRead = yield* Deferred.make<void>();
        yield* uploads
          .receiveChunk({
            token: stuck.token,
            index: 0,
            sha256: sha256(first),
            body: Stream.make(first.subarray(0, CHUNK / 2)).pipe(
              Stream.tap(() => Deferred.succeed(halfRead, undefined)),
              Stream.concat(Stream.never),
            ),
          })
          .pipe(Effect.forkChild);
        yield* Deferred.await(halfRead);
        // Another upload sends a chunk and goes quiet.
        expect(yield* sendChunk(uploads, quiet.token, file, 0)).toEqual({ ok: true });

        // The stalled chunk is sent again, and the removal of its partial copy hangs.
        gate.armed = true;
        yield* sendChunk(uploads, stuck.token, file, 0).pipe(Effect.forkChild);
        yield* Deferred.await(gate.started);

        // Past the idle limit, a sweep ends the quiet session without waiting on the other.
        yield* TestClock.adjust("11 minutes");
        const sweeping = yield* uploads.sweep.pipe(
          Effect.timeoutOption("1 second"),
          Effect.forkChild({ startImmediately: true }),
        );
        yield* TestClock.adjust("1 second");
        expect(Option.isSome(yield* Fiber.join(sweeping))).toBe(true);
        expect(uploads.sessionCount()).toBe(1);

        // A shutdown waits a while, not for ever; what the removal leaves is swept at next start.
        const closing = yield* Scope.close(uploadsScope, Exit.void).pipe(
          Effect.timeoutOption("1 minute"),
          Effect.forkChild({ startImmediately: true }),
        );
        yield* TestClock.adjust("1 minute");
        expect(Option.isSome(yield* Fiber.join(closing))).toBe(true);
      }).pipe(Effect.ensuring(Deferred.succeed(gate.open, undefined)));
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect(
    "counts a session directory it cannot remove against the disk room until it goes",
    () => {
      const sizeBytes = PROVIDER_SEND_TURN_MAX_FILE_BYTES + 1;
      const freeDiskBytes = sizeBytes * 2 + GiB;
      return Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        let stuck = true;
        // Session directories cannot be removed until the test says so.
        const stuckDirectories: FileSystem.FileSystem = {
          ...fileSystem,
          remove: (target, options) =>
            stuck &&
            options?.recursive === true &&
            path.basename(path.dirname(target)) === "attachment-upload-sessions"
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag: "Busy",
                    module: "FileSystem",
                    method: "remove",
                    pathOrDescriptor: target,
                    description: "The directory is in use.",
                  }),
                )
              : fileSystem.remove(target, options),
        };
        const uploads = yield* makeChunkedAttachmentUploads.pipe(
          Effect.provideService(FileSystem.FileSystem, stuckDirectories),
        );
        const firstChunk = new Uint8Array(CHUNK);
        const send = (token: string) =>
          uploads.receiveChunk({
            token,
            index: 0,
            sha256: sha256(firstChunk),
            body: Stream.make(firstChunk),
          });
        const abandoned = yield* mint(sizeBytes);
        expect(yield* send(abandoned.token)).toEqual({ ok: true });

        // The client aborts, but the session's directory stays, and so does its claim on the room.
        yield* uploads.abort(abandoned.token);
        expect(uploads.sessionCount()).toBe(0);
        const next = yield* mint(sizeBytes);
        expect(yield* send(next.token)).toMatchObject({ ok: false, status: 507 });

        // Once a sweep removes it, its room is free.
        stuck = false;
        yield* uploads.sweep;
        yield* uploads.settled;
        expect(yield* fileSystem.readDirectory(uploads.sessionsRoot)).toEqual([]);
        expect(yield* send(next.token)).toEqual({ ok: true });
      }).pipe(
        Effect.scoped,
        Effect.provideService(FreeDiskBytes, () => Effect.succeed(freeDiskBytes)),
        Effect.provide(layerTest),
      );
    },
  );

  it.effect(
    "counts what an earlier run left against the disk room until a sweep removes it",
    () => {
      const sizeBytes = PROVIDER_SEND_TURN_MAX_FILE_BYTES + 1;
      const freeDiskBytes = sizeBytes * 2 + GiB;
      return Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const config = yield* ServerConfig.ServerConfig;
        const path = yield* Path.Path;
        const sessionsRoot = path.join(config.stateDir, "attachment-upload-sessions");
        const leftover = path.join(sessionsRoot, "pending-earlier.0");
        yield* fileSystem.makeDirectory(leftover, { recursive: true });
        yield* fileSystem.writeFile(path.join(leftover, "0"), new Uint8Array(16));
        let stuck = true;
        // The leftover cannot be removed, nor the directory holding it, until the test says so.
        const stuckLeftover: FileSystem.FileSystem = {
          ...fileSystem,
          remove: (target, options) =>
            stuck && (target === leftover || target === sessionsRoot)
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag: "Busy",
                    module: "FileSystem",
                    method: "remove",
                    pathOrDescriptor: target,
                    description: "The directory is in use.",
                  }),
                )
              : fileSystem.remove(target, options),
        };
        const uploads = yield* makeChunkedAttachmentUploads.pipe(
          Effect.provideService(FileSystem.FileSystem, stuckLeftover),
        );
        const firstChunk = new Uint8Array(CHUNK);
        const send = (token: string) =>
          uploads.receiveChunk({
            token,
            index: 0,
            sha256: sha256(firstChunk),
            body: Stream.make(firstChunk),
          });

        // The room it takes is counted, so a large upload that would need it is refused.
        const { token } = yield* mint(sizeBytes);
        expect(yield* send(token)).toMatchObject({ ok: false, status: 507 });

        stuck = false;
        yield* uploads.sweep;
        yield* uploads.settled;
        expect(yield* fileSystem.exists(leftover)).toBe(false);
        expect(yield* send(token)).toEqual({ ok: true });
      }).pipe(
        Effect.scoped,
        Effect.provideService(FreeDiskBytes, () => Effect.succeed(freeDiskBytes)),
        Effect.provide(layerTest),
      );
    },
  );

  it.effect("refuses images, bad indexes and malformed checksums", () =>
    Effect.gen(function* () {
      const uploads = yield* makeChunkedAttachmentUploads;
      const image = yield* issueAttachmentUploadUrl({
        name: "photo.png",
        mimeType: "image/png",
        sizeBytes: 6,
      });
      const bytes = new Uint8Array(6);
      expect(
        yield* uploads.receiveChunk({
          token: image.relativeUrl.slice(`${ATTACHMENT_UPLOAD_ROUTE_PREFIX}/`.length),
          index: 0,
          sha256: sha256(bytes),
          body: Stream.make(bytes),
        }),
      ).toMatchObject({ status: 404 });

      const { token } = yield* mint(CHUNK + 1);
      expect(
        yield* uploads.receiveChunk({
          token,
          index: 2,
          sha256: sha256(bytes),
          body: Stream.make(bytes),
        }),
      ).toMatchObject({ status: 400 });
      expect(
        yield* uploads.receiveChunk({ token, index: 1, sha256: "abc", body: Stream.make(bytes) }),
      ).toMatchObject({ status: 400 });
      expect(uploads.sessionCount()).toBe(0);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("answers chunk, complete and abort requests on its route", () =>
    Effect.gen(function* () {
      const services = yield* Layer.build(
        HttpRouter.serve(chunkedAttachmentUploadRouteLayer, { disableListenLog: true }).pipe(
          Layer.provideMerge(NodeHttpServer.layerTest),
        ),
      );
      const client = Context.get(services, HttpClient.HttpClient);
      const post = (path: string, body?: Uint8Array) =>
        client
          .execute(
            HttpClientRequest.post(`${SCIENT_CHUNKED_UPLOAD_ROUTE_PREFIX}/${path}`).pipe(
              body === undefined
                ? (request) => request
                : HttpClientRequest.bodyUint8Array(body, "application/octet-stream"),
            ),
          )
          .pipe(Effect.provideService(HttpClient.TracerPropagationEnabled, false));

      const file = new Uint8Array(NodeCrypto.randomBytes(CHUNK + 99));
      const { attachmentId, token } = yield* mint(file.byteLength);
      const first = chunkOf(file, 0);
      const last = chunkOf(file, 1);

      expect((yield* post(`${token}/chunks/0?sha256=${sha256(first)}`, first)).status).toBe(204);
      expect((yield* post(`${token}/chunks/1?sha256=${"0".repeat(64)}`, last)).status).toBe(422);
      expect((yield* post(`${token}/chunks/x?sha256=${sha256(last)}`, last)).status).toBe(400);
      expect((yield* post(`${token}/rename`)).status).toBe(404);
      expect((yield* post(`not.signed/chunks/0?sha256=${sha256(first)}`, first)).status).toBe(404);

      const incomplete = yield* post(`${token}/complete?sha256=${sha256(file)}`);
      expect(incomplete.status).toBe(409);
      expect(yield* incomplete.json).toEqual({ missingChunks: [1] });

      expect((yield* post(`${token}/chunks/1?sha256=${sha256(last)}`, last)).status).toBe(204);
      expect((yield* post(`${token}/complete?sha256=${sha256(file)}`)).status).toBe(204);
      expect(sha256((yield* storedBytes(attachmentId))!)).toBe(sha256(file));

      // An abort after the file is stored changes nothing.
      expect((yield* post(`${token}/abort`)).status).toBe(204);
      expect(sha256((yield* storedBytes(attachmentId))!)).toBe(sha256(file));
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});
