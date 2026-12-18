import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import { SCIENT_CHUNKED_UPLOAD_ROUTE_PREFIX } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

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

interface Answer {
  readonly status: number;
  readonly body: string;
}

type Fault = (input: {
  readonly path: string;
  readonly attempt: number;
}) => Answer | "network" | null;

/**
 * An in-memory chunked upload server, as the Scient server answers it, reached through a fake
 * XMLHttpRequest and fetch. `bytesPerSecond` sends request bodies at that rate on the timers.
 */
function fakeServer(
  file: Uint8Array,
  options: { fault?: Fault; chunkBytes?: number; bytesPerSecond?: number } = {},
) {
  const fault = options.fault ?? (() => null);
  const chunkBytes = options.chunkBytes ?? CHUNK;
  const rate = options.bytesPerSecond ?? Number.POSITIVE_INFINITY;
  const chunks = new Map<number, Uint8Array>();
  const attempts = new Map<string, number>();
  const requests: Array<string> = [];
  const headers: Array<string> = [];
  let assembled: Uint8Array | null = null;
  let aborted = false;
  let onComplete = () => {};

  const handle = (url: string, body: Uint8Array | undefined): Answer | "network" => {
    const parsed = new URL(url);
    const path = parsed.pathname.slice(`${SCIENT_CHUNKED_UPLOAD_ROUTE_PREFIX}/${TOKEN}/`.length);
    requests.push(path);
    const attempt = (attempts.get(path) ?? 0) + 1;
    attempts.set(path, attempt);
    const injected = fault({ path, attempt });
    if (injected) return injected;
    const checksum = parsed.searchParams.get("sha256");
    if (path.startsWith("chunks/")) {
      if (hex(body ?? new Uint8Array()) !== checksum) return { status: 422, body: "mismatch" };
      chunks.set(Number(path.slice("chunks/".length)), body!);
      return { status: 204, body: "" };
    }
    if (path === "complete") {
      onComplete();
      const count = Math.max(1, Math.ceil(file.byteLength / chunkBytes));
      const missingChunks = Array.from({ length: count }, (_, index) => index).filter(
        (index) => !chunks.has(index),
      );
      if (missingChunks.length > 0) {
        return { status: 409, body: JSON.stringify({ missingChunks }) };
      }
      const whole = new Uint8Array(file.byteLength);
      for (let index = 0; index < count; index++) whole.set(chunks.get(index)!, index * chunkBytes);
      if (hex(whole) !== checksum) return { status: 422, body: "mismatch" };
      assembled = whole;
      return { status: 204, body: "" };
    }
    if (path === "abort") {
      aborted = true;
      return { status: 204, body: "" };
    }
    return { status: 404, body: "" };
  };

  class FakeXhr {
    timeout = 0;
    status = 0;
    responseText = "";
    readonly upload = new EventTarget();
    private readonly events = new EventTarget();
    private url = "";
    private timer: ReturnType<typeof setTimeout> | undefined;
    private settled = false;

    open(method: string, url: string) {
      expect(method).toBe("POST");
      this.url = url;
    }
    setRequestHeader(name: string) {
      headers.push(name);
    }
    addEventListener(type: string, listener: EventListener) {
      this.events.addEventListener(type, listener);
    }
    send(body: Uint8Array | null) {
      const total = body?.byteLength ?? 0;
      const step = Number.isFinite(rate) ? 1_000 : 0;
      let elapsed = 0;
      let loaded = 0;
      const tick = () => {
        if (this.settled) return;
        elapsed += step;
        if (this.timeout > 0 && elapsed >= this.timeout) {
          this.finish("timeout");
          return;
        }
        if (loaded < total) {
          loaded = Math.min(total, loaded + (Number.isFinite(rate) ? rate : total));
          this.upload.dispatchEvent(
            Object.assign(new Event("progress"), { loaded, total, lengthComputable: true }),
          );
          this.timer = setTimeout(tick, step);
          return;
        }
        const answer = handle(this.url, body === null ? undefined : new Uint8Array(body));
        if (answer === "network") {
          this.finish("error");
          return;
        }
        this.status = answer.status;
        this.responseText = answer.body;
        this.finish("load");
      };
      this.timer = setTimeout(tick, step);
    }
    abort() {
      if (this.settled) return;
      clearTimeout(this.timer);
      this.finish("abort");
    }
    private finish(type: string) {
      if (this.settled) return;
      this.settled = true;
      this.events.dispatchEvent(new Event(type));
    }
  }

  /** Sends a body at the same rate, so a transport built on fetch meets the same link. */
  const fetch = (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    let settle!: {
      readonly resolve: (response: Response) => void;
      readonly reject: (error: unknown) => void;
    };
    const response = new Promise<Response>((resolve, reject) => {
      settle = { resolve, reject };
    });
    if (init?.headers !== undefined) headers.push("fetch");
    const body =
      init?.body === undefined || init.body === null
        ? undefined
        : new Uint8Array(init.body as Uint8Array);
    const answer = () => {
      const answered = handle(String(url), body);
      if (answered === "network") settle.reject(new TypeError("Failed to fetch"));
      else settle.resolve(new Response(answered.body === "" ? null : answered.body, answered));
    };
    if (body === undefined || !Number.isFinite(rate)) {
      answer();
      return response;
    }
    const timer = setTimeout(answer, (body.byteLength / rate) * 1_000);
    init?.signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        settle.reject(new DOMException("The operation was aborted.", "AbortError"));
      },
      { once: true },
    );
    return response;
  };

  vi.stubGlobal("XMLHttpRequest", FakeXhr);
  vi.stubGlobal("fetch", fetch);
  return {
    chunks,
    requests,
    headers,
    assembled: () => assembled,
    aborted: () => aborted,
    onComplete: (listener: () => void) => {
      onComplete = listener;
    },
  };
}

