// @effect-diagnostics nodeBuiltinImport:off -- streaming SHA-256 is a crypto boundary missing from Effect's API.
import * as NodeCrypto from "node:crypto";
import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import {
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  SCIENT_CHUNKED_UPLOAD_CHUNK_BYTES,
  SCIENT_CHUNKED_UPLOAD_MAX_FILE_BYTES,
  SCIENT_CHUNKED_UPLOAD_ROUTE_PREFIX,
  SCIENT_CHUNKED_UPLOAD_SESSION_IDLE_MS,
  SCIENT_CHUNKED_UPLOAD_SHA256_PATTERN,
  scientChunkedUploadChunkCount,
  scientChunkedUploadChunkLength,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import {
  type AttachmentUploadClaims,
  reserveLargeUploadSpace,
  storeAttachmentUpload,
  validateAttachmentUploadToken,
} from "../../assets/AttachmentUpload.ts";
import { resolveAttachmentRelativePath } from "../../attachmentPaths.ts";
import { attachmentFileExtension } from "../../attachmentStore.ts";
import * as ServerConfig from "../../config.ts";
import { allowLongUpload } from "../../httpResponseErrorGuard.ts";
import * as DocumentText from "../../provider/DocumentText.ts";
import { requestUrl } from "../../requestUrl.ts";

/** Where chunks wait for assembly, beside the attachments on the same disk. */
const SESSIONS_DIRECTORY = "attachment-upload-sessions";
const SWEEP_INTERVAL_MS = 60_000;
/** A `complete` whose response was lost is answered again for this long. */
const COMPLETED_MEMORY_MS = SCIENT_CHUNKED_UPLOAD_SESSION_IDLE_MS;
/** A `complete` answers 202 past this, well inside a proxy's response timeout, and is asked again. */
const COMPLETE_WAIT_MS = 20_000;
const ATTACHMENT_ID_PATTERN = /^[a-z0-9-]+$/;

type ChunkedUploadResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly status: number;
      readonly detail: string;
      readonly missingChunks?: ReadonlyArray<number>;
    };

interface ChunkWriter {
  /** Completed when a resend of the same chunk replaces this request, or the session ends. */
  readonly stop: Deferred.Deferred<ChunkedUploadResult>;
  /** Completed once this request has removed its partial copy. */
  readonly done: Deferred.Deferred<void>;
}

interface UploadSession {
  readonly claims: AttachmentUploadClaims;
  readonly directory: string;
  readonly chunkCount: number;
  /** Holds the disk room until the session ends. */
  readonly scope: Scope.Closeable;
  lastActivityMs: number;
  /** The one request writing each chunk. */
  readonly writers: Map<number, ChunkWriter>;
  /** Runs apart from the request that started it, so a dropped connection cannot strand it. */
  assembly: { readonly sha256: string; readonly fiber: Fiber.Fiber<ChunkedUploadResult> } | null;
}

const ok: ChunkedUploadResult = { ok: true };

const fail = (status: number, detail: string): ChunkedUploadResult => ({
  ok: false,
  status,
  detail,
});

const missing = (missingChunks: ReadonlyArray<number>): ChunkedUploadResult => ({
  ok: false,
  status: 409,
  detail: "Some chunks are missing.",
  missingChunks,
});

const sha256Hex = () => NodeCrypto.createHash("sha256");

/**
 * Chunked uploads for routes whose body limit is below the file: each chunk arrives on its own
 * request under the signed token `attachments.createUploadUrl` minted, and the finished file goes
 * through `storeAttachmentUpload`, as a single-request upload does.
 */
