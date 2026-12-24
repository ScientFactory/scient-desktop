import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import {
  SCIENT_CHUNKED_UPLOAD_ROUTE_PREFIX,
  ScientChunkedUploadMissingChunks,
  scientChunkedUploadChunkCount,
} from "@t3tools/contracts/scient/chunkedAttachmentUpload";
import { translatableError } from "@t3tools/client-runtime/errors";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

const MAX_ATTEMPTS = 6;
const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000] as const;
/** A request that moves nothing for this long has stalled; a slow one that keeps moving has not. */
const REQUEST_STALL_TIMEOUT_MS = 5 * 60_000;
const MAX_COMPLETE_ROUNDS = 3;
/** The server answers a long assembly within a proxy's timeout; this bounds about half an hour. */
const MAX_ASSEMBLY_POLLS = 90;
const ASSEMBLY_POLL_DELAY_MS = 1_000;
/** Progress the sent bytes reach; the rest waits for the server to verify and store the file. */
const SENT_PROGRESS_SHARE = 0.95;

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
  | { readonly kind: "response"; readonly status: number; readonly body: string }
  | { readonly kind: "network" | "timeout" };

type Answer = Extract<Attempt, { kind: "response" }>;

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

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * One POST, with no headers of its own. XHR reports upload progress, which moves the stall timer
 * forward, as the single-request upload does, so a slow link that keeps moving never times out.
 */
function postOnce(input: {
  readonly url: string;
  readonly body?: Uint8Array;
  readonly signal: AbortSignal;
  readonly onSent?: (bytes: number) => void;
}): Promise<Attempt> {
  return new Promise((resolve, reject) => {
    if (input.signal.aborted) {
      reject(new UploadCancelled());
      return;
    }
    const xhr = new XMLHttpRequest();
    xhr.open("POST", input.url, true);
    xhr.timeout = REQUEST_STALL_TIMEOUT_MS;
    const startedAt = performance.now();
    // `timeout` counts from the start of the request, so each progress event moves it forward.
    const moved = () => {
      xhr.timeout = Math.ceil(performance.now() - startedAt) + REQUEST_STALL_TIMEOUT_MS;
    };
    if (input.body !== undefined) {
      xhr.upload.addEventListener("progress", (event) => {
        moved();
        input.onSent?.(event.loaded);
      });
    }
    xhr.addEventListener("progress", moved);
    const cancel = () => xhr.abort();
    input.signal.addEventListener("abort", cancel, { once: true });
    const settle = (attempt: Attempt | null) => {
      input.signal.removeEventListener("abort", cancel);
      if (attempt === null) reject(new UploadCancelled());
      else resolve(attempt);
    };
    xhr.addEventListener("load", () =>
      settle({ kind: "response", status: xhr.status, body: xhr.responseText }),
    );
    xhr.addEventListener("error", () => settle({ kind: "network" }));
    xhr.addEventListener("timeout", () => settle({ kind: "timeout" }));
    xhr.addEventListener("abort", () => settle(null));
    xhr.send(input.body === undefined ? null : (input.body as BufferSource));
  });
}

interface ChunkedUploadInput {
  /** The single-request upload URL `attachments.createUploadUrl` minted; its token carries over. */
  readonly uploadUrl: string;
  readonly file: Blob;
  readonly chunkBytes: number;
  readonly signal: AbortSignal;
  readonly onProgress: (progress: number) => void;
  readonly onTransportFailure: () => void;
  readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** The chunked route under the token of a minted single-request upload URL. */
function chunkedUploadBaseUrl(uploadUrl: string): string {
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
  const wait = input.wait ?? defaultWait;
  const base = chunkedUploadBaseUrl(input.uploadUrl);
  const sizeBytes = input.file.size;
  const chunkCount = scientChunkedUploadChunkCount(sizeBytes, input.chunkBytes);

  let reported = -1;
  const report = (progress: number) => {
    if (progress <= reported) return;
    reported = progress;
    input.onProgress(progress);
  };
  // Chunks sent again count no further than the whole file, so sending never passes its share.
  const reportSent = (bytes: number) =>
    report(
      sizeBytes === 0
        ? SENT_PROGRESS_SHARE
        : (Math.min(bytes, sizeBytes) / sizeBytes) * SENT_PROGRESS_SHARE,
    );

  const readChunk = async (index: number) => {
    const start = index * input.chunkBytes;
    const end = Math.min(sizeBytes, start + input.chunkBytes);
    return new Uint8Array(await input.file.slice(start, end).arrayBuffer());
  };

  /** Sends one request until it is accepted, retrying what a resend can fix. */
  const send = async (
    url: string,
    body?: Uint8Array,
    retryable: (status: number) => boolean = retryableStatus,
    onSent?: (bytes: number) => void,
  ): Promise<Answer> => {
    for (let attemptIndex = 0; ; attemptIndex++) {
      const result = await postOnce({
        url,
        signal: input.signal,
        ...(body === undefined ? {} : { body }),
        ...(onSent === undefined ? {} : { onSent }),
      });
      if (result.kind === "response") {
        if (
          (result.status >= 200 && result.status < 300) ||
          !retryable(result.status) ||
          attemptIndex + 1 >= MAX_ATTEMPTS
        ) {
          return result;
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

  const rejected = (answer: Answer) =>
    translatableError(msg`Upload rejected (${{ status: answer.status }})`);

  const sendChunk = async (index: number, bytes: Uint8Array, sentBefore: number) => {
    // A chunk that arrived garbled (422) is sent again too.
    const answer = await send(
      `${base}/chunks/${index}?sha256=${await chunkSha256(bytes)}`,
      bytes,
      (status) => status === 422 || retryableStatus(status),
      (loaded) => reportSent(sentBefore + Math.min(loaded, bytes.byteLength)),
    );
    if (answer.status !== 204) throw rejected(answer);
  };

  try {
    const whole = sha256.create();
    let sentBytes = 0;
    report(0);
    for (let index = 0; index < chunkCount; index++) {
      const bytes = await readChunk(index);
      whole.update(bytes);
      await sendChunk(index, bytes, sentBytes);
      sentBytes += bytes.byteLength;
      reportSent(sentBytes);
    }
    const fileSha256 = bytesToHex(whole.digest());

    let rounds = 0;
    let assemblyPolls = 0;
    for (;;) {
      const answer = await send(`${base}/complete?sha256=${fileSha256}`);
      if (answer.status === 204) {
        report(1);
        return;
      }
      if (answer.status === 202 && assemblyPolls++ < MAX_ASSEMBLY_POLLS) {
        // Still assembling; the server keeps going whether or not this request waits.
        await wait(ASSEMBLY_POLL_DELAY_MS, input.signal);
        continue;
      }
      const missing =
        answer.status === 409 ? decodeMissingChunks(parseJson(answer.body)) : undefined;
      if (missing === undefined || missing._tag === "None" || ++rounds >= MAX_COMPLETE_ROUNDS) {
        throw rejected(answer);
      }
      // The server lost chunks it had, such as across a restart: send just those.
      for (const index of missing.value.missingChunks) {
        if (!Number.isSafeInteger(index) || index < 0 || index >= chunkCount) {
          throw rejected(answer);
        }
        await sendChunk(index, await readChunk(index), sizeBytes);
      }
    }
  } catch (error) {
    // Frees the server's chunks and disk room now rather than after the idle limit.
    void globalThis
      .fetch(`${base}/abort`, { method: "POST", keepalive: true })
      .catch(() => undefined);
    if (isUploadCancelled(error) || input.signal.aborted) {
      throw translatableError(msg("Upload cancelled"));
    }
    throw error;
  }
}
