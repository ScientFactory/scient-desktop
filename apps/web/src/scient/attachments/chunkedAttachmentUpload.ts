import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import {
  SCIENT_CHUNKED_UPLOAD_ROUTE_PREFIX,
  ScientChunkedUploadMissingChunks,
  scientChunkedUploadChunkCount,
} from "@t3tools/contracts";
import { translatableError } from "@t3tools/client-runtime/errors";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

const MAX_ATTEMPTS = 6;
const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000] as const;
/** One chunk is small, so a request that moves nothing for this long has stalled. */
const REQUEST_STALL_TIMEOUT_MS = 5 * 60_000;
const MAX_COMPLETE_ROUNDS = 3;

const decodeMissingChunks = Schema.decodeUnknownOption(ScientChunkedUploadMissingChunks);

/** A refusal a resend can fix: a busy or restarting route. */
function retryableStatus(status: number): boolean {
  return (
    status === 408 ||
    status === 425 ||
    status === 429 ||
    (status >= 500 && status !== 501 && status !== 505 && status !== 507)
  );
}

type Attempt =
  | { readonly kind: "response"; readonly response: Response }
  | { readonly kind: "network" | "timeout" };

class UploadCancelled extends Schema.TaggedError<UploadCancelled>()("UploadCancelled", {}) {}
const isUploadCancelled = Schema.is(UploadCancelled);

function defaultWait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new UploadCancelled());
      },
      { once: true },
    );
  });
}

async function chunkSha256(bytes: Uint8Array): Promise<string> {
  // crypto.subtle is missing on plain-http remote origins.
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    return bytesToHex(new Uint8Array(await subtle.digest("SHA-256", bytes as BufferSource)));
  }
  return bytesToHex(sha256(bytes));
}

interface ChunkedUploadInput {
  /** The single-request upload URL `attachments.createUploadUrl` minted; its token carries over. */
  readonly uploadUrl: string;
  readonly file: Blob;
  readonly chunkBytes: number;
  readonly signal: AbortSignal;
  readonly onProgress: (progress: number) => void;
  readonly onTransportFailure: () => void;
  readonly fetch?: typeof globalThis.fetch;
  readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** The chunked route under the token of a minted single-request upload URL. */
export function chunkedUploadBaseUrl(uploadUrl: string): string {
  const url = new URL(uploadUrl);
  const token = url.pathname.slice(url.pathname.lastIndexOf("/") + 1);
  return new URL(`${SCIENT_CHUNKED_UPLOAD_ROUTE_PREFIX}/${token}`, url).toString();
}

/**
 * Sends a file in chunks, each with its SHA-256, then asks the server to assemble it against the
 * whole file's SHA-256. A chunk that fails is sent again on its own; chunks the server reports
 * missing at the end are sent again before it completes once more.
 */
export async function uploadFileInChunks(input: ChunkedUploadInput): Promise<void> {
  const fetchImpl = input.fetch ?? globalThis.fetch.bind(globalThis);
  const wait = input.wait ?? defaultWait;
  const base = chunkedUploadBaseUrl(input.uploadUrl);
  const sizeBytes = input.file.size;
  const chunkCount = scientChunkedUploadChunkCount(sizeBytes, input.chunkBytes);

  const readChunk = async (index: number) => {
    const start = index * input.chunkBytes;
    const end = Math.min(sizeBytes, start + input.chunkBytes);
    return new Uint8Array(await input.file.slice(start, end).arrayBuffer());
  };

  const attempt = async (url: string, body?: Uint8Array): Promise<Attempt> => {
    if (input.signal.aborted) throw new UploadCancelled();
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, REQUEST_STALL_TIMEOUT_MS);
    const cancel = () => controller.abort();
    input.signal.addEventListener("abort", cancel, { once: true });
    try {
      // No Content-Type: a plain POST needs no CORS preflight, and each chunk URL is new.
      const response = await fetchImpl(url, {
        method: "POST",
        ...(body === undefined ? {} : { body: body as BodyInit }),
        signal: controller.signal,
      });
      return { kind: "response", response };
    } catch {
      if (input.signal.aborted) throw new UploadCancelled();
      return { kind: timedOut ? "timeout" : "network" };
    } finally {
      clearTimeout(timer);
      input.signal.removeEventListener("abort", cancel);
    }
  };

  /** Sends one request until it is accepted, retrying what a resend can fix. */
  const send = async (
    url: string,
    body?: Uint8Array,
    retryable: (status: number) => boolean = retryableStatus,
  ): Promise<Response> => {
    for (let attemptIndex = 0; ; attemptIndex++) {
      const result = await attempt(url, body);
      if (result.kind === "response") {
        const { response } = result;
        if (response.ok || !retryable(response.status) || attemptIndex + 1 >= MAX_ATTEMPTS) {
          return response;
        }
      } else if (attemptIndex + 1 >= MAX_ATTEMPTS) {
        input.onTransportFailure();
        throw translatableError(
          result.kind === "timeout" ? msg("Upload timed out") : msg("Upload failed"),
        );
      }
      await wait(
        RETRY_DELAYS_MS[Math.min(attemptIndex, RETRY_DELAYS_MS.length - 1)]!,
        input.signal,
      );
    }
  };

  const rejected = (response: Response) =>
    translatableError(msg`Upload rejected (${{ status: response.status }})`);

  const sendChunk = async (index: number, bytes: Uint8Array) => {
    // A chunk that arrived garbled (422) is sent again too.
    const response = await send(
      `${base}/chunks/${index}?sha256=${await chunkSha256(bytes)}`,
      bytes,
      (status) => status === 422 || retryableStatus(status),
    );
    if (!response.ok) throw rejected(response);
  };

  try {
    const whole = sha256.create();
    let sentBytes = 0;
    input.onProgress(0);
    for (let index = 0; index < chunkCount; index++) {
      const bytes = await readChunk(index);
      whole.update(bytes);
      await sendChunk(index, bytes);
      sentBytes += bytes.byteLength;
      input.onProgress(sizeBytes === 0 ? 1 : sentBytes / sizeBytes);
    }
    const fileSha256 = bytesToHex(whole.digest());

    for (let round = 0; ; round++) {
      const response = await send(`${base}/complete?sha256=${fileSha256}`);
      if (response.ok) return;
      if (response.status !== 409 || round + 1 >= MAX_COMPLETE_ROUNDS) throw rejected(response);
      const missing = decodeMissingChunks(await response.json().catch(() => null));
      if (missing._tag === "None") {
        // Chunks still arriving from an earlier attempt; ask again shortly.
        await wait(RETRY_DELAYS_MS[0], input.signal);
        continue;
      }
      // The server lost chunks it had, such as across a restart: send just those.
      for (const index of missing.value.missingChunks) {
        if (index >= chunkCount) throw rejected(response);
        await sendChunk(index, await readChunk(index));
      }
    }
  } catch (error) {
    if (isUploadCancelled(error) || input.signal.aborted) {
      // Frees the server's chunks and disk room now rather than after the idle limit.
      void fetchImpl(`${base}/abort`, { method: "POST", keepalive: true }).catch(() => undefined);
      throw translatableError(msg("Upload cancelled"));
    }
    throw error;
  }
}
