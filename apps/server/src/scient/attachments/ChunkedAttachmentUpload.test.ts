// @effect-diagnostics nodeBuiltinImport:off -- the tests hash and generate bytes with node:crypto.
import * as NodeCrypto from "node:crypto";
import * as PlatformNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  SCIENT_CHUNKED_UPLOAD_CHUNK_BYTES,
  SCIENT_CHUNKED_UPLOAD_ROUTE_PREFIX,
  SCIENT_CHUNKED_UPLOAD_SESSION_IDLE_MS,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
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
      const sessionDirectory = `${uploads.sessionsRoot}/${attachmentId}`;
      expect((yield* fileSystem.readDirectory(sessionDirectory)).toSorted()).toEqual(["0", "2"]);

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
