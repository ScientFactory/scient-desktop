import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import { SCIENT_CHUNKED_UPLOAD_ROUTE_PREFIX } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { chunkedUploadBaseUrl, uploadFileInChunks } from "./chunkedAttachmentUpload";

const TOKEN = "payload.signature";
const UPLOAD_URL = `https://prod-abc123.scientusercontent.com/api/attachments/upload/${TOKEN}`;
const BASE = `https://prod-abc123.scientusercontent.com${SCIENT_CHUNKED_UPLOAD_ROUTE_PREFIX}/${TOKEN}`;
const CHUNK = 1024;

const hex = (bytes: Uint8Array) => bytesToHex(sha256(bytes));

function fileOf(size: number) {
  const bytes = new Uint8Array(size);
  for (let index = 0; index < size; index++) bytes[index] = (index * 31 + 7) % 251;
  return { bytes, blob: new Blob([bytes]) };
}

type Fault = (input: {
  readonly path: string;
  readonly attempt: number;
}) => Response | "network" | null;

/** An in-memory chunked upload server, as the Scient server answers it. */
function fakeServer(file: Uint8Array, fault: Fault = () => null) {
  const chunks = new Map<number, Uint8Array>();
  const attempts = new Map<string, number>();
  const requests: Array<string> = [];
  let assembled: Uint8Array | null = null;
  let aborted = false;
  const fetch = async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const parsed = new URL(String(url));
    const path = parsed.pathname.slice(`${SCIENT_CHUNKED_UPLOAD_ROUTE_PREFIX}/${TOKEN}/`.length);
    requests.push(path);
    const attempt = (attempts.get(path) ?? 0) + 1;
    attempts.set(path, attempt);
    expect(init?.headers).toBeUndefined();
    const injected = fault({ path, attempt });
    if (injected === "network") throw new TypeError("Failed to fetch");
    if (injected) return injected;
    const checksum = parsed.searchParams.get("sha256");
    if (path.startsWith("chunks/")) {
      const body = new Uint8Array(init?.body as Uint8Array);
      if (hex(body) !== checksum) return new Response("mismatch", { status: 422 });
      chunks.set(Number(path.slice("chunks/".length)), body);
      return new Response(null, { status: 204 });
    }
    if (path === "complete") {
      const count = Math.ceil(file.byteLength / CHUNK);
      const missingChunks = Array.from({ length: count }, (_, index) => index).filter(
        (index) => !chunks.has(index),
      );
      if (missingChunks.length > 0) return Response.json({ missingChunks }, { status: 409 });
      const whole = new Uint8Array(file.byteLength);
      for (let index = 0; index < count; index++) whole.set(chunks.get(index)!, index * CHUNK);
      if (hex(whole) !== checksum) return new Response("mismatch", { status: 422 });
      assembled = whole;
      return new Response(null, { status: 204 });
    }
    if (path === "abort") {
      aborted = true;
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 404 });
  };
  return {
    fetch: fetch as typeof globalThis.fetch,
    chunks,
    requests,
    assembled: () => assembled,
    aborted: () => aborted,
  };
}

const noWait = async () => {};

function upload(
  server: ReturnType<typeof fakeServer>,
  blob: Blob,
  options: { signal?: AbortSignal; onTransportFailure?: () => void } = {},
) {
  const progress: Array<number> = [];
  const done = uploadFileInChunks({
    uploadUrl: UPLOAD_URL,
    file: blob,
    chunkBytes: CHUNK,
    signal: options.signal ?? new AbortController().signal,
    onProgress: (value) => progress.push(value),
    onTransportFailure: options.onTransportFailure ?? (() => {}),
    fetch: server.fetch,
    wait: noWait,
  });
  return { done, progress };
}

describe("chunked attachment upload", () => {
  it("sends the chunk route under the minted token", () => {
    expect(chunkedUploadBaseUrl(UPLOAD_URL)).toBe(BASE);
  });

  it("sends a large file in many chunks and completes it against the whole SHA-256", async () => {
    const { bytes, blob } = fileOf(CHUNK * 12 + 345);
    const server = fakeServer(bytes);
    const { done, progress } = upload(server, blob);
    await done;
    expect(server.chunks.size).toBe(13);
    expect(server.assembled()).toEqual(bytes);
    expect(server.requests.at(-1)).toBe("complete");
    expect(progress.at(0)).toBe(0);
    expect(progress.at(-1)).toBe(1);
  });

  it("sends an interrupted or garbled chunk again on its own", async () => {
    const { bytes, blob } = fileOf(CHUNK * 5);
    const server = fakeServer(bytes, ({ path, attempt }) => {
      if (path === "chunks/2" && attempt === 1) return "network";
      if (path === "chunks/3" && attempt <= 2) return new Response("mismatch", { status: 422 });
      if (path === "chunks/4" && attempt === 1) return new Response(null, { status: 502 });
      return null;
    });
    const transportFailures: Array<true> = [];
    await upload(server, blob, { onTransportFailure: () => transportFailures.push(true) }).done;
    expect(server.assembled()).toEqual(bytes);
    const sent = (index: number) =>
      server.requests.filter((path) => path === `chunks/${index}`).length;
    expect([0, 1, 2, 3, 4].map(sent)).toEqual([1, 1, 2, 3, 2]);
    // A recovered drop is not a failed upload.
    expect(transportFailures).toEqual([]);
  });

  it("sends the chunks the server reports missing, then completes again", async () => {
    const { bytes, blob } = fileOf(CHUNK * 4);
    const server = fakeServer(bytes, ({ path, attempt }) => {
      // The server restarted after chunk 1 and lost chunks 0 and 1.
      if (path === "complete" && attempt === 1) {
        server.chunks.delete(0);
        server.chunks.delete(1);
      }
      return null;
    });
    await upload(server, blob).done;
    expect(server.assembled()).toEqual(bytes);
    expect(server.requests.slice(-5)).toEqual([
      "chunks/3",
      "complete",
      "chunks/0",
      "chunks/1",
      "complete",
    ]);
  });

  it("fails without retrying a refusal a resend cannot fix", async () => {
    const { bytes, blob } = fileOf(CHUNK * 3);
    const server = fakeServer(bytes, ({ path }) =>
      path === "chunks/1" ? new Response("Not enough disk space", { status: 507 }) : null,
    );
    await expect(upload(server, blob).done).rejects.toThrow();
    expect(server.requests.filter((path) => path === "chunks/1")).toHaveLength(1);
    expect(server.requests).not.toContain("complete");
  });

  it("gives up after repeated drops and reports the transport failure", async () => {
    const { bytes, blob } = fileOf(CHUNK * 2);
    const server = fakeServer(bytes, ({ path }) => (path === "chunks/1" ? "network" : null));
    const transportFailures: Array<true> = [];
    await expect(
      upload(server, blob, { onTransportFailure: () => transportFailures.push(true) }).done,
    ).rejects.toThrow();
    expect(server.requests.filter((path) => path === "chunks/1")).toHaveLength(6);
    expect(transportFailures).toEqual([true]);
  });

  it("stops and frees the server's chunks when cancelled", async () => {
    const { bytes, blob } = fileOf(CHUNK * 4);
    const controller = new AbortController();
    const server = fakeServer(bytes, ({ path }) => {
      if (path === "chunks/1") controller.abort();
      return null;
    });
    await expect(upload(server, blob, { signal: controller.signal }).done).rejects.toThrow();
    expect(server.aborted()).toBe(true);
    expect(server.requests).not.toContain("complete");
  });
});
