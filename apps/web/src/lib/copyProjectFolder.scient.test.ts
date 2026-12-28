import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  PROJECT_FOLDER_COPY_CHUNK_BYTES,
  type ProjectFolderCopyRead,
  type ProjectFolderCopyWrite,
} from "@t3tools/contracts/projectFolderCopy";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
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
