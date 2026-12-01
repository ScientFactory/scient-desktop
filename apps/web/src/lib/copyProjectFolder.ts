import {
  createEnvironmentRpcCommand,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  type ProjectId,
  type ScopedProjectRef,
  WS_METHODS,
} from "@t3tools/contracts";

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
  try {
    input.onProgress({ phase: "preparing" });
    const prepared = await runAtomCommand(
      appAtomRegistry,
      readFolderCopy,
      {
        environmentId: input.source.environmentId,
        input: { _tag: "prepare", copyId, projectId: input.source.projectId },
      },
      { reportFailure: false, signal: input.signal },
    );
    if (prepared._tag === "Failure") throw squashAtomCommandFailure(prepared);
    if (prepared.value._tag !== "prepared" || prepared.value.size === 0) {
      throw new Error("The source did not prepare a project copy.");
    }
    const { size, unpackedSize } = prepared.value;
    input.signal.throwIfAborted();
    const started = await runAtomCommand(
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
        },
      },
      { reportFailure: false },
    );
    if (started._tag === "Failure") throw squashAtomCommandFailure(started);
    input.onProgress({ phase: "copying", percent: 0 });
    let offset = 0;
    while (offset < size) {
      input.signal.throwIfAborted();
      const read = await runAtomCommand(
        appAtomRegistry,
        readFolderCopy,
        {
          environmentId: input.source.environmentId,
          input: { _tag: "chunk", copyId, offset },
        },
        { reportFailure: false, signal: input.signal },
      );
      if (read._tag === "Failure") throw squashAtomCommandFailure(read);
      if (read.value._tag !== "chunk" || read.value.bytes.length === 0) {
        throw new Error("The source sent an incomplete project copy.");
      }
      input.signal.throwIfAborted();
      const written = await runAtomCommand(
        appAtomRegistry,
        writeFolderCopy,
        {
          environmentId: input.target,
          input: { _tag: "chunk", copyId, offset, bytes: read.value.bytes },
        },
        { reportFailure: false },
      );
      if (written._tag === "Failure") throw squashAtomCommandFailure(written);
      offset += read.value.bytes.length;
      input.onProgress({ phase: "copying", percent: Math.floor((offset / size) * 100) });
    }
    input.signal.throwIfAborted();
    input.onProgress({ phase: "finishing" });
    const done = await runAtomCommand(
      appAtomRegistry,
      writeFolderCopy,
      {
        environmentId: input.target,
        input: { _tag: "finish", copyId },
      },
      { reportFailure: false },
    );
    if (done._tag === "Failure") throw squashAtomCommandFailure(done);
    if (done.value._tag !== "finished") throw new Error("The destination did not open the copy.");
    return done.value.projectId;
  } finally {
    // Each socket also owns cleanup if the client leaves or its route drops.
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
