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
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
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
import * as ServerConfig from "../../config.ts";
import { allowLongUpload } from "../../httpResponseErrorGuard.ts";
import { requestUrl } from "../../requestUrl.ts";

/** Where chunks wait for assembly, beside the attachments on the same disk. */
const SESSIONS_DIRECTORY = "attachment-upload-sessions";
const SWEEP_INTERVAL_MS = 60_000;
/** A `complete` whose response was lost is answered again for this long. */
const COMPLETED_MEMORY_MS = SCIENT_CHUNKED_UPLOAD_SESSION_IDLE_MS;
const ATTACHMENT_ID_PATTERN = /^[a-z0-9-]+$/;

interface UploadSession {
  readonly claims: AttachmentUploadClaims;
  readonly directory: string;
  readonly chunkCount: number;
  /** Holds the disk room until the session ends. */
  readonly scope: Scope.Closeable;
  lastActivityMs: number;
  activeChunks: number;
  assembling: boolean;
}

type ChunkedUploadResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly status: number;
      readonly detail: string;
      readonly missingChunks?: ReadonlyArray<number>;
    };

const fail = (status: number, detail: string): ChunkedUploadResult => ({
  ok: false,
  status,
  detail,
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
  const sessionsRoot = path.join(config.stateDir, SESSIONS_DIRECTORY);
  // The directory `storeAttachmentUpload` keys its disk claims by, so both see each other's.
  const attachmentsDirectory = path.resolve(config.attachmentsDir);
  const sessions = new Map<string, UploadSession>();
  const completed = new Map<string, number>();
  const transitions = yield* Semaphore.make(1);

  // Sessions live in memory, so chunks left from an earlier run belong to none.
  yield* fileSystem
    .remove(sessionsRoot, { recursive: true, force: true })
    .pipe(Effect.orElseSucceed(() => undefined));

  const chunkPath = (session: UploadSession, index: number) =>
    path.join(session.directory, String(index));

  /** Call while holding `transitions`. */
  const endSessionLocked = Effect.fn("ChunkedAttachmentUploads.endSession")(function* (
    attachmentId: string,
    session: UploadSession,
  ) {
    if (sessions.get(attachmentId) === session) sessions.delete(attachmentId);
    yield* Scope.close(session.scope, Exit.void);
    yield* fileSystem
      .remove(session.directory, { recursive: true, force: true })
      .pipe(Effect.orElseSucceed(() => undefined));
  });
  const endSession = (attachmentId: string, session: UploadSession) =>
    transitions.withPermits(1)(endSessionLocked(attachmentId, session));

  /**
   * Finds or opens the session and counts one more chunk in flight, under the lock the sweep and
   * `complete` take, so neither ends or assembles a session while a chunk is arriving.
   */
  const enterSession = (claims: AttachmentUploadClaims) =>
    transitions.withPermits(1)(
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        const existing = sessions.get(claims.attachmentId);
        if (existing) {
          if (existing.assembling) return fail(409, "Upload is being assembled.");
          existing.activeChunks += 1;
          existing.lastActivityMs = nowMs;
          return existing;
        }
        // The token only starts a session; an active session outlives it.
        if (claims.expiresAt <= nowMs) return fail(404, "Upload expired.");
        const directory = path.join(sessionsRoot, claims.attachmentId);
        yield* fileSystem.makeDirectory(directory, { recursive: true });
        yield* fileSystem.makeDirectory(attachmentsDirectory, { recursive: true });
        const scope = yield* Scope.make();
        // The same claim a direct upload holds: the file, its send copy, and the reserve.
        // Chunks and the assembled copy never exceed the file twice over.
        const reserved =
          claims.sizeBytes <= PROVIDER_SEND_TURN_MAX_FILE_BYTES ||
          (yield* reserveLargeUploadSpace(attachmentsDirectory, claims.sizeBytes).pipe(
            Scope.provide(scope),
          ));
        if (!reserved) {
          yield* Scope.close(scope, Exit.void);
          yield* fileSystem
            .remove(directory, { recursive: true, force: true })
            .pipe(Effect.orElseSucceed(() => undefined));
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
          activeChunks: 1,
          assembling: false,
        };
        sessions.set(claims.attachmentId, session);
        return session;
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
    const entered = yield* enterSession(claims);
    if ("ok" in entered) return entered;
    const session = entered;

    const expectedBytes = scientChunkedUploadChunkLength(
      claims.sizeBytes,
      SCIENT_CHUNKED_UPLOAD_CHUNK_BYTES,
      input.index,
    );
    let partPath: string | undefined;
    return yield* Effect.gen(function* () {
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
      if (sessions.get(claims.attachmentId) !== session || session.assembling) {
        return fail(409, "Upload session ended.");
      }
      yield* fileSystem.rename(partPath, chunkPath(session, input.index));
      return { ok: true } satisfies ChunkedUploadResult;
    }).pipe(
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
          Effect.suspend(() =>
            partPath === undefined
              ? Effect.void
              : fileSystem
                  .remove(partPath, { force: true })
                  .pipe(Effect.orElseSucceed(() => undefined)),
          ),
          touch(session),
          Effect.sync(() => {
            session.activeChunks -= 1;
          }),
        ]),
      ),
    );
  });

  /**
   * Assembles the chunks into the attachment store once every one is present and the whole file
   * matches its SHA-256. Missing chunks are named, so the client sends them and completes again.
   */
  const complete = Effect.fn("ChunkedAttachmentUploads.complete")(function* (input: {
    readonly token: string;
    readonly sha256: string;
  }) {
    const claims = yield* claimsFor(input.token);
    if (!claims) return fail(404, "Not Found");
    if (completed.has(claims.attachmentId)) return { ok: true } satisfies ChunkedUploadResult;
    if (!SCIENT_CHUNKED_UPLOAD_SHA256_PATTERN.test(input.sha256)) {
      return fail(400, "File SHA-256 is missing or malformed.");
    }
    const session = yield* transitions.withPermits(1)(
      Effect.sync(() => {
        const found = sessions.get(claims.attachmentId);
        if (!found) return fail(404, "Upload session not found.");
        if (found.assembling || found.activeChunks > 0) {
          return fail(409, "Upload is still receiving chunks.");
        }
        found.assembling = true;
        return found;
      }),
    );
    if ("ok" in session) return session;
    yield* touch(session);

    const missingChunks: Array<number> = [];
    for (let index = 0; index < session.chunkCount; index++) {
      const size = yield* fileSystem.stat(chunkPath(session, index)).pipe(
        Effect.map((info) => Number(info.size)),
        Effect.orElseSucceed(() => -1),
      );
      if (
        size !==
        scientChunkedUploadChunkLength(claims.sizeBytes, SCIENT_CHUNKED_UPLOAD_CHUNK_BYTES, index)
      ) {
        missingChunks.push(index);
      }
    }
    if (missingChunks.length > 0) {
      session.assembling = false;
      yield* touch(session);
      return { ...fail(409, "Some chunks are missing."), missingChunks };
    }

    const hash = sha256Hex();
    let checksumMismatch = false;
    // The store's body type admits no typed failure, so a read error or a wrong checksum ends
    // the stream as a defect; the store publishes nothing and removes its partial copy.
    const indexes = Array.from({ length: session.chunkCount }, (_, index) => index);
    const assembled = Stream.fromIterable(indexes).pipe(
      Stream.flatMap((index) => fileSystem.stream(chunkPath(session, index))),
      Stream.tap((bytes) => Effect.sync(() => hash.update(bytes))),
      Stream.concat(
        Stream.fromEffectDrain(
          Effect.suspend(() => {
            if (hash.digest("hex") === input.sha256) return Effect.void;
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
    yield* endSession(claims.attachmentId, session);
    if (checksumMismatch) return fail(422, "File SHA-256 does not match its chunks.");
    if (Exit.isFailure(stored)) {
      yield* Effect.logError("Failed to assemble a chunked upload.", {
        attachmentId: claims.attachmentId,
        cause: stored.cause,
      });
      return fail(500, "Failed to assemble upload.");
    }
    if (stored.value.ok) {
      completed.set(claims.attachmentId, (yield* Clock.currentTimeMillis) + COMPLETED_MEMORY_MS);
    }
    return stored.value;
  });

  /** Drops a session the client gave up on; an assembly in progress finishes on its own. */
  const abort = Effect.fn("ChunkedAttachmentUploads.abort")(function* (token: string) {
    const claims = yield* claimsFor(token);
    if (!claims) return;
    const session = sessions.get(claims.attachmentId);
    if (session && !session.assembling) yield* endSession(claims.attachmentId, session);
  });

  /** Ends sessions idle past their limit, so abandoned chunks and disk claims do not stay. */
  const sweep = transitions.withPermits(1)(
    Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      for (const [attachmentId, session] of Array.from(sessions)) {
        if (
          !session.assembling &&
          session.activeChunks === 0 &&
          nowMs - session.lastActivityMs >= SCIENT_CHUNKED_UPLOAD_SESSION_IDLE_MS
        ) {
          yield* endSessionLocked(attachmentId, session);
        }
      }
      for (const [attachmentId, expiresAt] of Array.from(completed)) {
        if (expiresAt <= nowMs) completed.delete(attachmentId);
      }
    }),
  );

  yield* sweep.pipe(
    Effect.repeat(Schedule.spaced(SWEEP_INTERVAL_MS)),
    Effect.ignore,
    Effect.forkScoped,
  );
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
