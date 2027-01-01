import * as PlatformError from "effect/PlatformError";
// oxlint-disable effecttsgo/node-builtin-import -- exclusive copy and streaming hashes are filesystem boundaries missing from Effect's API.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import {
  ATTACHMENT_UPLOAD_URL_TTL_MS,
  AttachmentUploadSigningKeyError,
  type AttachmentCreateUploadUrlInput,
} from "@t3tools/contracts/assets";
import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts/chatAttachment";
import { isSvgAttachment } from "@t3tools/shared/image";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

import {
  attachmentFileExtension,
  createPendingAttachmentId,
  parseThreadSegmentFromAttachmentId,
  PENDING_ATTACHMENT_THREAD_SEGMENT,
  resolveAttachmentPathById,
  sweepStalePendingAttachments,
} from "../attachmentStore.ts";
import { attachmentStoragePaths, resolveAttachmentRelativePath } from "../attachmentPaths.ts";
import { base64UrlDecodeUtf8, base64UrlEncode } from "../auth/utils.ts";
import * as AssetSigner from "./AssetSigner.ts";
import * as ServerConfig from "../config.ts";
import { fileSystemBlockSize } from "../fileSystemBlockSize.ts";
import { inferImageExtension } from "../imageMime.ts";
import * as DocumentText from "../provider/DocumentText.ts";
// SCIENT-FORK: publishing without replacement, with or without hard links.
import { publishWithoutReplacing } from "../scient/attachments/publishWithoutReplacing.ts";

export const ATTACHMENT_UPLOAD_ROUTE_PREFIX = "/api/attachments/upload";

const PENDING_ATTACHMENT_SWEEP_INTERVAL_MS = 15 * 60_000;
const lastPendingSweepByDirectory = new Map<string, number>();

const AttachmentUploadClaims = Schema.Struct({
  version: Schema.Literal(1),
  kind: Schema.Literal("attachment-upload"),
  type: Schema.Literals(["image", "file"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("image" as const)),
  ),
  attachmentId: Schema.String,
  name: Schema.String,
  mimeType: Schema.String,
  sizeBytes: Schema.Number,
  expiresAt: Schema.Number,
});
export type AttachmentUploadClaims = typeof AttachmentUploadClaims.Type;

const attachmentUploadClaimsJson = Schema.fromJsonString(AttachmentUploadClaims);
const decodeAttachmentUploadClaims = Schema.decodeUnknownOption(attachmentUploadClaimsJson);
const encodeAttachmentUploadClaims = Schema.encodeSync(attachmentUploadClaimsJson);

function decodeClaims(encodedPayload: string): AttachmentUploadClaims | null {
  try {
    return Option.getOrNull(decodeAttachmentUploadClaims(base64UrlDecodeUtf8(encodedPayload)));
  } catch {
    return null;
  }
}

export const issueAttachmentUploadUrl = Effect.fn("AttachmentUpload.issueUrl")(function* (
  input: AttachmentCreateUploadUrlInput,
) {
  const config = yield* ServerConfig.ServerConfig;
  const nowMs = yield* Clock.currentTimeMillis;
  const previousSweep = lastPendingSweepByDirectory.get(config.attachmentsDir);
  if (
    previousSweep === undefined ||
    nowMs - previousSweep >= PENDING_ATTACHMENT_SWEEP_INTERVAL_MS
  ) {
    lastPendingSweepByDirectory.set(config.attachmentsDir, nowMs);
    const swept = sweepStalePendingAttachments({
      attachmentsDir: config.attachmentsDir,
      nowMs,
    });
    if (swept.deleted > 0) {
      yield* Effect.logInfo("Removed expired attachment uploads.", { deleted: swept.deleted });
    }
  }

  const attachmentType = input.type ?? "image";
  const name =
    attachmentType === "file" && isSvgAttachment(input) && !/\.svg$/i.test(input.name)
      ? `${input.name}.svg`
      : input.name;
  const attachmentId = createPendingAttachmentId(
    attachmentType === "file" ? attachmentFileExtension(name) : undefined,
  );
  const expiresAt = nowMs + ATTACHMENT_UPLOAD_URL_TTL_MS;
  const encodedPayload = base64UrlEncode(
    encodeAttachmentUploadClaims({
      version: 1,
      kind: "attachment-upload",
      type: attachmentType,
      attachmentId,
      name,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      expiresAt,
    }),
  );

  const signer = yield* AssetSigner.AssetSigner;
  const signature = yield* signer
    .sign(encodedPayload)
    .pipe(Effect.mapError((cause) => new AttachmentUploadSigningKeyError({ cause })));
  return {
    attachmentId,
    relativeUrl: `${ATTACHMENT_UPLOAD_ROUTE_PREFIX}/${encodedPayload}.${signature}`,
    expiresAt,
  };
});

