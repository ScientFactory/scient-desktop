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
  expect(writes).toEqual([0, chunkSize]);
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