const noWait = async () => {};

function upload(
  blob: Blob,
  options: {
    signal?: AbortSignal;
    onTransportFailure?: () => void;
    chunkBytes?: number;
    realWait?: boolean;
    progress?: Array<number>;
  } = {},
) {
  const progress = options.progress ?? [];
  const done = uploadFileInChunks({
    uploadUrl: UPLOAD_URL,
    file: blob,
    chunkBytes: options.chunkBytes ?? CHUNK,
    signal: options.signal ?? new AbortController().signal,
    onProgress: (value) => progress.push(value),
    onTransportFailure: options.onTransportFailure ?? (() => {}),
    ...(options.realWait ? {} : { wait: noWait }),
  });
  return { done, progress };
}

/**
 * Sends a slow upload on fake timers. Reads and hashes finish without real I/O, so running every
 * timer runs the whole upload.
 */
async function onFakeTimers(blob: Blob, run: (file: Blob) => Promise<void>): Promise<unknown> {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
  // Without crypto.subtle the client hashes with @noble/hashes, synchronously.
  vi.stubGlobal("crypto", {});
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const file = {
    size: bytes.byteLength,
    slice: (start: number, end: number) => ({
      arrayBuffer: async () => bytes.slice(start, end).buffer,
    }),
  } as unknown as Blob;
  const outcome = run(file).then(
    () => "done",
    (error: unknown) => error,
  );
  await vi.runAllTimersAsync();
  return outcome;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("chunked attachment upload", () => {
  it("sends the chunk route under the minted token", () => {
    expect(chunkedUploadBaseUrl(UPLOAD_URL)).toBe(BASE);
  });

  it("sends a large file in many chunks and completes it against the whole SHA-256", async () => {
    const { bytes, blob } = fileOf(CHUNK * 12 + 345);
    const server = fakeServer(bytes);
    const { done, progress } = upload(blob);
    await done;
    expect(server.chunks.size).toBe(13);
    expect(server.assembled()).toEqual(bytes);
    expect(server.requests.at(-1)).toBe("complete");
    expect(server.headers).toEqual([]);
    expect(progress.at(0)).toBe(0);
    expect(progress.at(-1)).toBe(1);
  });

  it("finishes a healthy upload on a link too slow to send a chunk in five minutes", async () => {
    // An 8 MiB chunk at 128 kbps takes about 524 seconds and keeps moving the whole time.
    const chunkBytes = 8 * 1024 * 1024;
    const { bytes, blob } = fileOf(chunkBytes + 4_000);
    const server = fakeServer(bytes, { chunkBytes, bytesPerSecond: 16_000 });
    const transportFailures: Array<true> = [];
    const outcome = await onFakeTimers(
      blob,
      (file) =>
        upload(file, {
          chunkBytes,
          realWait: true,
          onTransportFailure: () => transportFailures.push(true),
        }).done,
    );
    expect(outcome).toBe("done");
    expect(server.assembled()).toEqual(bytes);
    expect(server.requests.filter((path) => path === "chunks/0")).toHaveLength(1);
    expect(transportFailures).toEqual([]);
  });

  it("reports progress within each chunk and reaches 1 only once the server verified the file", async () => {
    const { bytes, blob } = fileOf(CHUNK * 3);
    const server = fakeServer(bytes, { bytesPerSecond: CHUNK / 4 });
    const progress: Array<number> = [];
    let progressAtComplete: number | undefined;
    server.onComplete(() => {
      progressAtComplete = progress.at(-1);
    });
    const outcome = await onFakeTimers(
      blob,
      (file) => upload(file, { realWait: true, progress }).done,
    );
    expect(outcome).toBe("done");
    // Four steps a chunk, not one.
    expect(progress.filter((value) => value > 0 && value < 1).length).toBeGreaterThanOrEqual(10);
    expect(progressAtComplete).toBeLessThan(1);
    expect(progress.at(-1)).toBe(1);
    expect(progress).toEqual(progress.toSorted((left, right) => left - right));
  });

  it("asks again while the server is still assembling the file", async () => {
    const { bytes, blob } = fileOf(CHUNK * 2);
    const server = fakeServer(bytes, {
      fault: ({ path, attempt }) =>
        path === "complete" && attempt <= 2 ? { status: 202, body: "Assembling." } : null,
    });
    const { done, progress } = upload(blob);
    await done;
    expect(server.assembled()).toEqual(bytes);
    expect(server.requests.filter((path) => path === "complete")).toHaveLength(3);
    expect(progress.filter((value) => value === 1)).toHaveLength(1);
  });

  it("sends an interrupted or garbled chunk again on its own", async () => {
    const { bytes, blob } = fileOf(CHUNK * 5);
    const server = fakeServer(bytes, {
      fault: ({ path, attempt }) => {
        if (path === "chunks/2" && attempt === 1) return "network";
        if (path === "chunks/3" && attempt <= 2) return { status: 422, body: "mismatch" };
        if (path === "chunks/4" && attempt === 1) return { status: 502, body: "" };
        return null;
      },
    });
    const transportFailures: Array<true> = [];
    await upload(blob, { onTransportFailure: () => transportFailures.push(true) }).done;
    expect(server.assembled()).toEqual(bytes);
    const sent = (index: number) =>
      server.requests.filter((path) => path === `chunks/${index}`).length;
    expect([0, 1, 2, 3, 4].map(sent)).toEqual([1, 1, 2, 3, 2]);
    // A recovered drop is not a failed upload.
    expect(transportFailures).toEqual([]);
  });

  it("sends the chunks the server reports missing, then completes again", async () => {
    const { bytes, blob } = fileOf(CHUNK * 4);
    const server = fakeServer(bytes, {
      fault: ({ path, attempt }) => {
        // The server restarted after the last chunk and lost every chunk.
        if (path === "complete" && attempt === 1) server.chunks.clear();
        return null;
      },
    });
    const { done, progress } = upload(blob);
    await done;
    expect(server.assembled()).toEqual(bytes);
    expect(server.requests.slice(-6)).toEqual([
      "complete",
      "chunks/0",
      "chunks/1",
      "chunks/2",
      "chunks/3",
      "complete",
    ]);
    // Bytes sent again do not count twice: sending stays under the share the server's check ends.
    expect(progress.filter((value) => value > 0.95)).toEqual([1]);
  });

  it("fails without retrying a refusal a resend cannot fix, and frees the server's chunks", async () => {
    const { bytes, blob } = fileOf(CHUNK * 3);
    const server = fakeServer(bytes, {
      fault: ({ path }) =>
        path === "chunks/1" ? { status: 507, body: "Not enough disk space" } : null,
    });
    await expect(upload(blob).done).rejects.toThrow();
    expect(server.requests.filter((path) => path === "chunks/1")).toHaveLength(1);
    expect(server.requests).not.toContain("complete");
    expect(server.aborted()).toBe(true);
  });

  it("fails on a conflicting file instead of asking again", async () => {
    const { bytes, blob } = fileOf(CHUNK * 2);
    const server = fakeServer(bytes, {
      fault: ({ path }) =>
        path === "complete" ? { status: 409, body: "Attachment already uploaded." } : null,
    });
    await expect(upload(blob).done).rejects.toThrow();
    expect(server.requests.filter((path) => path === "complete")).toHaveLength(1);
  });

  it("gives up after repeated drops, reports the transport failure and frees the server's chunks", async () => {
    const { bytes, blob } = fileOf(CHUNK * 2);
    const server = fakeServer(bytes, {
      fault: ({ path }) => (path === "chunks/1" ? "network" : null),
    });
    const transportFailures: Array<true> = [];
    await expect(
      upload(blob, { onTransportFailure: () => transportFailures.push(true) }).done,
    ).rejects.toThrow();
    expect(server.requests.filter((path) => path === "chunks/1")).toHaveLength(6);
    expect(transportFailures).toEqual([true]);
    expect(server.aborted()).toBe(true);
  });

  it("stops and frees the server's chunks when cancelled", async () => {
    const { bytes, blob } = fileOf(CHUNK * 4);
    const controller = new AbortController();
    const server = fakeServer(bytes, {
      fault: ({ path }) => {
        if (path === "chunks/1") controller.abort();
        return null;
      },
    });
    await expect(upload(blob, { signal: controller.signal }).done).rejects.toThrow();
    expect(server.aborted()).toBe(true);
    expect(server.requests).not.toContain("complete");
  });
});