export const makeChunkedAttachmentUploads = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const uploadsScope = yield* Effect.scope;
  const sessionsRoot = path.join(config.stateDir, SESSIONS_DIRECTORY);
  // The directory `storeAttachmentUpload` keys its disk claims by, so both see each other's.
  const attachmentsDirectory = path.resolve(config.attachmentsDir);
  const sessions = new Map<string, UploadSession>();
  const completed = new Map<string, { readonly expiresAtMs: number; readonly sha256: string }>();
  const transitions = yield* Semaphore.make(1);

  // Sessions live in memory, so chunks left from an earlier run belong to none.
  yield* fileSystem
    .remove(sessionsRoot, { recursive: true, force: true })
    .pipe(Effect.orElseSucceed(() => undefined));

  const chunkPath = (session: UploadSession, index: number) =>
    path.join(session.directory, String(index));
  const chunkLength = (claims: AttachmentUploadClaims, index: number) =>
    scientChunkedUploadChunkLength(claims.sizeBytes, SCIENT_CHUNKED_UPLOAD_CHUNK_BYTES, index);
  const removeQuietly = (target: string) =>
    fileSystem
      .remove(target, { recursive: true, force: true })
      .pipe(Effect.orElseSucceed(() => undefined));

  /** Call while holding `transitions`. Whole, so the disk claim is always given back. */
  const endSessionLocked = (attachmentId: string, session: UploadSession) =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        if (sessions.get(attachmentId) === session) sessions.delete(attachmentId);
        for (const writer of session.writers.values()) {
          yield* Deferred.succeed(writer.stop, fail(409, "Upload session ended."));
        }
        yield* Scope.close(session.scope, Exit.void);
        yield* removeQuietly(session.directory);
      }),
    );
  const endSession = (attachmentId: string, session: UploadSession) =>
    transitions.withPermits(1)(endSessionLocked(attachmentId, session));

  /** Call while holding `transitions`, uninterruptibly: a claim is either registered or released. */
  const openSession = Effect.fnUntraced(function* (claims: AttachmentUploadClaims, nowMs: number) {
    // The token only starts a session; an active session outlives it.
    if (claims.expiresAt <= nowMs) return fail(404, "Upload expired.");
    const random = yield* SecureRandom.SecureRandom;
    // One directory per session, so an ended session's requests never touch a later one's.
    const directory = path.join(sessionsRoot, `${claims.attachmentId}.${yield* random.uuidV4()}`);
    yield* fileSystem.makeDirectory(attachmentsDirectory, { recursive: true });
    yield* fileSystem.makeDirectory(directory, { recursive: true });
    const scope = yield* Scope.make();
    // The same claim a direct upload holds: the file and its send copy, on top of the reserve.
    // One request per chunk, and chunks dropped as they are assembled, keep the session within it.
    const reserved =
      claims.sizeBytes <= PROVIDER_SEND_TURN_MAX_FILE_BYTES ||
      (yield* reserveLargeUploadSpace(attachmentsDirectory, claims.sizeBytes).pipe(
        Scope.provide(scope),
      ));
    if (!reserved) {
      yield* Scope.close(scope, Exit.void);
      yield* removeQuietly(directory);
      return fail(507, "Not enough disk space for this file.");
    }
    const session: UploadSession = {
      claims,
      directory,
      chunkCount: scientChunkedUploadChunkCount(
        claims.sizeBytes,
        SCIENT_CHUNKED_UPLOAD_CHUNK_BYTES,
      ),
      scope,
      lastActivityMs: nowMs,
      writers: new Map(),
      assembly: null,
    };
    sessions.set(claims.attachmentId, session);
    return session;
  });

  /**
   * Finds or opens the session and makes this request the chunk's only writer, under the lock
   * the sweep and `complete` take, so neither ends or assembles a session while a chunk arrives.
   * A resend replaces the request before it: that one may be stalled on a connection that is
   * already gone, and it removes its partial copy before the resend writes.
   */
  const enterSession = (claims: AttachmentUploadClaims, index: number) =>
    transitions.withPermits(1)(
      Effect.uninterruptible(
        Effect.gen(function* () {
          const nowMs = yield* Clock.currentTimeMillis;
          const existing = sessions.get(claims.attachmentId);
          if (existing?.assembly) return fail(409, "Upload is being assembled.");
          const session = existing ?? (yield* openSession(claims, nowMs));
          if ("ok" in session) return session;
          const writer: ChunkWriter = {
            stop: yield* Deferred.make<ChunkedUploadResult>(),
            done: yield* Deferred.make<void>(),
          };
          const previous = session.writers.get(index);
          session.writers.set(index, writer);
          session.lastActivityMs = nowMs;
          if (previous) yield* Deferred.succeed(previous.stop, fail(503, "Chunk was sent again."));
          return { session, writer, previous };
        }),
      ),
    );

  const claimsFor = Effect.fn("ChunkedAttachmentUploads.claimsFor")(function* (token: string) {
    const claims = yield* validateAttachmentUploadToken(token, { acceptExpired: true });
    if (
      !claims ||
      claims.type !== "file" ||
      !ATTACHMENT_ID_PATTERN.test(claims.attachmentId) ||
      claims.sizeBytes > SCIENT_CHUNKED_UPLOAD_MAX_FILE_BYTES
    ) {
      return null;
    }
    return claims;
  });

  const touch = (session: UploadSession) =>
    Effect.map(Clock.currentTimeMillis, (nowMs) => {
      session.lastActivityMs = nowMs;
    });

  /** Stores one chunk once its bytes match its SHA-256; a resend replaces it. */
  const receiveChunk = Effect.fn("ChunkedAttachmentUploads.receiveChunk")(function* (input: {
    readonly token: string;
    readonly index: number;
    readonly sha256: string;
    readonly body: HttpServerRequest.HttpServerRequest["stream"];
  }) {
    const claims = yield* claimsFor(input.token);
    if (!claims) return fail(404, "Not Found");
    if (completed.has(claims.attachmentId)) return fail(409, "Upload already complete.");
    const chunkCount = scientChunkedUploadChunkCount(
      claims.sizeBytes,
      SCIENT_CHUNKED_UPLOAD_CHUNK_BYTES,
    );
    if (!Number.isSafeInteger(input.index) || input.index < 0 || input.index >= chunkCount) {
      return fail(400, "Chunk index is out of range.");
    }
    if (!SCIENT_CHUNKED_UPLOAD_SHA256_PATTERN.test(input.sha256)) {
      return fail(400, "Chunk SHA-256 is missing or malformed.");
    }
    const entered = yield* enterSession(claims, input.index).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Failed to open an upload session.", {
          attachmentId: claims.attachmentId,
          cause,
        }).pipe(Effect.as(fail(500, "Failed to store chunk."))),
      ),
    );
    if ("ok" in entered) return entered;
    const { session, writer, previous } = entered;

    const expectedBytes = chunkLength(claims, input.index);
    let partPath: string | undefined;
    const write = Effect.gen(function* () {
      if (previous) yield* Deferred.await(previous.done);
      const random = yield* SecureRandom.SecureRandom;
      partPath = path.join(session.directory, `${input.index}.${yield* random.uuidV4()}.part`);
      const hash = sha256Hex();
      let receivedBytes = 0;
      yield* Stream.run(
        input.body.pipe(
          Stream.takeWhile((bytes) => {
            receivedBytes += bytes.byteLength;
            return receivedBytes <= expectedBytes;
          }),
          Stream.tap((bytes) => Effect.sync(() => hash.update(bytes))),
        ),
        fileSystem.sink(partPath),
      );
      if (receivedBytes !== expectedBytes) {
        return fail(400, `Chunk was ${receivedBytes} bytes, expected ${expectedBytes}.`);
      }
      if (hash.digest("hex") !== input.sha256) {
        return fail(422, "Chunk SHA-256 does not match its bytes.");
      }
      if (sessions.get(claims.attachmentId) !== session) return fail(409, "Upload session ended.");
      yield* fileSystem.rename(partPath, chunkPath(session, input.index));
      return ok;
    });
    return yield* Effect.raceFirst(write, Deferred.await(writer.stop)).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Failed to store an upload chunk.", {
          attachmentId: claims.attachmentId,
          index: input.index,
          cause,
        }).pipe(Effect.as(fail(500, "Failed to store chunk."))),
      ),
      Effect.ensuring(
        Effect.all([
          // Read when the request ends: the part path is chosen once the chunk starts.
          Effect.suspend(() => (partPath === undefined ? Effect.void : removeQuietly(partPath))),
          Effect.suspend(() => {
            if (session.writers.get(input.index) === writer) session.writers.delete(input.index);
            // A session that ended while this chunk arrived may have kept its directory for it.
            return sessions.get(claims.attachmentId) === session
              ? touch(session)
              : removeQuietly(session.directory);
          }),
          Deferred.succeed(writer.done, undefined),
        ]),
      ),
    );
  });

  /** The whole file's SHA-256 once every chunk is present; chunks are dropped as they are read. */
  const assemble = Effect.fnUntraced(function* (session: UploadSession, sha256: string) {
    const { claims } = session;
    const missingChunks: Array<number> = [];
    for (let index = 0; index < session.chunkCount; index++) {
      const size = yield* fileSystem.stat(chunkPath(session, index)).pipe(
        Effect.map((info) => Number(info.size)),
        Effect.orElseSucceed(() => -1),
      );
      if (size !== chunkLength(claims, index)) missingChunks.push(index);
    }
    if (missingChunks.length > 0) return missing(missingChunks);

    const hash = sha256Hex();
    let checksumMismatch = false;
    // The store's body type admits no typed failure, so a read error or a wrong checksum ends
    // the stream as a defect; the store publishes nothing and removes its partial copy.
    // Each chunk goes once it is read, so the chunks, the store's copy and a published copy
    // that a file system without hard links needs never take more than the file twice over.
    const indexes = Array.from({ length: session.chunkCount }, (_, index) => index);
    const assembled = Stream.fromIterable(indexes).pipe(
      Stream.flatMap((index) =>
        fileSystem
          .stream(chunkPath(session, index))
          .pipe(Stream.concat(Stream.fromEffectDrain(removeQuietly(chunkPath(session, index))))),
      ),
      Stream.tap((bytes) => Effect.sync(() => hash.update(bytes))),
      Stream.concat(
        Stream.fromEffectDrain(
          Effect.suspend(() => {
            if (hash.digest("hex") === sha256) return Effect.void;
            checksumMismatch = true;
            return Effect.fail("checksum-mismatch" as const);
          }),
        ),
      ),
      Stream.orDie,
    );
    const stored = yield* Effect.exit(
      storeAttachmentUpload(claims, assembled, { spaceReserved: true }),
    );
    if (checksumMismatch) return fail(422, "File SHA-256 does not match its chunks.");
    if (Exit.isFailure(stored)) {
      yield* Effect.logError("Failed to assemble a chunked upload.", {
        attachmentId: claims.attachmentId,
        cause: stored.cause,
      });
      return fail(500, "Failed to assemble upload.");
    }
    const result: ChunkedUploadResult = stored.value;
    return result;
  });

  /** Keeps a session whose chunks are missing for the client to fill in; ends it otherwise. */
  const runAssembly = (session: UploadSession, sha256: string) =>
    assemble(session, sha256).pipe(
      Effect.onExit((exit) =>
        transitions.withPermits(1)(
          Effect.gen(function* () {
            const nowMs = yield* Clock.currentTimeMillis;
            session.assembly = null;
            const result = Exit.isSuccess(exit) ? exit.value : null;
            if (result?.ok) {
              completed.set(session.claims.attachmentId, {
                expiresAtMs: nowMs + COMPLETED_MEMORY_MS,
                sha256,
              });
            }
            if (result && !result.ok && result.missingChunks) {
              session.lastActivityMs = nowMs;
              return;
            }
            yield* endSessionLocked(session.claims.attachmentId, session);
          }),
        ),
      ),
    );

  /**
   * No session: a restart lost it, or the file was stored and the response lost. A stored file
   * that matches is the answer; otherwise every chunk is missing while the token can start one.
   */
  const recoverSession = Effect.fnUntraced(function* (
    claims: AttachmentUploadClaims,
    sha256: string,
  ) {
    const finalPath = resolveAttachmentRelativePath({
      attachmentsDir: config.attachmentsDir,
      relativePath: `${claims.attachmentId}${attachmentFileExtension(claims.name)}`,
    });
    const stored = finalPath
      ? yield* fileSystem.stat(finalPath).pipe(Effect.option)
      : Option.none<FileSystem.File.Info>();
    if (finalPath && Option.isSome(stored)) {
      if (Number(stored.value.size) !== claims.sizeBytes) {
        return fail(409, "Attachment already uploaded.");
      }
      const digest = yield* fileSystem.stream(finalPath).pipe(
        Stream.runFold(sha256Hex, (hash, bytes) => hash.update(bytes)),
        Effect.map((hash) => hash.digest("hex")),
      );
      if (digest !== sha256) return fail(409, "Attachment already uploaded.");
      // A restart between publishing and reading the file's text would have skipped this.
      const documents = yield* DocumentText.DocumentText;
      yield* documents.ensure(finalPath);
      completed.set(claims.attachmentId, {
        expiresAtMs: (yield* Clock.currentTimeMillis) + COMPLETED_MEMORY_MS,
        sha256,
      });
      return ok;
    }
    if (claims.expiresAt <= (yield* Clock.currentTimeMillis)) return fail(404, "Upload expired.");
    const chunkCount = scientChunkedUploadChunkCount(
      claims.sizeBytes,
      SCIENT_CHUNKED_UPLOAD_CHUNK_BYTES,
    );
    return missing(Array.from({ length: chunkCount }, (_, index) => index));
  });

  /**
   * Assembles the chunks into the attachment store once every one is present and the whole file
   * matches its SHA-256. Missing chunks are named, so the client sends them and completes again.
   * A long assembly answers 202 and keeps going; the client asks again.
   */
  const complete = Effect.fn("ChunkedAttachmentUploads.complete")(function* (input: {
    readonly token: string;
    readonly sha256: string;
  }) {
    const claims = yield* claimsFor(input.token);
    if (!claims) return fail(404, "Not Found");
    if (!SCIENT_CHUNKED_UPLOAD_SHA256_PATTERN.test(input.sha256)) {
      return fail(400, "File SHA-256 is missing or malformed.");
    }
    const remembered = completed.get(claims.attachmentId);
    if (remembered) {
      return remembered.sha256 === input.sha256 ? ok : fail(409, "Attachment already uploaded.");
    }
    const assembly = yield* transitions.withPermits(1)(
      Effect.uninterruptible(
        Effect.gen(function* () {
          const session = sessions.get(claims.attachmentId);
          if (!session) return null;
          if (session.assembly) {
            return session.assembly.sha256 === input.sha256
              ? session.assembly
              : fail(409, "Upload is being assembled.");
          }
          if (session.writers.size > 0) return fail(503, "Upload is still receiving chunks.");
          const fiber = yield* runAssembly(session, input.sha256).pipe(Effect.forkIn(uploadsScope));
          session.assembly = { sha256: input.sha256, fiber };
          return session.assembly;
        }),
      ),
    );
    if (assembly === null) return yield* recoverSession(claims, input.sha256);
    if ("ok" in assembly) return assembly;
    const exit = yield* Fiber.await(assembly.fiber).pipe(Effect.timeoutOption(COMPLETE_WAIT_MS));
    if (Option.isNone(exit)) return fail(202, "Upload is being assembled.");
    // Stopped by an abort or a shutdown; asking again finds out which.
    return Exit.isSuccess(exit.value)
      ? exit.value.value
      : fail(503, "Upload assembly was interrupted.");
  });

  /** Drops a session the client gave up on, stopping its assembly if one is running. */
  const abort = Effect.fn("ChunkedAttachmentUploads.abort")(function* (token: string) {
    const claims = yield* claimsFor(token);
    if (!claims) return;
    const assembling = yield* transitions.withPermits(1)(
      Effect.gen(function* () {
        const session = sessions.get(claims.attachmentId);
        if (!session) return null;
        if (session.assembly) return session.assembly.fiber;
        yield* endSessionLocked(claims.attachmentId, session);
        return null;
      }),
    );
    // The assembly ends its session as it stops.
    if (assembling) yield* Fiber.interrupt(assembling);
  });

  /** Ends sessions idle past their limit, so abandoned chunks and disk claims do not stay. */
  const sweep = transitions.withPermits(1)(
    Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      for (const [attachmentId, session] of Array.from(sessions)) {
        if (
          session.assembly === null &&
          session.writers.size === 0 &&
          nowMs - session.lastActivityMs >= SCIENT_CHUNKED_UPLOAD_SESSION_IDLE_MS
        ) {
          yield* endSessionLocked(attachmentId, session);
        }
      }
      for (const [attachmentId, { expiresAtMs }] of Array.from(completed)) {
        if (expiresAtMs <= nowMs) completed.delete(attachmentId);
      }
    }),
  );

  yield* sweep.pipe(
    Effect.repeat(Schedule.spaced(SWEEP_INTERVAL_MS)),
    Effect.ignore,
    Effect.forkScoped,
  );
  // Assemblies forked later stop first and end their own sessions.
  yield* Effect.addFinalizer(() =>
    Effect.forEach(Array.from(sessions), ([attachmentId, session]) =>
      endSession(attachmentId, session),
    ),
  );

  return {
    receiveChunk,
    complete,
    abort,
    sweep,
    /** For tests: the sessions in progress. */
    sessionCount: () => sessions.size,
    sessionsRoot,
  };
});

