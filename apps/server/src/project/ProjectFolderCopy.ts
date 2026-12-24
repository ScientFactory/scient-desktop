// oxlint-disable effecttsgo/node-builtin-import -- Staging uses positional file handles on the host.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  PROJECT_FOLDER_COPY_CHUNK_BYTES,
  ProjectFolderCopyError,
} from "@t3tools/contracts/projectFolderCopy";

import {
  DISK_CHECK_INTERVAL,
  packFolder,
  requireFreeSpace,
  unpackFolder,
} from "./ProjectFolderArchive.ts";

const isProjectFolderCopyError = Schema.is(ProjectFolderCopyError);
const MAX_STAGED_ARCHIVES = 8;
let stagedArchives = 0;
const pendingRemovals = new Set<string>();
const REMOVE_OPTIONS = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 } as const;

export const retryFolderCopyCleanup = Effect.promise(async () => {
  for (const directory of pendingRemovals) {
    await NodeFSP.rm(directory, REMOVE_OPTIONS).then(
      () => {
        pendingRemovals.delete(directory);
      },
      () => undefined,
    );
  }
});

type Archive = { id: string; directory: string; size: number };
type Incoming = Archive & {
  destination: string;
  unpackedSize: number;
  digest: string;
  received: number;
  hash: NodeCrypto.Hash;
};
function archivePath(archive: Archive) {
  return NodePath.join(archive.directory, "project.scient-copy.gz");
}

async function readArchiveSlice(archive: Archive, offset: number, length: number) {
  const bytes = Buffer.allocUnsafe(length);
  const file = await NodeFSP.open(archivePath(archive), "r");
  try {
    let count = 0;
    while (count < length) {
      const { bytesRead } = await file.read(bytes, count, length - count, offset + count);
      if (bytesRead === 0) throw new Error("The project archive is incomplete.");
      count += bytesRead;
    }
    return bytes;
  } finally {
    await file.close();
  }
}

async function reserveArchive(stagingRoot: string, id: string, size: number): Promise<Archive> {
  if (stagedArchives >= MAX_STAGED_ARCHIVES) {
    throw new Error("Too many project copies are in progress on this machine. Try again later.");
  }
  stagedArchives++;
  try {
    await NodeFSP.mkdir(stagingRoot, { recursive: true, mode: 0o700 });
    return {
      id,
      size,
      directory: await NodeFSP.mkdtemp(NodePath.join(stagingRoot, "copy-")),
    };
  } catch (error) {
    stagedArchives--;
    throw error;
  }
}

async function discardArchive(archive: Archive) {
  try {
    await NodeFSP.rm(archive.directory, REMOVE_OPTIONS);
  } catch {
    pendingRemovals.add(archive.directory);
  } finally {
    stagedArchives--;
  }
}

function requireArchive<A extends Archive>(archive: A | undefined, id: string): A {
  if (!archive || archive.id !== id) {
    throw new Error(
      "The project copy expired or the connection was interrupted. Start the copy again.",
    );
  }
  return archive;
}