export const validateAttachmentUploadToken = Effect.fn("AttachmentUpload.validateToken")(function* (
  token: string,
  // SCIENT-FORK: a chunked upload session outlives its token's start window.
  options?: { readonly acceptExpired?: boolean },
) {
  const [encodedPayload, signature, unexpectedSegment] = token.split(".");
  if (!encodedPayload || !signature || unexpectedSegment) {
    return null;
  }

  const signer = yield* AssetSigner.AssetSigner;
  const verified = yield* signer.verify(encodedPayload, signature).pipe(
    Effect.tapError((cause) =>
      Effect.logError("Failed to load the attachment upload signing key.", { cause }),
    ),
    Effect.orElseSucceed(() => false),
  );
  if (!verified) {
    return null;
  }

  const claims = decodeClaims(encodedPayload);
  // SCIENT-FORK:START — chunked uploads check the expiry themselves.
  if (!claims) {
    return null;
  }
  if (options?.acceptExpired !== true && claims.expiresAt <= (yield* Clock.currentTimeMillis)) {
    return null;
  }
  // SCIENT-FORK:END
  return claims;
});

const LARGE_UPLOAD_FREE_SPACE_RESERVE_BYTES = 1024 * 1024 * 1024;

export const FreeDiskBytes = Context.Reference<(directory: string) => Effect.Effect<number>>(
  "t3/assets/AttachmentUpload/FreeDiskBytes",
  {
    defaultValue: () => (directory) =>
      Effect.promise(() =>
        NodeFSP.statfs(directory).then(
          (disk) => disk.bavail * fileSystemBlockSize(disk),
          // A file system that does not report free space must not block uploads.
          () => Number.POSITIVE_INFINITY,
        ),
      ),
  },
);

/** Disk room held for the large uploads in progress, by attachments directory. */
const largeUploadClaimedBytes = new Map<string, number>();

// SCIENT-FORK:START — admission is one synchronous step against a sample no claim release crossed.
/**
 * Counts each claim given back, by directory. A sample taken across one may predate the file that
 * upload stored, so it is taken again; claims taken meanwhile only count against it.
 */
const largeUploadClaimReleases = new Map<string, number>();
const LARGE_UPLOAD_SAMPLE_ATTEMPTS = 3;

/**
 * Takes `bytes` of a directory's disk room without checking for it, in one synchronous step, and
 * returns what gives it back: for room already in use, such as files that cannot be removed yet.
 */
const takeDiskRoom = (directory: string, bytes: number) => {
  largeUploadClaimedBytes.set(directory, (largeUploadClaimedBytes.get(directory) ?? 0) + bytes);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    largeUploadClaimedBytes.set(directory, (largeUploadClaimedBytes.get(directory) ?? 0) - bytes);
    largeUploadClaimReleases.set(directory, (largeUploadClaimReleases.get(directory) ?? 0) + 1);
  };
};

/**
 * Checks the sample, checks the room and takes it, all in one synchronous step, so no other
 * admission runs between them. Gives what gives the room back, or why there is none.
 */
