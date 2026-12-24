// oxlint-disable effecttsgo/node-builtin-import -- streaming SHA-256 is a crypto boundary missing from Effect's API.
import * as NodeCrypto from "node:crypto";
import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts/chatAttachment";
import {
  SCIENT_CHUNKED_UPLOAD_CHUNK_BYTES,
  SCIENT_CHUNKED_UPLOAD_MAX_FILE_BYTES,
  SCIENT_CHUNKED_UPLOAD_ROUTE_PREFIX,
  SCIENT_CHUNKED_UPLOAD_SESSION_IDLE_MS,
  SCIENT_CHUNKED_UPLOAD_SHA256_PATTERN,
  scientChunkedUploadChunkCount,
  scientChunkedUploadChunkLength,
} from "@t3tools/contracts/scient/chunkedAttachmentUpload";
import * as Cause from "effect/Cause";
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
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import {
  type AttachmentUploadClaims,
  reserveLargeUploadSpace,
  storeAttachmentUpload,
  takeDiskRoom,
  validateAttachmentUploadToken,
} from "../../assets/AttachmentUpload.ts";
import { resolveAttachmentRelativePath } from "../../attachmentPaths.ts";
import { attachmentFileExtension } from "../../attachmentStore.ts";
import * as ServerConfig from "../../config.ts";
import { allowLongUpload } from "../../httpResponseErrorGuard.ts";
import * as DocumentText from "../../provider/DocumentText.ts";
import { requestUrl } from "../../requestUrl.ts";
import { makeKeyedLock } from "./keyedLock.ts";

/** Where chunks wait for assembly, beside the attachments on the same disk. */
const SESSIONS_DIRECTORY = "attachment-upload-sessions";
const SWEEP_INTERVAL_MS = 60_000;
/** A `complete` whose response was lost is answered again for this long. */
const COMPLETED_MEMORY_MS = SCIENT_CHUNKED_UPLOAD_SESSION_IDLE_MS;
/** A `complete` answers 202 past this, well inside a proxy's response timeout, and is asked again. */
const COMPLETE_WAIT_MS = 20_000;
/**
 * A shutdown waits this long for requests to answer and sessions to end; what a hung file system
 * keeps is swept at the next start.
 */
const SHUTDOWN_WAIT_MS = 5_000;
/** Lookups, waits and takeovers a chunk request goes through before it asks the client to retry. */
const CHUNK_SLOT_ATTEMPTS = 16;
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
  /** The answer for its request once a later request for the chunk stopped it. */
  replacedWith: ChunkedUploadResult | null;
}

/** The assembly of a session's chunks, or after a restart the check of a file already stored. */
interface SessionJob {
  readonly sha256: string;
  readonly fiber: Fiber.Fiber<ChunkedUploadResult>;
}

/**
 * Each change to a session is a synchronous step, so no request waits on another's file system
 * work: a request waits only for the fiber doing it, holding nothing.
 */
interface UploadSession {
  readonly claims: AttachmentUploadClaims;
  /** Where its chunks wait; null for a session that only checks a stored file. */
  readonly directory: string | null;
  /** Holds the disk claim, the directory and every fiber of the session; closing it ends them. */
  readonly scope: Scope.Closeable;
  /**
   * Taken by the steps that start a writer or a job, which fork as they decide; never held across
   * file system work. The sweep skips a session in such a step.
   */
  readonly lock: Semaphore.Semaphore;
  /** Done once the scope has closed: the session's fibers, files and disk claim are gone. */
  readonly ended: Deferred.Deferred<void>;
  /** Set as the session ends, in the step that unlists it. */
  ending: boolean;
  /** A partial chunk could not be removed, so the session's disk use is unknown and it ends. */
  cleanupFailed: boolean;
  lastActivityMs: number;
  /** The one writer of each chunk; it keeps the slot until its partial copy is gone. */
  readonly writers: Map<number, ChunkWriter>;
  /** The latest request for each chunk: an earlier one still waiting for the slot gives up. */
  readonly latestRequests: Map<number, number>;
  requestCount: number;
  job: SessionJob | null;
}

