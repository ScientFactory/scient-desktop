import {
  createEnvironmentRpcCommand,
  type AtomCommandResult,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  PROJECT_FOLDER_COPY_CHUNK_BYTES,
  type EnvironmentId,
  type ProjectId,
  type ScopedProjectRef,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { randomUUID } from "./utils";

const readFolderCopy = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:projects:folder-copy-read",
  tag: WS_METHODS.projectsFolderCopyRead,
});
const writeFolderCopy = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:projects:folder-copy-write",
  tag: WS_METHODS.projectsFolderCopyWrite,
});

// The client drops a socket after 15 seconds without a reply, and one upload frame blocks its
// pings. Uploads start small and grow only while each one finishes well inside that limit.
const MIN_WRITE_BYTES = 256 * 1024;
const GROW_WRITE_BELOW_MS = 1_000;
const SHRINK_WRITE_ABOVE_MS = 4_000;

function retryDisposition(error: unknown, admitted: boolean): "connection" | "in-progress" | null {
  if (typeof error !== "object" || error === null || !("_tag" in error)) return null;
  if (error._tag === "ProjectFolderCopyError" && "retryable" in error && error.retryable === true)
    return "in-progress";
  if (
    error._tag === "ConnectionTransientError" ||
    error._tag === "EnvironmentRpcUnavailableError" ||
    error._tag === "RpcClientError" ||
    // The client also denies a request when it cannot look up its grants, such as mid-reconnect.
    (admitted && error._tag === "EnvironmentAuthorizationError")
  )
    return "connection";
  return null;
}

async function withReconnect<A>(
  run: () => Promise<AtomCommandResult<A, unknown>>,
  signal: AbortSignal,
  admitted = true,
): Promise<A> {
  let connectionFailures = 0;
  for (;;) {
    signal.throwIfAborted();
    const result = await run();
    if (result._tag === "Success") return result.value;
    signal.throwIfAborted();
    const error = squashAtomCommandFailure(result);
    // Replacing a connection, such as after sleep or a route change, interrupts its requests.
    const disposition = isAtomCommandInterrupted(result)
      ? "connection"
      : retryDisposition(error, admitted);
    if (disposition === null) throw error;
    if (disposition === "connection" && connectionFailures >= 19) throw error;
    const delay =
      disposition === "in-progress" ? 2_000 : Math.min(500 * 2 ** connectionFailures, 8_000);
    connectionFailures = disposition === "in-progress" ? 0 : connectionFailures + 1;
    await Effect.runPromise(Effect.sleep(delay), { signal });
  }
}

export type FolderCopyProgress =
  | { phase: "preparing" | "finishing" }
  | { phase: "copying"; percent: number };