const admitLargeUpload = (
  directory: string,
  freeBytes: number,
  releasesAtSample: number,
  claimBytes: number,
): (() => void) | "stale" | "full" => {
  if ((largeUploadClaimReleases.get(directory) ?? 0) !== releasesAtSample) return "stale";
  const claimedBytes = largeUploadClaimedBytes.get(directory) ?? 0;
  if (freeBytes < LARGE_UPLOAD_FREE_SPACE_RESERVE_BYTES + claimedBytes + claimBytes) return "full";
  return takeDiskRoom(directory, claimBytes);
};
// SCIENT-FORK:END

/**
 * Holds disk room for a large upload until the scope closes, or says why there is none.
 * A send copies the upload into its thread, so a file needs its size twice, plus a reserve.
 * SCIENT-FORK: a sample taken while another upload gave its room back is taken again; a request
 * that goes away during a sample holds nothing.
 */
const reserveLargeUploadSpace = (
  directory: string,
  sizeBytes: number,
): Effect.Effect<StoreAttachmentUploadResult, never, Scope.Scope> =>
  // SCIENT-FORK:START
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const readFreeDiskBytes = yield* FreeDiskBytes;
      for (let attempt = 0; attempt < LARGE_UPLOAD_SAMPLE_ATTEMPTS; attempt++) {
        const releases = largeUploadClaimReleases.get(directory) ?? 0;
        const freeBytes = yield* restore(readFreeDiskBytes(directory));
        const admitted = yield* Effect.acquireRelease(
          Effect.sync(() => admitLargeUpload(directory, freeBytes, releases, sizeBytes * 2)),
          (outcome) => Effect.sync(() => (typeof outcome === "function" ? outcome() : undefined)),
        );
        if (admitted === "stale") continue;
        if (admitted === "full") {
          return { ok: false, status: 507, detail: "Not enough disk space for this file." };
        }
        return { ok: true };
      }
      return { ok: false, status: 503, detail: "The server is busy with other uploads." };
    }),
  );
// SCIENT-FORK:END

const insufficientStorage = {
  ok: false,
  status: 507,
  detail: "Not enough disk space for this file.",
} as const;

export type StoreAttachmentUploadResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly status: number; readonly detail: string };

