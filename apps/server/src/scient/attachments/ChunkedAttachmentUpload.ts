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
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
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

interface ChunkInput {
  readonly index: number;
  readonly sha256: string;
  readonly body: HttpServerRequest.HttpServerRequest["stream"];
}

/** One request's chunk, written by a fiber of its session. */
interface ChunkWriter {
  readonly fiber: Fiber.Fiber<ChunkedUploadResult>;
  /** The answer for its request once a resend replaced it. */
  replacedWith: ChunkedUploadResult | null;
}

/** The assembly of a session's chunks, or after a restart the check of a file already stored. */
interface SessionJob {
  readonly sha256: string;
  readonly fiber: Fiber.Fiber<ChunkedUploadResult>;
}

interface UploadSession {
  readonly claims: AttachmentUploadClaims;
  /** Where its chunks wait; null for a session that only checks a stored file. */
  readonly directory: string | null;
  /** Holds the disk claim, the directory and every fiber of the session; closing it ends them. */
  readonly scope: Scope.Closeable;
  /** Every change to the session takes it, so writers, the job and the end never overlap. */
  readonly lock: Semaphore.Semaphore;
  closed: boolean;
  /** A partial chunk could not be removed, so the session's disk use is unknown and it ends. */
  cleanupFailed: boolean;
  lastActivityMs: number;
  /** The one writer of each chunk; it keeps the slot until its partial copy is gone. */
  readonly writers: Map<number, ChunkWriter>;
  job: SessionJob | null;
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

const wasAborted = fail(409, "Upload was aborted.");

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
  // Each session's scope is a child of this one, so a shutdown ends every session.
  const uploadsScope = yield* Effect.scope;
  const sessionsRoot = path.join(config.stateDir, SESSIONS_DIRECTORY);
  // The directory `storeAttachmentUpload` keys its disk claims by, so both see each other's.
  const attachmentsDirectory = path.resolve(config.attachmentsDir);
  const sessions = new Map<string, UploadSession>();
  const completed = new Map<string, { readonly expiresAtMs: number; readonly sha256: string }>();
  /** Uploads the client aborted, kept until their tokens can no longer start a session. */
  const aborted = new Map<string, number>();
  const attachmentLocks = new Map<string, { readonly lock: Semaphore.Semaphore; users: number }>();

  // Sessions live in memory, so chunks left from an earlier run belong to none.
  yield* fileSystem
    .remove(sessionsRoot, { recursive: true, force: true })
    .pipe(Effect.orElseSucceed(() => undefined));

  const chunkPath = (directory: string, index: number) => path.join(directory, String(index));
  const chunkLength = (claims: AttachmentUploadClaims, index: number) =>
    scientChunkedUploadChunkLength(claims.sizeBytes, SCIENT_CHUNKED_UPLOAD_CHUNK_BYTES, index);
  const chunkIndexes = (claims: AttachmentUploadClaims) =>
    Array.from(
      {
        length: scientChunkedUploadChunkCount(claims.sizeBytes, SCIENT_CHUNKED_UPLOAD_CHUNK_BYTES),
      },
      (_, index) => index,
    );
  const removeQuietly = (target: string) =>
    fileSystem
      .remove(target, { recursive: true, force: true })
      .pipe(Effect.orElseSucceed(() => undefined));

  /** Ends a session: its fibers stop, then its directory and its disk claim go. */
  const closeSession = (session: UploadSession) =>
    Effect.suspend(() => {
      session.closed = true;
      return Scope.close(session.scope, Exit.void);
    });