export async function copyProjectFolder(input: {
  source: ScopedProjectRef;
  target: EnvironmentId;
  projectId: ProjectId;
  title: string;
  destinationPath: string;
  signal: AbortSignal;
  onProgress: (progress: FolderCopyProgress) => void;
}): Promise<ProjectId> {
  const copyId = randomUUID();
  const controller = new AbortController();
  const signal = AbortSignal.any([input.signal, controller.signal]);
  const options = { reportFailure: false, signal };
  try {
    input.onProgress({ phase: "preparing" });
    const prepared = await withReconnect(
      () =>
        runAtomCommand(
          appAtomRegistry,
          readFolderCopy,
          {
            environmentId: input.source.environmentId,
            input: { _tag: "prepare", copyId, projectId: input.source.projectId },
          },
          options,
        ),
      signal,
      false,
    );
    if (prepared._tag !== "prepared" || prepared.size === 0) {
      throw new Error("The source did not prepare a project copy.");
    }
    const { size, unpackedSize, digest } = prepared;
    await withReconnect(
      () =>
        runAtomCommand(
          appAtomRegistry,
          writeFolderCopy,
          {
            environmentId: input.target,
            input: {
              _tag: "begin",
              copyId,
              projectId: input.projectId,
              title: input.title,
              destinationPath: input.destinationPath,
              size,
              unpackedSize,
              digest,
            },
          },
          options,
        ),
      signal,
      false,
    );
    input.onProgress({ phase: "copying", percent: 0 });
    const readChunk = (offset: number) =>
      withReconnect(
        () =>
          runAtomCommand(
            appAtomRegistry,
            readFolderCopy,
            {
              environmentId: input.source.environmentId,
              input: { _tag: "chunk", copyId, offset },
            },
            options,
          ),
        signal,
      ).then(
        (chunk) => ({ chunk }),
        (error: unknown) => ({ error }),
      );
    let writeBytes = MIN_WRITE_BYTES;
    const writePart = async (offset: number, bytes: Uint8Array) => {
      let length = 0;
      let startedAt = 0;
      let retrying = false;
      await withReconnect(() => {
        if (retrying) writeBytes = MIN_WRITE_BYTES;
        retrying = true;
        length = Math.min(writeBytes, bytes.length);
        startedAt = performance.now();
        return runAtomCommand(
          appAtomRegistry,
          writeFolderCopy,
          {
            environmentId: input.target,
            input: { _tag: "chunk", copyId, offset, bytes: bytes.subarray(0, length) },
          },
          options,
        );
      }, signal);
      const elapsed = performance.now() - startedAt;
      if (elapsed > SHRINK_WRITE_ABOVE_MS) {
        writeBytes = Math.max(MIN_WRITE_BYTES, writeBytes / 2);
      } else if (elapsed < GROW_WRITE_BELOW_MS) {
        writeBytes = Math.min(PROJECT_FOLDER_COPY_CHUNK_BYTES, writeBytes * 2);
      }
      return length;
    };
    let nextRead = readChunk(0);
    let percent = 0;
    for (let offset = 0; offset < size;) {
      signal.throwIfAborted();
      const result = await nextRead;
      if ("error" in result) throw result.error;
      const { chunk } = result;
      const expectedBytes = Math.min(PROJECT_FOLDER_COPY_CHUNK_BYTES, size - offset);
      if (chunk._tag !== "chunk" || chunk.bytes.length !== expectedBytes) {
        throw new Error("The source sent an incomplete project copy.");
      }
      signal.throwIfAborted();
      const nextOffset = offset + expectedBytes;
      if (nextOffset < size) nextRead = readChunk(nextOffset);
      while (offset < nextOffset) {
        const remaining = chunk.bytes.subarray(expectedBytes - (nextOffset - offset));
        offset += await writePart(offset, remaining);
        const nextPercent = Math.floor((offset / size) * 100);
        if (percent !== nextPercent) {
          percent = nextPercent;
          input.onProgress({ phase: "copying", percent });
        }
      }
    }
    signal.throwIfAborted();
    input.onProgress({ phase: "finishing" });
    const done = await withReconnect(
      () =>
        runAtomCommand(
          appAtomRegistry,
          writeFolderCopy,
          {
            environmentId: input.target,
            input: { _tag: "finish", copyId },
          },
          options,
        ),
      signal,
    );
    if (done._tag !== "finished") throw new Error("The destination did not open the copy.");
    return done.projectId;
  } finally {
    controller.abort();
    const cleanupSignal = AbortSignal.timeout(5_000);
    await Promise.allSettled([
      runAtomCommand(
        appAtomRegistry,
        readFolderCopy,
        {
          environmentId: input.source.environmentId,
          input: { _tag: "cancel", copyId },
        },
        { reportFailure: false, signal: cleanupSignal },
      ),
      runAtomCommand(
        appAtomRegistry,
        writeFolderCopy,
        {
          environmentId: input.target,
          input: { _tag: "cancel", copyId },
        },
        { reportFailure: false, signal: cleanupSignal },
      ),
    ]);
  }
}