export const storeAttachmentUpload = Effect.fn("AttachmentUpload.store")(function* (
  claims: AttachmentUploadClaims,
  body: Uint8Array | HttpServerRequest.HttpServerRequest["stream"],
  // SCIENT-FORK: a chunked upload already holds its disk room.
  options?: { readonly spaceReserved?: boolean },
) {
  if (body instanceof Uint8Array && body.byteLength !== claims.sizeBytes) {
    return {
      ok: false,
      status: 400,
      detail: `Body was ${body.byteLength} bytes, expected ${claims.sizeBytes}.`,
    } satisfies StoreAttachmentUploadResult;
  }

  const config = yield* ServerConfig.ServerConfig;
  const extension =
    claims.type === "file"
      ? attachmentFileExtension(claims.name)
      : inferImageExtension({ mimeType: claims.mimeType, fileName: claims.name });
  const relativePath = `${claims.attachmentId}${extension}`;
  const finalPath = resolveAttachmentRelativePath({
    attachmentsDir: config.attachmentsDir,
    relativePath,
  });
  const random = yield* SecureRandom.SecureRandom;
  const partId = yield* random.uuidV4();
  const partPath = resolveAttachmentRelativePath({
    attachmentsDir: config.attachmentsDir,
    relativePath: `${relativePath}.${partId}.part`,
  });
  if (!finalPath || !partPath) {
    return { ok: false, status: 500, detail: "Failed to resolve attachment path." };
  }

  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let receivedBytes = 0;
  const bodyStream = body instanceof Uint8Array ? Stream.make(body) : body;
  return yield* Effect.gen(function* () {
    const directory = path.dirname(finalPath);
    // Made first, so a new attachments directory still gets its free space checked.
    yield* fileSystem.makeDirectory(directory, { recursive: true });
    // SCIENT-FORK:START — a refusal says whether the disk is full or only busy.
    if (claims.sizeBytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES && options?.spaceReserved !== true) {
      const room = yield* reserveLargeUploadSpace(directory, claims.sizeBytes);
      if (!room.ok) return room;
    }
    // SCIENT-FORK:END
    yield* Stream.run(
      bodyStream.pipe(
        Stream.takeWhile((chunk) => {
          receivedBytes += chunk.byteLength;
          return receivedBytes <= claims.sizeBytes;
        }),
      ),
      fileSystem.sink(partPath),
    );
    if (receivedBytes !== claims.sizeBytes) {
      return {
        ok: false,
        status: 400,
        detail: `Body was ${receivedBytes} bytes, expected ${claims.sizeBytes}.`,
      } satisfies StoreAttachmentUploadResult;
    }
    // Publishing without replacement keeps an upload and its cached text immutable.
    // SCIENT-FORK: one publication of a file at a time, moved whole where links are unsupported.
    const published = yield* publishWithoutReplacing(fileSystem, partPath, finalPath);
    if (!published) {
      if (Number((yield* fileSystem.stat(finalPath)).size) !== receivedBytes) {
        return { ok: false, status: 409, detail: "Attachment already uploaded." };
      }
      const hashes = yield* Effect.forEach([partPath, finalPath], (file) =>
        fileSystem.stream(file).pipe(
          Stream.runFold(
            () => NodeCrypto.createHash("sha256"),
            (hash, chunk) => hash.update(chunk),
          ),
          Effect.map((hash) => hash.digest("hex")),
        ),
      );
      if (hashes[0] !== hashes[1]) {
        return { ok: false, status: 409, detail: "Attachment already uploaded." };
      }
    }
    const documents = yield* DocumentText.DocumentText;
    yield* documents.ensure(finalPath);
    return { ok: true } satisfies StoreAttachmentUploadResult;
  }).pipe(
    Effect.scoped,
    Effect.catchIf(
      (error) =>
        PlatformError.isPlatformError(error) &&
        error.reason.module === "FileSystem" &&
        error.reason.cause instanceof Error &&
        "code" in error.reason.cause &&
        error.reason.cause.code === "ENOSPC",
      () => Effect.succeed(insufficientStorage),
    ),
    Effect.catch((cause) =>
      Effect.logError("Failed to persist attachment upload.", {
        attachmentId: claims.attachmentId,
        cause,
      }).pipe(
        Effect.as({
          ok: false,
          status: 500,
          detail: "Failed to persist upload.",
        } satisfies StoreAttachmentUploadResult),
      ),
    ),
    Effect.ensuring(
      fileSystem.remove(partPath, { force: true }).pipe(Effect.orElseSucceed(() => undefined)),
    ),
  );
});

export const deletePendingAttachment = Effect.fn("AttachmentUpload.deletePending")(function* (
  attachmentId: string,
) {
  if (parseThreadSegmentFromAttachmentId(attachmentId) !== PENDING_ATTACHMENT_THREAD_SEGMENT) {
    return;
  }

  const config = yield* ServerConfig.ServerConfig;
  const attachmentPath = resolveAttachmentPathById({
    attachmentsDir: config.attachmentsDir,
    attachmentId,
  });
  if (!attachmentPath) {
    return;
  }

  const fileSystem = yield* FileSystem.FileSystem;
  yield* Effect.forEach(
    attachmentStoragePaths(attachmentPath),
    (path) => fileSystem.remove(path, { force: true }).pipe(Effect.ignore),
    { discard: true },
  );
});

// SCIENT-FORK: a chunked upload holds the same disk room for its whole session.
export { reserveLargeUploadSpace, takeDiskRoom };
