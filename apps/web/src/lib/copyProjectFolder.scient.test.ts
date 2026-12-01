import {
  EnvironmentId,
  PROJECT_FOLDER_COPY_CHUNK_BYTES,
  ProjectId,
  WS_METHODS,
  type ProjectFolderCopyRead,
  type ProjectFolderCopyWrite,
} from "@t3tools/contracts";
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