/** What a chunk request's step decided. */
type SlotStep =
  | { readonly _tag: "ended" }
  | { readonly _tag: "answered"; readonly result: ChunkedUploadResult }
  | { readonly _tag: "wait"; readonly fiber: Fiber.Fiber<ChunkedUploadResult> }
  | { readonly _tag: "started"; readonly writer: ChunkWriter };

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

const shuttingDown = fail(503, "The server is shutting down.");

const sha256Hex = () => NodeCrypto.createHash("sha256");

/** Runs `step` with the current time as one synchronous step: no other request runs during it. */
const atomically = <A>(step: (nowMs: number) => A) =>
  Clock.clockWith((clock) => Effect.sync(() => step(clock.currentTimeMillisUnsafe())));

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
  /** Sessions whose scopes are still closing. */
  const ending = new Set<UploadSession>();
  const completed = new Map<string, { readonly expiresAtMs: number; readonly sha256: string }>();
  /** Uploads the client aborted, kept until their tokens can no longer start a session. */
  const aborted = new Map<string, number>();
  /** Taken to find or open an attachment's session, so it never has two. */
  const withAttachmentLock = makeKeyedLock();
  /** Session directories a session still removes itself; a sweep leaves them alone. */
  const ownedDirectories = new Set<string>();
  /**
   * Directories that could not be removed, each with the bytes it counts against the disk room
   * until a sweep removes it. Given back when the service closes: a later one counts what it finds.
   */
  const orphans = new Map<string, { readonly bytes: number; readonly release: () => void }>();
  let directorySweep: Fiber.Fiber<void> | null = null;
  /** Set as a shutdown starts, in the step that takes the sessions it ends. */
  let closing = false;
  /** Set once the shutdown gave back the room orphans held; none is held after. */
  let closed = false;
  /** Done as a shutdown starts: requests still waiting answer at once. */
  const shutdown = yield* Deferred.make<void>();
  /** The requests in progress, each done once it has answered. */
  const inFlight = new Set<Deferred.Deferred<void>>();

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

  /** Why the token can no longer start a session, if it cannot. */
  const refusal = (claims: AttachmentUploadClaims, nowMs: number) =>
    aborted.has(claims.attachmentId)
      ? wasAborted
      : claims.expiresAt <= nowMs
        ? fail(404, "Upload expired.")
        : closing
          ? shuttingDown
          : null;

  /**
   * Runs a request's work, unless a shutdown has started: then, or once one starts, it answers
   * `closed` at once, and the work stops where it can.
   */
  const whileOpen = <A, E, R>(work: Effect.Effect<A, E, R>, closed: A) =>
    Effect.suspend(() => {
      if (closing) return Effect.succeed(closed);
      const answered = Deferred.makeUnsafe<void>();
      inFlight.add(answered);
      return Effect.raceFirst(work, Deferred.await(shutdown).pipe(Effect.as(closed))).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            inFlight.delete(answered);
            Deferred.doneUnsafe(answered, Exit.void);
          }),
        ),
      );
    });

  /**
   * Counts a directory's bytes against the disk room until a sweep removes it, in place of what it
   * counted before. Call in a step.
   */
  const holdOrphan = (directory: string, bytes: number) => {
    const held = orphans.get(directory);
    if (closed || held?.bytes === bytes) return;
    orphans.set(directory, { bytes, release: takeDiskRoom(attachmentsDirectory, bytes) });
    held?.release();
  };

  /** Gives back the room of a directory a sweep removed. Call in a step. */
  const releaseOrphan = (directory: string) => {
    orphans.get(directory)?.release();
    orphans.delete(directory);
  };

  /** What a directory or file holds, or `fallbackBytes` when that cannot be read. */
  const measure = (target: string, fallbackBytes: number) =>
    fileSystem.stat(target).pipe(
      Effect.flatMap((info) =>
        info.type !== "Directory"
          ? Effect.succeed(Number(info.size))
          : fileSystem.readDirectory(target).pipe(
              Effect.flatMap((entries) =>
                Effect.forEach(entries, (entry) => fileSystem.stat(path.join(target, entry))),
              ),
              Effect.map((infos) => infos.reduce((sum, entry) => sum + Number(entry.size), 0)),
            ),
      ),
      Effect.orElseSucceed(() => fallbackBytes),
    );

  /**
   * Removes a session's directory, or keeps counting what is left in it until a sweep can remove
   * it: `claimedBytes`, the session's claim, if that cannot be measured.
   */
  const releaseDirectory = (directory: string, claimedBytes: number) =>
    fileSystem.remove(directory, { recursive: true, force: true }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Failed to remove an upload session's directory; a sweep retries.", {
          directory,
          cause,
        }).pipe(
          Effect.andThen(measure(directory, claimedBytes)),
          Effect.flatMap((bytes) => Effect.sync(() => holdOrphan(directory, bytes))),
        ),
      ),
    );

  /**
   * Removes session directories no session owns: left by an earlier run, or by a removal that
   * failed. One that stays keeps its room counted; its room is free only once this removes it.
   */
  const sweepDirectories = Effect.gen(function* () {
    const entries = yield* fileSystem.readDirectory(sessionsRoot).pipe(
      Effect.map((names) => names.map((name) => path.join(sessionsRoot, name))),
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed([]),
      ),
      Effect.option,
    );
    // A root that cannot be read says nothing about what is left in it.
    if (Option.isNone(entries)) return;
    // Held ones too, in case they were removed by other means or since the listing.
    for (const directory of new Set([...entries.value, ...orphans.keys()])) {
      if (ownedDirectories.has(directory)) continue;
      const removed = yield* Effect.exit(
        fileSystem.remove(directory, { recursive: true, force: true }),
      );
      if (Exit.isSuccess(removed)) {
        releaseOrphan(directory);
      } else {
        // Measured again, since a removal that failed part way freed what it did remove.
        const counted = orphans.get(directory)?.bytes ?? 2 * SCIENT_CHUNKED_UPLOAD_MAX_FILE_BYTES;
        holdOrphan(directory, yield* measure(directory, counted));
      }
    }
  });

  /** Starts a directory sweep in the background, unless one is still running. */
  const startDirectorySweep = Effect.suspend(() =>
    directorySweep !== null && directorySweep.pollUnsafe() === undefined
      ? Effect.void
      : sweepDirectories.pipe(
          Effect.forkIn(uploadsScope),
          Effect.map((fiber) => {
            directorySweep = fiber;
          }),
        ),
  );

  /** Whether a writer is still at work; one that died without giving up its slot is not. */
  const writing = (session: UploadSession) =>
    Array.from(session.writers.values()).some((writer) => writer.fiber.pollUnsafe() === undefined);

  /** Marks a session ended and unlists it, saying whether this call ended it. Call in a step. */
  const markEnded = (session: UploadSession) => {
    if (session.ending) return false;
    session.ending = true;
    if (sessions.get(session.claims.attachmentId) === session) {
      sessions.delete(session.claims.attachmentId);
    }
    ending.add(session);
    return true;
  };

  /**
   * Closes an ended session's scope in a fiber of its own: its fibers stop, then its directory and
   * its disk claim go. Only those who choose to wait for `ended` wait on it.
   */
  const closeScope = (session: UploadSession) =>
    Scope.close(session.scope, Exit.void).pipe(
      Effect.andThen(Effect.sync(() => ending.delete(session))),
      Effect.andThen(Deferred.succeed(session.ended, undefined)),
      Effect.forkDetach,
      Effect.asVoid,
    );

  const endSession = (session: UploadSession) =>
    Effect.uninterruptible(
      atomically(() => markEnded(session)).pipe(
        Effect.flatMap((started) => (started ? closeScope(session) : Effect.void)),
      ),
    );

  const makeSession = Effect.fnUntraced(function* (
    claims: AttachmentUploadClaims,
    directory: string | null,
  ) {
    const scope = yield* Scope.make();
    const session: UploadSession = {
      claims,
      directory,
      scope,
      lock: Semaphore.makeUnsafe(1),
      ended: yield* Deferred.make<void>(),
      ending: false,
      cleanupFailed: false,
      lastActivityMs: yield* Clock.currentTimeMillis,
      writers: new Map(),
      latestRequests: new Map(),
      requestCount: 0,
      job: null,
    };
    if (directory !== null) {
      // Owned from before it exists, so a sweep never takes it from its session; given up last.
      ownedDirectories.add(directory);
      yield* Scope.addFinalizer(
        scope,
        Effect.sync(() => ownedDirectories.delete(directory)),
      );
    }
    return session;
  });

  /**
   * Opens a session with its disk claim and directory and lists it, unless the upload was aborted
   * or its token can no longer start one at the moment it would be listed. Call holding the
   * attachment's lock. A request that goes away meanwhile leaves nothing behind.
   */
  const openUploadSession = Effect.fnUntraced(function* (claims: AttachmentUploadClaims) {
    const refused = refusal(claims, yield* Clock.currentTimeMillis);
    if (refused) return refused;
    const random = yield* SecureRandom.SecureRandom;
    // One directory per session, so an ended session's writers never touch a later one's.
    const directory = path.join(sessionsRoot, `${claims.attachmentId}.${yield* random.uuidV4()}`);
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const session = yield* makeSession(claims, directory);
        const opened = yield* Effect.exit(
          restore(
            Effect.gen(function* () {
              yield* fileSystem.makeDirectory(attachmentsDirectory, { recursive: true });
              // The claim a direct upload holds: the file and its send copy, plus the reserve.
              if (claims.sizeBytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES) {
                const room = yield* reserveLargeUploadSpace(attachmentsDirectory, claims.sizeBytes);
                if (!room.ok) return fail(room.status, room.detail);
              }
              // Removed however far its creation got, which a shutdown can stop.
              yield* Effect.addFinalizer(() => releaseDirectory(directory, claims.sizeBytes * 2));
              yield* fileSystem.makeDirectory(directory, { recursive: true });
              return null;
            }).pipe(Scope.provide(session.scope)),
          ),
        );
        const listed = yield* atomically((nowMs) => {
          if (!Exit.isSuccess(opened) || opened.value !== null) return null;
          const refusedNow = refusal(claims, nowMs);
          if (refusedNow === null) sessions.set(claims.attachmentId, session);
          return refusedNow ?? session;
        });
        if (listed !== null && !("ok" in listed)) return listed;
        yield* endSession(session);
        // Its room is back before the request answers or the attachment opens another.
        yield* restore(Deferred.await(session.ended));
        if (Exit.isFailure(opened)) return yield* Effect.failCause(opened.cause);
        return opened.value ?? listed ?? fail(500, "Failed to open upload.");
      }),
    );
  });

  /** Ends the session after its job, unless chunks are missing for the client to send. */
  const settleJob = Effect.fnUntraced(function* <E>(
    session: UploadSession,
    sha256: string,
    exit: Exit.Exit<ChunkedUploadResult, E>,
  ) {
    if (Exit.isFailure(exit)) {
      yield* Effect.logError("Failed to assemble a chunked upload.", {
        attachmentId: session.claims.attachmentId,
        cause: exit.cause,
      });
    }
    const result = Exit.isSuccess(exit) ? exit.value : fail(500, "Failed to assemble upload.");
    const ended = yield* atomically((nowMs) => {
      session.job = null;
      session.lastActivityMs = nowMs;
      if (result.ok) {
        completed.set(session.claims.attachmentId, {
          expiresAtMs: nowMs + COMPLETED_MEMORY_MS,
          sha256,
        });
      }
      if (!result.ok && result.missingChunks && session.directory !== null) return false;
      return markEnded(session);
    });
    if (ended) yield* closeScope(session);
    return result;
  });

  /**
   * Runs the session's job as a fiber of its scope, apart from the request that asked, so a
   * dropped connection cannot strand it and ending the session stops it. Call holding its lock,
   * or before it is listed.
   */
  const startJob = <E, R>(
    session: UploadSession,
    sha256: string,
    work: Effect.Effect<ChunkedUploadResult, E, R>,
  ) =>
    Effect.exit(work).pipe(
      Effect.flatMap((exit) => Effect.uninterruptible(settleJob(session, sha256, exit))),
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
    return refusal(claims, yield* Clock.currentTimeMillis) ?? missing(chunkIndexes(claims));
  });

  /**
   * Lists a session whose only job checks a stored file, unless a shutdown started meanwhile: then
   * the session ends. Call holding the attachment's lock.
   */
  const openStoredCheck = (claims: AttachmentUploadClaims, sha256: string) =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        const session = yield* makeSession(claims, null);
        yield* startJob(session, sha256, checkStored(claims, sha256));
        const listed = yield* atomically(() => {
          if (!closing) sessions.set(claims.attachmentId, session);
          return !closing;
        });
        if (listed) return session;
        yield* endSession(session);
        return shuttingDown;
      }),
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

  /** Gives up a writer's slot in a step, ending a session whose disk use is no longer known. */
  const releaseSlot = (session: UploadSession, index: number, outcome: ChunkedUploadResult) =>
    Effect.withFiber((self) =>
      atomically((nowMs) => {
        if (session.writers.get(index)?.fiber === self) session.writers.delete(index);
        session.lastActivityMs = nowMs;
        if (!session.cleanupFailed) return { result: outcome, ended: false };
        return { result: fail(500, "Failed to store chunk."), ended: markEnded(session) };
      }).pipe(
        Effect.tap(({ ended }) => (ended ? closeScope(session) : Effect.void)),
        Effect.map(({ result }) => result),
      ),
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
        // Removes the partial copy, then gives up the slot.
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
          return yield* releaseSlot(session, chunk.index, outcome);
        });
        // Only waiting on the client can be stopped; putting the chunk in place or removing it
        // always runs to its end.
        const received = yield* Effect.exit(restore(receiveChunkBytes(claims, chunk, partPath)));
        if (Exit.isFailure(received)) return yield* settle(yield* failed(received.cause));
        if (!received.value.ok) return yield* settle(received.value);
        if (session.ending) return yield* settle(fail(409, "Upload session ended."));
        const placed = yield* Effect.exit(
          fileSystem.rename(partPath, chunkPath(directory, chunk.index)),
        );
        if (Exit.isFailure(placed)) return yield* settle(yield* failed(placed.cause));
        return yield* releaseSlot(session, chunk.index, ok);
      }),
    );

  /**
   * One step of a chunk request: start its writer if the chunk's slot is free, or stop the writer
   * there and say which fiber to wait for. A request a later one for the chunk overtook gives up.
   */
  const takeSlot = (
    session: UploadSession,
    claims: AttachmentUploadClaims,
    chunk: ChunkInput,
    request: number,
  ) =>
    session.lock.withPermits(1)(
      Effect.uninterruptible(
        Clock.clockWith((clock) =>
          Effect.suspend((): Effect.Effect<SlotStep, never, SecureRandom.SecureRandom> => {
            if (session.ending) return Effect.succeed({ _tag: "ended" });
            if (session.job || session.directory === null) {
              return Effect.succeed({
                _tag: "answered",
                result: fail(409, "Upload is being assembled."),
              });
            }
            if (session.latestRequests.get(chunk.index) !== request) {
              return Effect.succeed({
                _tag: "answered",
                result: fail(503, "Chunk was sent again."),
              });
            }
            const previous = session.writers.get(chunk.index);
            if (previous !== undefined && previous.fiber.pollUnsafe() === undefined) {
              previous.replacedWith = fail(503, "Chunk was sent again.");
              // It stops at once unless it is placing or removing its copy.
              previous.fiber.interruptUnsafe();
              return Effect.succeed({ _tag: "wait", fiber: previous.fiber });
            }
            return writeChunk(session, session.directory, claims, chunk).pipe(
              Effect.forkIn(session.scope, { startImmediately: true }),
              Effect.map((fiber): SlotStep => {
                const writer: ChunkWriter = { fiber, replacedWith: null };
                session.writers.set(chunk.index, writer);
                session.latestRequests.delete(chunk.index);
                session.lastActivityMs = clock.currentTimeMillisUnsafe();
                return { _tag: "started", writer };
              }),
            );
          }),
        ),
      ),
    );

  /**
   * Makes this request's writer the chunk's only one. A writer already there is stopped and this
   * request waits, holding nothing, until its partial copy is gone. Call uninterruptibly: only
   * the waits are restored.
   */
  const startWriter = Effect.fnUntraced(function* (
    claims: AttachmentUploadClaims,
    chunk: ChunkInput,
    restore: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>,
  ) {
    let request = null as { readonly session: UploadSession; readonly id: number } | null;
    for (let attempt = 0; attempt < CHUNK_SLOT_ATTEMPTS; attempt++) {
      const session = yield* restore(
        withAttachmentLock(
          claims.attachmentId,
          Effect.suspend(() => {
            const existing = sessions.get(claims.attachmentId);
            return existing ? Effect.succeed(existing) : openUploadSession(claims);
          }),
        ),
      );
      if ("ok" in session) return session;
      if (request?.session !== session) {
        const id: number = (session.requestCount += 1);
        session.latestRequests.set(chunk.index, id);
        request = { session, id };
      }
      const step = yield* takeSlot(session, claims, chunk, request.id);
      switch (step._tag) {
        case "answered":
          return step.result;
        case "started":
          return { session, writer: step.writer };
        case "wait":
          yield* Effect.logDebug("Waiting for a chunk's earlier copy to be removed.", {
            attachmentId: claims.attachmentId,
            index: chunk.index,
          });
          yield* restore(Fiber.await(step.fiber));
          break;
        case "ended":
          break;
      }
    }
    return fail(503, "Chunk was sent again.");
  });

  /** Stops the writer of a request that went away; it removes its copy and frees its slot itself. */
  const stopWriter = (session: UploadSession, index: number, writer: ChunkWriter) =>
    Effect.sync(() => {
      if (session.writers.get(index) === writer) writer.fiber.interruptUnsafe();
    });

  const receiveChunkNow = Effect.fnUntraced(function* (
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
        const started = yield* startWriter(claims, input, restore).pipe(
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
        // A session that ended meanwhile answers once its room is back.
        if (session.ending) yield* restore(Deferred.await(session.ended));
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

  /** Stores one chunk once its bytes match its SHA-256; a resend replaces it. */
  const receiveChunk = Effect.fn("ChunkedAttachmentUploads.receiveChunk")(function* (
    input: ChunkInput & { readonly token: string },
  ) {
    return yield* whileOpen(receiveChunkNow(input), shuttingDown);
  });

  /**
   * The session's job for this SHA-256, started if need be: the assembly of its chunks, or with no
   * session, the check of a file a lost `complete` may have stored.
   */
  const startOrJoinJob = Effect.fnUntraced(function* (
    claims: AttachmentUploadClaims,
    sha256: string,
  ) {
    // A session that ends between finding it and its step is looked up again.
    for (let attempt = 0; attempt < 2; attempt++) {
      const session = yield* withAttachmentLock(
        claims.attachmentId,
        Effect.suspend(() => {
          const existing = sessions.get(claims.attachmentId);
          return existing ? Effect.succeed(existing) : openStoredCheck(claims, sha256);
        }),
      );
      if ("ok" in session) return session;
      const job = yield* session.lock.withPermits(1)(
        Effect.uninterruptible(
          Effect.suspend(() => {
            const directory = session.directory;
            if (session.job) {
              return Effect.succeed(
                session.job.sha256 === sha256
                  ? { session, job: session.job }
                  : fail(409, "Upload is being assembled."),
              );
            }
            if (session.ending || directory === null) return Effect.succeed(null);
            if (writing(session)) {
              return Effect.succeed(fail(503, "Upload is still receiving chunks."));
            }
            return startJob(session, sha256, assemble(session.claims, directory, sha256)).pipe(
              Effect.map((started) => ({ session, job: started })),
            );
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
    const started = yield* startOrJoinJob(claims, input.sha256);
    if ("ok" in started) return started;
    const exit = yield* Fiber.await(started.job.fiber);
    // A session its job ended answers once its room is back.
    if (started.session.ending) yield* Deferred.await(started.session.ended);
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
    // Started before anything else, so waits count against it too.
    const deadline = yield* Effect.sleep(COMPLETE_WAIT_MS).pipe(
      Effect.forkChild({ startImmediately: true }),
    );
    return yield* Effect.raceFirst(
      whileOpen(completeNow(input), shuttingDown),
      Fiber.join(deadline).pipe(Effect.as(fail(202, "Upload is being assembled."))),
    ).pipe(Effect.ensuring(Fiber.interrupt(deadline)));
  });

  const abortNow = Effect.fnUntraced(function* (token: string) {
    const claims = yield* claimsFor(token);
    if (!claims) return;
    // Marked in the step that finds the session: one still opening sees the mark as it lists.
    const session = yield* atomically(() => {
      if (completed.has(claims.attachmentId)) return undefined;
      aborted.set(claims.attachmentId, claims.expiresAt);
      return sessions.get(claims.attachmentId);
    });
    if (!session) return;
    yield* endSession(session);
    yield* Deferred.await(session.ended);
  });

  /**
   * Ends a session the client gave up on, with its writers and its job, and frees its room. During
   * a shutdown it returns at once, as the shutdown ends every session itself.
   */
  const abort = Effect.fn("ChunkedAttachmentUploads.abort")(function* (token: string) {
    return yield* whileOpen(abortNow(token), undefined);
  });

  /**
   * Ends sessions idle past their limit, so abandoned chunks and disk claims do not stay. Waits on
   * nothing: a session in a step is looked at by the next sweep, and an ended session's scope and
   * the directory sweep close apart.
   */
  const sweep = Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    for (const session of Array.from(sessions.values())) {
      yield* session.lock.withPermitsIfAvailable(1)(
        Effect.uninterruptible(
          Effect.suspend(() =>
            session.job === null &&
            !writing(session) &&
            nowMs - session.lastActivityMs >= SCIENT_CHUNKED_UPLOAD_SESSION_IDLE_MS &&
            markEnded(session)
              ? closeScope(session)
              : Effect.void,
          ),
        ),
      );
    }
    for (const [attachmentId, { expiresAtMs }] of Array.from(completed)) {
      if (expiresAtMs <= nowMs) completed.delete(attachmentId);
    }
    // Past its token's start window an aborted upload cannot list a session, as `refusal` checks.
    for (const [attachmentId, expiresAt] of Array.from(aborted)) {
      if (expiresAt <= nowMs) aborted.delete(attachmentId);
    }
    yield* startDirectorySweep;
  });

  /** Waits for the sessions ending now and the directory sweep running now. */
  const settled = Effect.suspend(() =>
    Effect.forEach(
      [
        ...Array.from(ending, (session) => Deferred.await(session.ended)),
        ...(directorySweep === null ? [] : [Fiber.await(directorySweep).pipe(Effect.asVoid)]),
      ],
      (wait) => wait,
      { discard: true },
    ),
  );

  // Sessions live in memory, so chunks left from an earlier run belong to none.
  yield* sweepDirectories;
  yield* sweep.pipe(Effect.delay(SWEEP_INTERVAL_MS), Effect.forever, Effect.forkScoped);
  // A shutdown refuses new work, answers the requests still waiting and ends every session, but a
  // file system call that never returns must not hold it up: what is left is swept at the next
  // start, and the room orphans hold is given back, as a later service counts what it finds.
  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      const open = yield* atomically(() => {
        closing = true;
        return Array.from(sessions.values());
      });
      yield* Deferred.succeed(shutdown, undefined);
      for (const session of open) yield* endSession(session);
      yield* Effect.suspend(() =>
        Effect.forEach(Array.from(inFlight), Deferred.await, { discard: true }),
      ).pipe(Effect.andThen(settled), Effect.timeoutOption(SHUTDOWN_WAIT_MS));
      yield* atomically(() => {
        closed = true;
        for (const directory of Array.from(orphans.keys())) releaseOrphan(directory);
      });
    }),
  );

  return {
    receiveChunk,
    complete,
    abort,
    sweep,
    /** For tests and shutdown: waits for sessions ending and a directory sweep running now. */
    settled,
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