export type ChunkedAttachmentUploads = Effect.Success<typeof makeChunkedAttachmentUploads>;
const respond = (result: ChunkedUploadResult) =>
  result.ok
    ? HttpServerResponse.empty({ status: 204 })
    : result.missingChunks
      ? HttpServerResponse.jsonUnsafe({ missingChunks: result.missingChunks }, { status: 409 })
      : HttpServerResponse.text(result.detail, { status: result.status });

/** `{prefix}/{token}/chunks/{index}`, `{prefix}/{token}/complete` and `{prefix}/{token}/abort`. */
export const chunkedAttachmentUploadRouteLayer = Layer.unwrap(
  Effect.gen(function* () {
    const uploads = yield* makeChunkedAttachmentUploads;
    return HttpRouter.add(
      "POST",
      `${SCIENT_CHUNKED_UPLOAD_ROUTE_PREFIX}/*`,
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const url = requestUrl(request);
        if (Option.isNone(url)) return HttpServerResponse.text("Bad Request", { status: 400 });
        const segments = url.value.pathname
          .slice(`${SCIENT_CHUNKED_UPLOAD_ROUTE_PREFIX}/`.length)
          .split("/");
        const [token, action, index] = segments;
        if (!token) return HttpServerResponse.empty({ status: 404 });
        const sha256 = url.value.searchParams.get("sha256") ?? "";
        if (action === "chunks" && index !== undefined && segments.length === 3) {
          // Keep the request stream in the route scope until the response is sent.
          const scope = yield* Effect.scope;
          return respond(
            yield* uploads.receiveChunk({
              token,
              index: /^\d+$/.test(index) ? Number(index) : -1,
              sha256,
              body: Stream.fromPull(
                Effect.suspend(() => {
                  allowLongUpload(NodeHttpServerRequest.toIncomingMessage(request));
                  return Stream.toPull(request.stream);
                }).pipe(Effect.provideService(Scope.Scope, scope)),
              ),
            }),
          );
        }
        if (action === "complete" && segments.length === 2) {
          return respond(yield* uploads.complete({ token, sha256 }));
        }
        if (action === "abort" && segments.length === 2) {
          yield* uploads.abort(token);
          return HttpServerResponse.empty({ status: 204 });
        }
        return HttpServerResponse.empty({ status: 404 });
      }),
      // Spans and request logs redact the token, as on the single-request upload route.
      { redactedParams: ["*"] },
    );
  }),
);