  /**
   * Runs `effect` holding the attachment's own lock, taken to find or open its session so it never
   * has two. Each attachment has its own, so a slow disk sample holds up no other upload.
   */
  const withAttachmentLock = <A, E, R>(attachmentId: string, effect: Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const entry = attachmentLocks.get(attachmentId) ?? {
          lock: Semaphore.makeUnsafe(1),
          users: 0,
        };
        entry.users += 1;
        attachmentLocks.set(attachmentId, entry);
        return entry;
      }),
      (entry) => entry.lock.withPermits(1)(effect),
      (entry) =>
        Effect.sync(() => {
          entry.users -= 1;
          if (entry.users === 0) attachmentLocks.delete(attachmentId);
        }),
    );

  /**
   * A session whose scope unlists it from `sessions` last, after its fibers, directory and claim:
   * whoever finds a closing session waits on its lock until the close is done.
   */
  const makeSession = Effect.fnUntraced(function* (
    claims: AttachmentUploadClaims,
    scope: Scope.Closeable,
    directory: string | null,
  ) {
    const session: UploadSession = {
      claims,
      directory,
      scope,
      lock: yield* Semaphore.make(1),
      closed: false,
      cleanupFailed: false,
      lastActivityMs: yield* Clock.currentTimeMillis,
      writers: new Map(),
      job: null,
    };
    yield* Scope.addFinalizer(
      scope,
      Effect.sync(() => {
        session.closed = true;
        if (sessions.get(claims.attachmentId) === session) sessions.delete(claims.attachmentId);
      }),
    );
    return session;
  });

  /**
   * Opens a session's scope with its disk claim and directory in it, and lists the session. Call
   * holding the attachment's lock, uninterruptibly: a claim is either a listed session's or given
   * back.
   */
  const openUploadSession = Effect.fnUntraced(function* (claims: AttachmentUploadClaims) {
    // The token only starts a session; an active session outlives it.
    if (claims.expiresAt <= (yield* Clock.currentTimeMillis)) return fail(404, "Upload expired.");
    if (aborted.has(claims.attachmentId)) return wasAborted;
    const scope = yield* Scope.fork(uploadsScope);
    const opened = yield* Effect.exit(
      Effect.gen(function* () {
        const random = yield* SecureRandom.SecureRandom;
        // One directory per session, so an ended session's writers never touch a later one's.
        const directory = path.join(
          sessionsRoot,
          `${claims.attachmentId}.${yield* random.uuidV4()}`,
        );
        const session = yield* makeSession(claims, scope, directory);
        yield* fileSystem.makeDirectory(attachmentsDirectory, { recursive: true });
        // The claim a direct upload holds: the file and its send copy, on top of the reserve.
        const reserved =
          claims.sizeBytes <= PROVIDER_SEND_TURN_MAX_FILE_BYTES ||
          (yield* reserveLargeUploadSpace(attachmentsDirectory, claims.sizeBytes));
        if (!reserved) return fail(507, "Not enough disk space for this file.");
        yield* Effect.acquireRelease(fileSystem.makeDirectory(directory, { recursive: true }), () =>
          removeQuietly(directory),
        );
        // Checked in the step that lists it: an abort meanwhile either finds it or stops it here.
        if (aborted.has(claims.attachmentId)) return wasAborted;
        sessions.set(claims.attachmentId, session);
        return session;
      }).pipe(Scope.provide(scope)),
    );
    if (Exit.isSuccess(opened) && !("ok" in opened.value)) return opened.value;
    yield* Scope.close(scope, Exit.void);
    return Exit.isSuccess(opened) ? opened.value : yield* Effect.failCause(opened.cause);
  });

  /** Ends the session after its job, unless chunks are missing for the client to send. */
  const settleJob = Effect.fnUntraced(function* <E>(
    session: UploadSession,
    sha256: string,
    exit: Exit.Exit<ChunkedUploadResult, E>,
  ) {
    const nowMs = yield* Clock.currentTimeMillis;
    session.job = null;
    session.lastActivityMs = nowMs;
    if (Exit.isFailure(exit)) {
      yield* Effect.logError("Failed to assemble a chunked upload.", {
        attachmentId: session.claims.attachmentId,
        cause: exit.cause,
      });
    }
    const result = Exit.isSuccess(exit) ? exit.value : fail(500, "Failed to assemble upload.");
    if (result.ok) {
      completed.set(session.claims.attachmentId, {
        expiresAtMs: nowMs + COMPLETED_MEMORY_MS,
        sha256,
      });
    }
    if (!result.ok && result.missingChunks && session.directory !== null) return result;
    yield* closeSession(session);
    return result;
  });

  /**
   * Runs the session's job as a fiber of its scope, apart from the request that asked, so a
   * dropped connection cannot strand it and ending the session stops it. Call holding its lock,
   * or before the session is listed.
   */
  const startJob = <E, R>(
    session: UploadSession,
    sha256: string,
    work: Effect.Effect<ChunkedUploadResult, E, R>,
  ) =>
    Effect.exit(work).pipe(
      Effect.flatMap((exit) =>
        session.lock.withPermits(1)(Effect.uninterruptible(settleJob(session, sha256, exit))),
      ),
      Effect.forkIn(session.scope),
      Effect.map((fiber) => {
        const job: SessionJob = { sha256, fiber };
        session.job = job;
        return job;
      }),
    );

  /**
   * The whole file's SHA-256 once every chunk is present. Each chunk is removed once read, and
   * nothing is published while anything is left in the session's directory, so the upload stays
   * within the session's claim.
   */
  const assemble = Effect.fnUntraced(function* (
    claims: AttachmentUploadClaims,
    directory: string,
    sha256: string,
  ) {
    const indexes = chunkIndexes(claims);
    const missingChunks: Array<number> = [];
    for (const index of indexes) {
      const size = yield* fileSystem.stat(chunkPath(directory, index)).pipe(
        Effect.map((info) => Number(info.size)),
        Effect.orElseSucceed(() => -1),
      );
      if (size !== chunkLength(claims, index)) missingChunks.push(index);
    }
    if (missingChunks.length > 0) return missing(missingChunks);

    const hash = sha256Hex();
    let checksumMismatch = false;
    // The store's body type admits no typed failure, so a read error, a chunk that cannot be
    // removed or a wrong checksum ends the stream as a defect; the store publishes nothing and
    // removes its partial copy.
    const assembled = Stream.fromIterable(indexes).pipe(
      Stream.flatMap((index) =>
        fileSystem
          .stream(chunkPath(directory, index))
          .pipe(
            Stream.concat(Stream.fromEffectDrain(fileSystem.remove(chunkPath(directory, index)))),
          ),
      ),
      Stream.tap((bytes) => Effect.sync(() => hash.update(bytes))),
      Stream.concat(
        Stream.fromEffectDrain(
          Effect.gen(function* () {
            if (hash.digest("hex") !== sha256) {
              checksumMismatch = true;
              return yield* Effect.fail("checksum-mismatch" as const);
            }
            // Every chunk was read and removed, so anything left is outside what the claim covers.
            const left = yield* fileSystem
              .readDirectory(directory)
              .pipe(Effect.orElseSucceed(() => [directory]));
            if (left.length > 0) return yield* Effect.fail("files-left" as const);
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

  /**
   * With no session, a restart lost it or the file was stored and the response lost. A stored
   * file that matches is the answer; otherwise every chunk is missing while the token can start one.
   */
  const checkStored = Effect.fnUntraced(function* (claims: AttachmentUploadClaims, sha256: string) {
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
      return ok;
    }
    if (aborted.has(claims.attachmentId)) return wasAborted;
    if (claims.expiresAt <= (yield* Clock.currentTimeMillis)) return fail(404, "Upload expired.");
    return missing(chunkIndexes(claims));
  });

  /**
   * Lists a session whose only job checks a stored file. Call holding the attachment's lock,
   * uninterruptibly.
   */
  const openStoredCheck = Effect.fnUntraced(function* (
    claims: AttachmentUploadClaims,
    sha256: string,
  ) {
    const session = yield* makeSession(claims, yield* Scope.fork(uploadsScope), null);
    yield* startJob(session, sha256, checkStored(claims, sha256));
    sessions.set(claims.attachmentId, session);
    return session;
  });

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

  /** Streams a chunk to `partPath`, checking its length and its SHA-256. */
  const receiveChunkBytes = Effect.fnUntraced(function* (
    claims: AttachmentUploadClaims,
    chunk: ChunkInput,
    partPath: string,
  ) {
    const expectedBytes = chunkLength(claims, chunk.index);
    const hash = sha256Hex();
    let receivedBytes = 0;
    yield* Stream.run(
      chunk.body.pipe(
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
    if (hash.digest("hex") !== chunk.sha256) {
      return fail(422, "Chunk SHA-256 does not match its bytes.");
    }
    return ok;
  });

  /** Puts a received chunk in place, holding the session's lock; not ok leaves the partial copy. */
  const placeChunk = (session: UploadSession, directory: string, index: number, partPath: string) =>
    Effect.withFiber((self) =>
      session.closed
        ? Effect.succeed(fail(409, "Upload session ended."))
        : fileSystem.rename(partPath, chunkPath(directory, index)).pipe(
            Effect.andThen(Clock.currentTimeMillis),
            Effect.map((nowMs): ChunkedUploadResult => {
              if (session.writers.get(index)?.fiber === self) session.writers.delete(index);
              session.lastActivityMs = nowMs;
              return ok;
            }),
          ),
    );

  /** Gives up a writer's slot, holding the session's lock, and ends a session a cleanup failed. */
  const releaseSlot = (session: UploadSession, index: number, outcome: ChunkedUploadResult) =>
    Effect.withFiber((self) =>
      Effect.gen(function* () {
        if (session.writers.get(index)?.fiber === self) session.writers.delete(index);
        session.lastActivityMs = yield* Clock.currentTimeMillis;
        if (!session.cleanupFailed) return outcome;
        yield* closeSession(session);
        return fail(500, "Failed to store chunk.");
      }),
    );

  /**
   * Streams a chunk to a partial copy of its own and puts it in place. Until that copy is placed
   * or removed, the writer keeps its chunk's slot, so no other copy of the chunk and no assembly
   * start. A copy it cannot remove ends the session, since its disk use is no longer known.
   */
  const writeChunk = (
    session: UploadSession,
    directory: string,
    claims: AttachmentUploadClaims,
    chunk: ChunkInput,
  ) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const random = yield* SecureRandom.SecureRandom;
        const partPath = path.join(directory, `${chunk.index}.${yield* random.uuidV4()}.part`);
        const failed = (cause: Cause.Cause<unknown>) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.succeed(fail(409, "Upload session ended."))
            : Effect.logWarning("Failed to store an upload chunk.", {
                attachmentId: claims.attachmentId,
                index: chunk.index,
                cause,
              }).pipe(Effect.as(fail(500, "Failed to store chunk.")));
        // Removes the partial copy, then gives up the slot; a writer stopped meanwhile has none.
        const settle = Effect.fnUntraced(function* (outcome: ChunkedUploadResult) {
          const removed = yield* Effect.exit(fileSystem.remove(partPath, { force: true }));
          if (Exit.isFailure(removed)) {
            session.cleanupFailed = true;
            yield* Effect.logError("Failed to remove a partial upload chunk; ending its session.", {
              attachmentId: claims.attachmentId,
              index: chunk.index,
              cause: removed.cause,
            });
          }
          return yield* restore(
            session.lock.withPermits(1)(
              Effect.uninterruptible(releaseSlot(session, chunk.index, outcome)),
            ),
          );
        });
        // Waiting on the client or on the lock can be stopped; the cleanup always runs.
        const received = yield* Effect.exit(restore(receiveChunkBytes(claims, chunk, partPath)));
        if (Exit.isFailure(received)) return yield* settle(yield* failed(received.cause));
        if (!received.value.ok) return yield* settle(received.value);
        const placed = yield* Effect.exit(
          restore(
            session.lock.withPermits(1)(
              Effect.uninterruptible(placeChunk(session, directory, chunk.index, partPath)),
            ),
          ),
        );
        if (Exit.isFailure(placed)) return yield* settle(yield* failed(placed.cause));
        return placed.value.ok ? ok : yield* settle(placed.value);
      }),
    );

  /**
   * Makes a new writer the chunk's only one, holding the session's lock: a writer it replaces has
   * stopped and removed its partial copy before the new one starts. Call uninterruptibly.
   */
  const startWriter = Effect.fnUntraced(function* (
    claims: AttachmentUploadClaims,
    chunk: ChunkInput,
  ) {
    // A session that ends between finding it and taking its lock is looked up again.
    for (let attempt = 0; attempt < 2; attempt++) {
      const session = yield* withAttachmentLock(
        claims.attachmentId,
        Effect.suspend(() => {
          const existing = sessions.get(claims.attachmentId);
          return existing ? Effect.succeed(existing) : openUploadSession(claims);
        }),
      );
      if ("ok" in session) return session;
      const started = yield* session.lock.withPermits(1)(
        Effect.gen(function* () {
          if (session.closed) return null;
          const directory = session.directory;
          if (session.job || directory === null) return fail(409, "Upload is being assembled.");
          const previous = session.writers.get(chunk.index);
          if (previous) {
            previous.replacedWith = fail(503, "Chunk was sent again.");
            session.writers.delete(chunk.index);
            // Returns once its partial copy is gone.
            yield* Fiber.interrupt(previous.fiber);
            if (session.cleanupFailed) {
              yield* closeSession(session);
              return fail(500, "Failed to store chunk.");
            }
          }
          const writer: ChunkWriter = {
            fiber: yield* writeChunk(session, directory, claims, chunk).pipe(
              Effect.forkIn(session.scope),
            ),
            replacedWith: null,
          };
          session.writers.set(chunk.index, writer);
          session.lastActivityMs = yield* Clock.currentTimeMillis;
          return { session, writer };
        }),
      );
      if (started !== null) return started;
    }
    return fail(409, "Upload session ended.");
  });

  /** Stops the writer of a request that went away, unless a resend or its own end came first. */
  const stopWriter = (session: UploadSession, index: number, writer: ChunkWriter) =>
    session.lock.withPermits(1)(
      Effect.gen(function* () {
        if (session.writers.get(index) !== writer) return;
        session.writers.delete(index);
        yield* Fiber.interrupt(writer.fiber);
        if (session.cleanupFailed) yield* closeSession(session);
      }),
    );

  /** Stores one chunk once its bytes match its SHA-256; a resend replaces it. */
  const receiveChunk = Effect.fn("ChunkedAttachmentUploads.receiveChunk")(function* (
    input: ChunkInput & { readonly token: string },
  ) {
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
    // Uninterruptible until the request is tied to its writer, so a dropped request stops it.
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const started = yield* startWriter(claims, input).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Failed to open an upload session.", {
              attachmentId: claims.attachmentId,
              cause,
            }).pipe(Effect.as(fail(500, "Failed to store chunk."))),
          ),
        );
        if ("ok" in started) return started;
        const { session, writer } = started;
        const exit = yield* restore(Fiber.await(writer.fiber)).pipe(
          Effect.onInterrupt(() => stopWriter(session, input.index, writer)),
        );
        if (Exit.isSuccess(exit)) return exit.value;
        if (writer.replacedWith) return writer.replacedWith;
        if (Cause.hasInterruptsOnly(exit.cause)) return fail(409, "Upload session ended.");
        yield* Effect.logWarning("Failed to store an upload chunk.", {
          attachmentId: claims.attachmentId,
          index: input.index,
          cause: exit.cause,
        });
        return fail(500, "Failed to store chunk.");
      }),
    );
  });

  /**
   * The session's job for this SHA-256, started if need be: the assembly of its chunks, or with no
   * session, the check of a file a lost `complete` may have stored.
   */
  const startOrJoinJob = Effect.fnUntraced(function* (
    claims: AttachmentUploadClaims,
    sha256: string,
  ) {
    // A session that ends between finding it and taking its lock is looked up again.
    for (let attempt = 0; attempt < 2; attempt++) {
      const session = yield* withAttachmentLock(
        claims.attachmentId,
        Effect.uninterruptible(
          Effect.suspend(() => {
            const existing = sessions.get(claims.attachmentId);
            return existing ? Effect.succeed(existing) : openStoredCheck(claims, sha256);
          }),
        ),
      );
      const job = yield* session.lock.withPermits(1)(
        Effect.uninterruptible(
          Effect.suspend(() => {
            const directory = session.directory;
            if (session.job) {
              return Effect.succeed(
                session.job.sha256 === sha256
                  ? session.job
                  : fail(409, "Upload is being assembled."),
              );
            }
            if (session.closed || directory === null) return Effect.succeed(null);
            if (session.writers.size > 0) {
              return Effect.succeed(fail(503, "Upload is still receiving chunks."));
            }
            return startJob(session, sha256, assemble(session.claims, directory, sha256));
          }),
        ),
      );
      if (job !== null) return job;
    }
    return fail(503, "Upload assembly was interrupted.");
  });

  const completeNow = Effect.fnUntraced(function* (input: {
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
    const job = yield* startOrJoinJob(claims, input.sha256);
    if ("ok" in job) return job;
    const exit = yield* Fiber.await(job.fiber);
    // Stopped by an abort or a shutdown; asking again finds out which.
    return Exit.isSuccess(exit) ? exit.value : fail(503, "Upload assembly was interrupted.");
  });

  /**
   * Assembles the chunks into the attachment store once every one is present and the whole file
   * matches its SHA-256. Missing chunks are named, so the client sends them and completes again.
   * A long assembly or check answers 202 and keeps going; the client asks again.
   */
  const complete = Effect.fn("ChunkedAttachmentUploads.complete")(function* (input: {
    readonly token: string;
    readonly sha256: string;
  }) {
    // Started before anything else, so waits for locks count against it too.
    const deadline = yield* Effect.sleep(COMPLETE_WAIT_MS).pipe(
      Effect.forkChild({ startImmediately: true }),
    );
    return yield* Effect.raceFirst(
      completeNow(input),
      Fiber.join(deadline).pipe(Effect.as(fail(202, "Upload is being assembled."))),
    ).pipe(Effect.ensuring(Fiber.interrupt(deadline)));
  });

  /** Ends a session the client gave up on, with its writers and its job. */
  const abort = Effect.fn("ChunkedAttachmentUploads.abort")(function* (token: string) {
    const claims = yield* claimsFor(token);
    if (!claims || completed.has(claims.attachmentId)) return;
    // Marked in the same step as the lookup: a session still opening sees the mark and ends itself.
    aborted.set(claims.attachmentId, claims.expiresAt);
    const session = sessions.get(claims.attachmentId);
    if (session) yield* session.lock.withPermits(1)(closeSession(session));
  });

  /** Ends sessions idle past their limit, so abandoned chunks and disk claims do not stay. */
  const sweep = Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    for (const session of Array.from(sessions.values())) {
      yield* session.lock.withPermits(1)(
        Effect.suspend(() =>
          !session.closed &&
          session.job === null &&
          session.writers.size === 0 &&
          nowMs - session.lastActivityMs >= SCIENT_CHUNKED_UPLOAD_SESSION_IDLE_MS
            ? closeSession(session)
            : Effect.void,
        ),
      );
    }
    for (const [attachmentId, { expiresAtMs }] of Array.from(completed)) {
      if (expiresAtMs <= nowMs) completed.delete(attachmentId);
    }
    // Past its token's start window, an aborted upload cannot open a session anyway.
    for (const [attachmentId, expiresAt] of Array.from(aborted)) {
      if (expiresAt <= nowMs) aborted.delete(attachmentId);
    }
  });

  yield* sweep.pipe(
    Effect.repeat(Schedule.spaced(SWEEP_INTERVAL_MS)),
    Effect.ignore,
    Effect.forkScoped,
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