/** A transfer lease owns its archives until completion, cancellation, or idle expiry. */
export function makeProjectFolderCopy(stagingRoot: string) {
  type Outgoing = Archive & { prepared?: Awaited<ReturnType<typeof packFolder>> };
  let outgoing: Outgoing | undefined;
  let incoming: Incoming | undefined;
  let active: { id: string; controller: AbortController; promise: Promise<unknown> } | undefined;

  const run = <A>(id: string, operation: (signal: AbortSignal) => Promise<A>) =>
    Effect.tryPromise({
      try: (signal) => {
        if (active)
          throw new ProjectFolderCopyError({
            message: "The previous project copy request is still finishing.",
            retryable: true,
          });
        const controller = new AbortController();
        const promise = Promise.resolve()
          .then(() => operation(AbortSignal.any([signal, controller.signal])))
          .finally(() => {
            active = undefined;
          });
        active = { id, controller, promise };
        return promise;
      },
      catch: (error) =>
        isProjectFolderCopyError(error)
          ? error
          : new ProjectFolderCopyError({
              message:
                error instanceof Error ? error.message : "Could not copy the project folder.",
            }),
    });

  async function clear(direction: "outgoing" | "incoming", id?: string) {
    const archive = direction === "outgoing" ? outgoing : incoming;
    if (!archive || (id && archive.id !== id)) return;
    if (direction === "outgoing") outgoing = undefined;
    else incoming = undefined;
    await discardArchive(archive);
  }

  async function stop(id: string) {
    const operation = active;
    if (operation?.id !== id) return;
    operation.controller.abort();
    await operation.promise.catch(() => {});
  }

  return {
    prepare: (id: string, root: string) =>
      run(id, async (signal) => {
        if (outgoing?.id === id && outgoing.prepared) {
          return { _tag: "prepared", ...outgoing.prepared } as const;
        }
        if (outgoing) throw new Error("Another project copy is already active on this connection.");
        const archive: Outgoing = await reserveArchive(stagingRoot, id, 0);
        outgoing = archive;
        try {
          const prepared = await packFolder(root, archivePath(archive), signal);
          archive.size = prepared.size;
          archive.prepared = prepared;
          return { _tag: "prepared", ...prepared } as const;
        } catch (error) {
          await clear("outgoing", id);
          throw error;
        }
      }),
    read: (id: string, offset: number, length = PROJECT_FOLDER_COPY_CHUNK_BYTES) =>
      run(id, async () => {
        const archive = requireArchive(outgoing, id);
        if (offset >= archive.size) throw new Error("Invalid project copy offset.");
        const bytes = await readArchiveSlice(
          archive,
          offset,
          Math.min(length, archive.size - offset),
        );
        return { _tag: "chunk", bytes } as const;
      }),
    begin: (id: string, destination: string, size: number, unpackedSize: number, digest: string) =>
      run(id, async () => {
        if (
          incoming?.id === id &&
          incoming.size === size &&
          incoming.unpackedSize === unpackedSize &&
          incoming.digest === digest
        ) {
          return { _tag: "accepted" } as const;
        }
        if (incoming) throw new Error("Another project copy is already active on this connection.");
        if (size === 0) throw new Error("The project archive is empty.");
        const parent = await NodeFSP.realpath(NodePath.dirname(destination));
        const resolved = NodePath.join(parent, NodePath.basename(destination));
        if (
          await NodeFSP.lstat(resolved).then(
            () => true,
            (error: NodeJS.ErrnoException) => {
              if (error.code === "ENOENT") return false;
              throw error;
            },
          )
        ) {
          throw new Error("The destination folder already exists. Choose a new folder.");
        }
        const archive = await reserveArchive(stagingRoot, id, size);
        incoming = {
          ...archive,
          destination: resolved,
          unpackedSize,
          digest,
          received: 0,
          hash: NodeCrypto.createHash("sha256"),
        };
        try {
          const [staging, target] = await Promise.all([
            NodeFSP.stat(archive.directory),
            NodeFSP.stat(parent),
          ]);
          if (staging.dev === target.dev) {
            await requireFreeSpace(
              parent,
              BigInt(size) + BigInt(unpackedSize),
              "stage and unpack the project on the destination",
            );
          } else {
            await Promise.all([
              requireFreeSpace(
                archive.directory,
                BigInt(size),
                "stage the project archive on the destination",
              ),
              requireFreeSpace(
                parent,
                BigInt(unpackedSize),
                "unpack the project on the destination",
              ),
            ]);
          }
          await NodeFSP.writeFile(archivePath(archive), "", { flag: "wx", mode: 0o600 });
        } catch (error) {
          await clear("incoming", id);
          throw error;
        }
        return { _tag: "accepted" } as const;
      }),
    write: (id: string, offset: number, bytes: Uint8Array) =>
      run(id, async () => {
        const archive = requireArchive(incoming, id);
        if (
          offset > archive.received ||
          bytes.length === 0 ||
          offset + bytes.length > archive.size
        ) {
          throw new Error("The project copy received an invalid chunk.");
        }
        // A retry can use another chunk size, so it may repeat some bytes and add others.
        const repeated = Math.min(bytes.length, archive.received - offset);
        if (repeated > 0) {
          const previous = await readArchiveSlice(archive, offset, repeated);
          if (!previous.equals(bytes.subarray(0, repeated))) {
            throw new Error("The retried project chunk did not match the received bytes.");
          }
        }
        const added = bytes.subarray(repeated);
        if (added.length === 0) return { _tag: "accepted" } as const;
        const start = archive.received;
        if (start % DISK_CHECK_INTERVAL < added.length) {
          await requireFreeSpace(
            archive.directory,
            BigInt(added.length),
            "stage the project archive on the destination",
          );
        }
        const file = await NodeFSP.open(archivePath(archive), "r+");
        try {
          let written = 0;
          while (written < added.length) {
            const { bytesWritten } = await file.write(
              added,
              written,
              added.length - written,
              start + written,
            );
            if (bytesWritten === 0) throw new Error("Could not write the project chunk.");
            written += bytesWritten;
          }
        } finally {
          await file.close();
        }
        archive.hash.update(added);
        archive.received += added.length;
        return { _tag: "accepted" } as const;
      }),
    finish: (id: string) =>
      run(id, async (signal) => {
        const archive = requireArchive(incoming, id);
        if (archive.received !== archive.size) throw new Error("The project copy is incomplete.");
        try {
          if (`sha256:${archive.hash.digest("hex")}` !== archive.digest) {
            throw new Error("The project copy did not match the source archive.");
          }
          await unpackFolder({ ...archive, path: archivePath(archive) }, signal);
          return archive.destination;
        } finally {
          await clear("incoming", id);
        }
      }),
    cancelRead: (id: string) =>
      Effect.promise(() => stop(id)).pipe(
        Effect.andThen(
          run(id, async () => {
            await clear("outgoing", id);
            return { _tag: "cancelled" } as const;
          }),
        ),
      ),
    cancelWrite: (id: string) =>
      Effect.promise(() => stop(id)).pipe(
        Effect.andThen(
          run(id, async () => {
            await clear("incoming", id);
            return { _tag: "accepted" } as const;
          }),
        ),
      ),
    close: Effect.promise(async () => {
      const operation = active;
      operation?.controller.abort();
      await operation?.promise.catch(() => {});
      await Promise.all([clear("outgoing"), clear("incoming")]);
    }).pipe(Effect.ignoreCause({ log: true })),
  };
}
