import {
  EnvironmentId,
  PROJECT_FOLDER_COPY_CHUNK_BYTES,
  ProjectFolderCopyError,
  ProjectId,
  WS_METHODS,
  type ProjectFolderCopyRead,
  type ProjectFolderCopyWrite,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

const command = vi.hoisted(() => vi.fn());
vi.mock(import("@t3tools/client-runtime/state/runtime"), async (original) => ({
  ...(await original()),
  createEnvironmentRpcCommand: ((_runtime: unknown, options: { tag: string }) =>
    options.tag) as never,
  runAtomCommand: command as never,
}));

import { copyProjectFolder } from "./copyProjectFolder";

it("overlaps the next source read with the current write and commits in byte order", async () => {
  const chunkSize = PROJECT_FOLDER_COPY_CHUNK_BYTES;
  const writes: number[] = [];
  const reads: number[] = [];
  const firstWrite = Promise.withResolvers<void>();
  const allowWrite = Promise.withResolvers<void>();
  const projectId = ProjectId.make("copy");
  command
    .mockReset()
    .mockImplementation(
      async (
        _registry,
        method: string,
        payload: { input: ProjectFolderCopyRead | ProjectFolderCopyWrite },
      ) => {
        const { input } = payload;
        if (method === WS_METHODS.projectsFolderCopyRead) {
          if (input._tag === "prepare")
            return AsyncResult.success({
              _tag: "prepared",
              size: chunkSize + 1,
              unpackedSize: chunkSize + 1,
              digest: "synthetic",
            });
          if (input._tag === "chunk") {
            reads.push(input.offset);
            // Like a pre-release source, this one ignores the requested length.
            return AsyncResult.success({
              _tag: "chunk",
              bytes: new Uint8Array(input.offset === 0 ? chunkSize : 1),
            });
          }
        } else {
          if (input._tag === "chunk") {
            if (input.offset === 0) {
              firstWrite.resolve();
              await allowWrite.promise;
            }
            writes.push(input.offset);
          }
          if (input._tag === "finish") return AsyncResult.success({ _tag: "finished", projectId });
        }
        return AsyncResult.success({ _tag: "accepted" });
      },
    );
  const copy = copyProjectFolder({
    source: { environmentId: EnvironmentId.make("source"), projectId: ProjectId.make("original") },
    target: EnvironmentId.make("target"),
    projectId,
    title: "Synthetic dataset",
    destinationPath: "/copy",
    signal: new AbortController().signal,
    onProgress: () => undefined,
  });
  try {
    await firstWrite.promise;
    expect(reads).toEqual([0, chunkSize]);
    expect(writes).toEqual([]);
  } finally {
    allowWrite.resolve();
    await expect(copy).resolves.toBe(projectId);
  }
  expect(writes).toEqual([...writes].sort((left, right) => left - right));
  expect(writes[0]).toBe(0);
  expect(writes.at(-1)).toBe(chunkSize);
});

it("allows another reconnect window when the destination confirms it is still finishing", async () => {
  vi.useFakeTimers();
  try {
    const projectId = ProjectId.make("copy");
    const retry = AsyncResult.failure(Cause.fail({ _tag: "ConnectionTransientError" }));
    const finishing = AsyncResult.failure(
      Cause.fail(
        new ProjectFolderCopyError({ message: "The copied project is opening.", retryable: true }),
      ),
    );
    const unavailableAttempts = 15;
    let finishAttempts = 0;
    command
      .mockReset()
      .mockImplementation(
        async (
          _registry,
          method: string,
          payload: { input: ProjectFolderCopyRead | ProjectFolderCopyWrite },
        ) => {
          const { input } = payload;
          if (input._tag === "prepare")
            return AsyncResult.success({
              _tag: "prepared",
              size: 1,
              unpackedSize: 1,
              digest: "synthetic",
            });
          if (method === WS_METHODS.projectsFolderCopyRead && input._tag === "chunk") {
            return AsyncResult.success({ _tag: "chunk", bytes: new Uint8Array(1) });
          }
          if (input._tag === "finish") {
            finishAttempts++;
            if (finishAttempts === unavailableAttempts + 1) return finishing;
            if (finishAttempts <= unavailableAttempts * 2 + 1) return retry;
            return AsyncResult.success({ _tag: "finished", projectId });
          }
          return AsyncResult.success({ _tag: "accepted" });
        },
      );
    const result = expect(
      copyProjectFolder({
        source: {
          environmentId: EnvironmentId.make("source"),
          projectId: ProjectId.make("original"),
        },
        target: EnvironmentId.make("target"),
        projectId,
        title: "Synthetic dataset",
        destinationPath: "/copy",
        signal: new AbortController().signal,
        onProgress: () => undefined,
      }),
    ).resolves.toBe(projectId);
    await Promise.all([result, vi.runAllTimersAsync()]);
    expect(finishAttempts).toBe(unavailableAttempts * 2 + 2);
  } finally {
    vi.useRealTimers();
  }
});

type Payload = { input: ProjectFolderCopyRead | ProjectFolderCopyWrite };
type Direction = "reads" | "uploads";
const failed = (error: unknown) => AsyncResult.failure(Cause.fail(error));

function chunkRequest(direction: Direction, input: Payload["input"]) {
  if (input._tag !== "chunk" || "bytes" in input !== (direction === "uploads")) return;
  const length =
    "bytes" in input ? input.bytes.length : (input.length ?? PROJECT_FOLDER_COPY_CHUNK_BYTES);
  return { offset: input.offset, length };
}

/** A copy of `size` bytes. `intercept` may answer a request in place of the healthy servers. */
function startCopy(
  size: number,
  intercept: (method: string, input: Payload["input"]) => unknown,
  signal = new AbortController().signal,
) {
  const projectId = ProjectId.make("copy");
  const cancelled: string[] = [];
  command.mockReset().mockImplementation(async (_registry, method: string, { input }: Payload) => {
    if (input._tag === "cancel") cancelled.push(method);
    const answer = intercept(method, input);
    if (answer !== undefined) return answer;
    if (input._tag === "prepare")
      return AsyncResult.success({
        _tag: "prepared",
        size,
        unpackedSize: size,
        digest: "synthetic",
      });
    if (method === WS_METHODS.projectsFolderCopyRead && input._tag === "chunk")
      return AsyncResult.success({
        _tag: "chunk",
        bytes: new Uint8Array(Math.min(chunkRequest("reads", input)!.length, size - input.offset)),
      });
    if (input._tag === "finish") return AsyncResult.success({ _tag: "finished", projectId });
    return AsyncResult.success({ _tag: "accepted" });
  });
  const result = copyProjectFolder({
    source: { environmentId: EnvironmentId.make("source"), projectId: ProjectId.make("original") },
    target: EnvironmentId.make("target"),
    projectId,
    title: "Synthetic dataset",
    destinationPath: "/copy",
    signal,
    onProgress: () => undefined,
  });
  return { result, projectId, cancelled };
}

it.each([
  ["the connection is replaced", AsyncResult.failure(Cause.interrupt())],
  ["a grant lookup fails", failed({ _tag: "EnvironmentAuthorizationError" })],
])("resumes the same chunk when %s mid-copy", async (_reason, failure) => {
  vi.useFakeTimers();
  try {
    const offsets: number[] = [];
    const { result, projectId } = startCopy(1, (method, input) => {
      if (method !== WS_METHODS.projectsFolderCopyWrite || input._tag !== "chunk") return;
      offsets.push(input.offset);
      return offsets.length === 1 ? failure : undefined;
    });
    await Promise.all([expect(result).resolves.toBe(projectId), vi.runAllTimersAsync()]);
    expect(offsets).toEqual([0, 0]);
  } finally {
    vi.useRealTimers();
  }
});

it("reports a denied grant at once when the copy has not started", async () => {
  const denied = { _tag: "EnvironmentAuthorizationError" };
  let attempts = 0;
  const { result } = startCopy(1, (_method, input) => {
    if (input._tag !== "begin") return;
    attempts++;
    return failed(denied);
  });
  await expect(result).rejects.toBe(denied);
  expect(attempts).toBe(1);
});

it("stops and cleans up both machines instead of retrying when the user cancels", async () => {
  const controller = new AbortController();
  let attempts = 0;
  const { result, cancelled } = startCopy(
    1,
    (method, input) => {
      if (method !== WS_METHODS.projectsFolderCopyWrite || input._tag !== "chunk") return;
      attempts++;
      controller.abort();
      return AsyncResult.failure(Cause.interrupt());
    },
    controller.signal,
  );
  await expect(result).rejects.toMatchObject({ name: "AbortError" });
  expect(attempts).toBe(1);
  expect(cancelled).toEqual([
    WS_METHODS.projectsFolderCopyRead,
    WS_METHODS.projectsFolderCopyWrite,
  ]);
});

const directions: Direction[] = ["reads", "uploads"];

it.each(directions)(
  "grows %s to full size on a fast link and retries a dropped one at the smallest size",
  async (direction) => {
    vi.useFakeTimers();
    try {
      const size = 8 * PROJECT_FOLDER_COPY_CHUNK_BYTES;
      const full = PROJECT_FOLDER_COPY_CHUNK_BYTES;
      const chunks: { offset: number; length: number }[] = [];
      let dropped: { offset: number; length: number } | undefined;
      const { result, projectId } = startCopy(size, (_method, input) => {
        const chunk = chunkRequest(direction, input);
        if (!chunk) return;
        if (!dropped && chunks.at(-1)?.length === full) {
          dropped = chunk;
          return failed({ _tag: "RpcClientError" });
        }
        chunks.push(chunk);
      });
      await Promise.all([expect(result).resolves.toBe(projectId), vi.runAllTimersAsync()]);

      expect(dropped?.length).toBe(full);
      const retried = chunks.findIndex((chunk) => chunk.offset === dropped!.offset);
      expect(chunks[retried]!.length).toBe(chunks[0]!.length);
      expect(chunks[0]!.length).toBeLessThan(full);
      expect(chunks.slice(retried).some((chunk) => chunk.length === full)).toBe(true);
      let copied = 0;
      for (const chunk of chunks) {
        expect(chunk.offset).toBe(copied);
        copied += chunk.length;
      }
      expect(copied).toBe(size);
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each(directions)("shrinks %s that take too long", async (direction) => {
  vi.useFakeTimers();
  try {
    const lengths: number[] = [];
    const { result, projectId } = startCopy(PROJECT_FOLDER_COPY_CHUNK_BYTES, (_method, input) => {
      const chunk = chunkRequest(direction, input);
      if (!chunk) return;
      lengths.push(chunk.length);
      if (lengths.length === 2) vi.advanceTimersByTime(8_000);
    });
    await Promise.all([expect(result).resolves.toBe(projectId), vi.runAllTimersAsync()]);
    expect(lengths[1]).toBeGreaterThan(lengths[0]!);
    expect(lengths[2]).toBeLessThan(lengths[1]!);
  } finally {
    vi.useRealTimers();
  }
});

// Limits from the connection supervisor: an upload gets no frame until it ends, so a silent socket
// is replaced. A read's parts keep its socket alive, but a health check's reply waits behind it.
it.each([
  { direction: "uploads", route: "LAN", bitsPerSecond: 1_000_000, limitMs: 1_500 },
  { direction: "uploads", route: "remote", bitsPerSecond: 500_000, limitMs: 3_500 },
  { direction: "reads", route: "remote", bitsPerSecond: 1_000_000, limitMs: 15_000 },
] as const)(
  "keeps $direction inside the $limitMs ms limit of a slow $route link",
  async ({ direction, bitsPerSecond, limitMs }) => {
    vi.useFakeTimers();
    try {
      let drops = 0;
      const { result, projectId } = startCopy(PROJECT_FOLDER_COPY_CHUNK_BYTES, (_method, input) => {
        const chunk = chunkRequest(direction, input);
        if (!chunk) return;
        const encodedBits = (chunk.length * 8 * 4) / 3;
        const elapsedMs = (encodedBits / bitsPerSecond) * 1_000;
        vi.advanceTimersByTime(Math.min(elapsedMs, limitMs));
        if (elapsedMs < limitMs) return;
        drops++;
        return failed({ _tag: "ConnectionTransientError" });
      });
      await Promise.all([expect(result).resolves.toBe(projectId), vi.runAllTimersAsync()]);
      expect(drops).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  },
);
