import * as Schema from "effect/Schema";

import { PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES } from "../chatAttachment.ts";

/**
 * Cloudflare refuses a tunnel request body above the zone's 100 MB, so files past the single
 * request cap go in chunks under the signed upload token: `POST {prefix}/{token}/chunks/{index}`,
 * `/complete` and `/abort`, each checksum in `?sha256=`.
 */
export const SCIENT_CHUNKED_UPLOAD_ROUTE_PREFIX = "/api/scient/attachments/chunked-upload";

/** 8 MiB: far under every hop's body limit, and a lost chunk costs little to send again. */
export const SCIENT_CHUNKED_UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;

/** The same cap and disk rule as a direct route, so the route no longer decides the file size. */
export const SCIENT_CHUNKED_UPLOAD_MAX_FILE_BYTES = PROVIDER_SEND_TURN_MAX_DIRECT_FILE_BYTES;

/** A session that receives nothing for this long is dropped with its chunks and disk claim. */
export const SCIENT_CHUNKED_UPLOAD_SESSION_IDLE_MS = 10 * 60_000;

/** Advertised by servers that take chunked uploads; older servers leave it out. */
export const ScientChunkedFileUploadsCapability = Schema.Struct({
  maxUploadBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  chunkBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
});
export type ScientChunkedFileUploadsCapability = typeof ScientChunkedFileUploadsCapability.Type;

export const SCIENT_CHUNKED_FILE_UPLOADS_CAPABILITY: ScientChunkedFileUploadsCapability = {
  maxUploadBytes: SCIENT_CHUNKED_UPLOAD_MAX_FILE_BYTES,
  chunkBytes: SCIENT_CHUNKED_UPLOAD_CHUNK_BYTES,
};

/** The 409 body of `complete` when chunks are missing; the client sends those and completes again. */
export const ScientChunkedUploadMissingChunks = Schema.Struct({
  missingChunks: Schema.Array(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
});
export type ScientChunkedUploadMissingChunks = typeof ScientChunkedUploadMissingChunks.Type;

export const SCIENT_CHUNKED_UPLOAD_SHA256_PATTERN = /^[0-9a-f]{64}$/;

export function scientChunkedUploadChunkCount(sizeBytes: number, chunkBytes: number): number {
  return Math.max(1, Math.ceil(sizeBytes / chunkBytes));
}

/** Every chunk is `chunkBytes` long except the last, which holds the rest. */
export function scientChunkedUploadChunkLength(
  sizeBytes: number,
  chunkBytes: number,
  index: number,
): number {
  return Math.max(0, Math.min(chunkBytes, sizeBytes - index * chunkBytes));
}
