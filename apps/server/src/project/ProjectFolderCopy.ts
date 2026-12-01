// @effect-diagnostics nodeBuiltinImport:off -- File handles and Node streams are required by the ZIP libraries.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type * as NodeStream from "node:stream";
import * as NodeStreamPromises from "node:stream/promises";
import * as Effect from "effect/Effect";
import { PROJECT_FOLDER_COPY_CHUNK_BYTES, ProjectFolderCopyError } from "@t3tools/contracts";
import { openPromise, type Entry } from "yauzl";
import { ZipFile } from "yazl";

type Archive = { id: string; directory: string; size: number };
type Incoming = Archive & { destination: string; unpackedSize: number; received: number };
const MAX_ENTRIES = 50_000;
const MAX_STAGED_ARCHIVES = 8;
const DISK_CHECK_INTERVAL = 32 * 1024 ** 2;
// Leave room for the running server and unrelated writes on the same disk.
const FREE_SPACE_RESERVE = 256n * 1024n ** 2n;

async function requireFreeSpace(directory: string, bytes: bigint, use: string) {
  const space = await NodeFSP.statfs(directory, { bigint: true });
  if (space.bavail * space.bsize < bytes + FREE_SPACE_RESERVE) {
    throw new Error(`There is not enough free disk space to ${use}.`);
  }
}

function guardDiskWrites(directory: string, use: string) {
  let untilCheck = 0;
  return async function* (stream: AsyncIterable<Buffer>) {
    for await (const chunk of stream) {
      if (untilCheck <= 0) {
        await requireFreeSpace(directory, BigInt(DISK_CHECK_INTERVAL), use);
        untilCheck = DISK_CHECK_INTERVAL;
      }
      untilCheck -= chunk.length;
      yield chunk;
    }
  };
}

type OwnedEntry = {
  readonly path: string;
  readonly identity: NodeFS.Stats;
  readonly directory: boolean;
};

function sameEntry(expected: NodeFS.Stats, current: NodeFS.Stats) {
  return current.dev === expected.dev && current.ino === expected.ino;
}

/** Roll back only files we created. A user may have added a file while the copy was running. */
async function removeOwnedEntries(owned: Map<string, OwnedEntry>) {
  for (const entry of [...owned.values()].reverse()) {
    const current = await NodeFSP.lstat(entry.path).catch(() => undefined);
    if (!current || !sameEntry(entry.identity, current)) continue;
    if (entry.directory) {
      await NodeFSP.rmdir(entry.path).catch(() => {});
    } else if (entry.identity.size === current.size && entry.identity.mtimeMs === current.mtimeMs) {
      await NodeFSP.unlink(entry.path).catch(() => {});
    }
  }
}

let stagedArchives = 0;

function archivePath(archive: Archive) {
  return NodePath.join(archive.directory, "project.zip");
}

async function reserveArchive(id: string, size: number): Promise<Archive> {
  if (stagedArchives >= MAX_STAGED_ARCHIVES) {
    throw new Error("Too many project copies are in progress on this machine. Try again later.");
  }
  stagedArchives++;
  try {
    return {
      id,
      size,
      directory: await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-project-copy-")),
    };
  } catch (error) {
    stagedArchives--;
    throw error;
  }
}

async function discardArchive(archive: Archive) {
  await NodeFSP.rm(archive.directory, { recursive: true, force: true });
  stagedArchives--;
}

function requireArchive<A extends Archive>(archive: A | undefined, id: string): A {
  if (!archive || archive.id !== id) {
    throw new Error(
      "The project copy expired or the connection was interrupted. Start the copy again.",
    );
  }
  return archive;
}

function relativeComponents(name: string): string[] {
  const components = name.split("/");
  for (const component of components) {
    if (
      !component ||
      component === "." ||
      component === ".." ||
      component.toLowerCase() === ".git" ||
      /[\\:*?"<>|]/u.test(component) ||
      Array.from(component).some((character) => character.charCodeAt(0) < 32) ||
      /[. ]$/u.test(component) ||
      /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(component)
    ) {
      throw new Error(`This path cannot be copied between machines: ${name}`);
    }
  }
  return components;
}

async function packFolder(rootPath: string, outputPath: string, abortSignal: AbortSignal) {
  const stopReading = new AbortController();
  const signal = AbortSignal.any([abortSignal, stopReading.signal]);
  const root = await NodeFSP.realpath(rootPath);
  const zip = new ZipFile();
  const archiveStream = zip.outputStream as NodeStream.Readable;
  let fileBytes = 0;
  let entries = 0;
  const visit = async (relativeDirectory: string) => {
    const directory = NodePath.join(root, relativeDirectory);
    if ((await NodeFSP.realpath(directory)) !== directory) {
      throw new Error(`A folder changed during the copy: ${relativeDirectory}`);
    }
    for await (const entry of await NodeFSP.opendir(directory)) {
      signal.throwIfAborted();
      if (entry.name.toLowerCase() === ".git") continue;
      const relative = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
      relativeComponents(relative);
      const absolute = NodePath.join(root, relative);
      const info = await NodeFSP.lstat(absolute);
      if (++entries > MAX_ENTRIES)
        throw new Error("The project contains more than 50,000 entries.");
      if (info.isDirectory()) {
        zip.addEmptyDirectory(relative, { mtime: info.mtime });
        await visit(relative);
      } else if (info.isFile()) {
        fileBytes += info.size;
        if (!Number.isSafeInteger(fileBytes)) {
          throw new Error("The project size cannot be represented by the copy protocol.");
        }
        zip.addReadStreamLazy(
          relative,
          { size: info.size, mtime: info.mtime, mode: 0o100600 | (info.mode & 0o111) },
          (callback) => {
            void (async () => {
              signal.throwIfAborted();
              if ((await NodeFSP.realpath(absolute)) !== absolute) {
                throw new Error(`A file changed during the copy: ${relative}`);
              }
              const file = await NodeFSP.open(
                absolute,
                NodeFS.constants.O_RDONLY |
                  NodeFS.constants.O_NOFOLLOW |
                  NodeFS.constants.O_NONBLOCK,
              );
              try {
                const current = await file.stat();
                if (
                  !current.isFile() ||
                  current.dev !== info.dev ||
                  current.ino !== info.ino ||
                  current.size !== info.size ||
                  current.mtimeMs !== info.mtimeMs
                ) {
                  throw new Error(`A file changed during the copy: ${relative}`);
                }
                const stream = file.createReadStream({ signal });
                stream.on("error", (error) => archiveStream.destroy(error));
                return stream;
              } catch (error) {
                await file.close();
                throw error;
              }
            })().then(
              (stream) => callback(null, stream),
              (error: Error) => archiveStream.destroy(error),
            );
          },
        );
      } else {
        throw new Error(`The project contains a symbolic link or special file: ${relative}`);
      }
    }
  };

  const output = NodeFS.createWriteStream(outputPath, { flags: "wx", mode: 0o600 });
  const transfer = NodeStreamPromises.pipeline(
    archiveStream,
    guardDiskWrites(NodePath.dirname(outputPath), "prepare the project archive on the source"),
    output,
    { signal },
  );
  // A stream may fail before the directory walk completes.
  void transfer.catch(() => stopReading.abort());
  zip.on("error", (error: Error) => archiveStream.destroy(error));
  try {
    await visit("");
    zip.end({ forceZip64Format: true, comment: "" });
    await transfer;
  } catch (error) {
    archiveStream.destroy();
    await transfer.catch(() => {});
    throw error;
  }
  return { size: (await NodeFSP.stat(outputPath)).size, unpackedSize: fileBytes };
}

async function unpackFolder(archive: Incoming, signal: AbortSignal) {
  const zip = await openPromise(archivePath(archive), {
    lazyEntries: true,
    autoClose: false,
    strictFileNames: true,
    validateEntrySizes: true,
  });
  const owned = new Map<string, OwnedEntry>();
  try {
    if (zip.entryCount > MAX_ENTRIES) throw new Error("The project contains too many files.");
    let unpacked = 0;
    const entries = new Map<
      string,
      {
        directory: boolean;
        target: string;
        mode: number;
        entry: Entry;
      }
    >();
    for await (const entry of zip.eachEntry()) {
      signal.throwIfAborted();
      const directory = entry.fileName.endsWith("/");
      const name = directory ? entry.fileName.slice(0, -1) : entry.fileName;
      const target = NodePath.join(archive.destination, ...relativeComponents(name));
      const mode = entry.externalFileAttributes >>> 16;
      const kind = mode & 0o170000;
      unpacked += entry.uncompressedSize;
      if (
        entries.has(name) ||
        unpacked > archive.unpackedSize ||
        kind !== (directory ? 0o040000 : 0o100000) ||
        (directory && entry.uncompressedSize !== 0)
      ) {
        throw new Error(`Invalid folder copy entry: ${name}`);
      }
      entries.set(name, { directory, target, mode, entry });
    }
    if (unpacked !== archive.unpackedSize) {
      throw new Error("The project archive does not match its reported size.");
    }
    await requireFreeSpace(
      NodePath.dirname(archive.destination),
      BigInt(unpacked),
      "unpack the project on the destination",
    );
    // Reserve a new directory. Even an existing empty folder belongs to the user.
    await NodeFSP.mkdir(archive.destination, { mode: 0o700 });
    owned.set(archive.destination, {
      path: archive.destination,
      identity: await NodeFSP.lstat(archive.destination),
      directory: true,
    });
    const guardWrites = guardDiskWrites(
      archive.destination,
      "unpack the project on the destination",
    );
    for (const { directory, target, mode, entry } of entries.values()) {
      signal.throwIfAborted();
      const parent = NodePath.dirname(target);
      const parentEntry = owned.get(parent);
      const current = await NodeFSP.lstat(parent);
      if (
        !parentEntry?.directory ||
        !current.isDirectory() ||
        !sameEntry(parentEntry.identity, current) ||
        (await NodeFSP.realpath(parent)) !== parent
      ) {
        throw new Error("The destination folder changed during the project copy.");
      }
      if (directory) {
        await NodeFSP.mkdir(target, { mode: 0o700 });
        owned.set(target, { path: target, identity: await NodeFSP.lstat(target), directory: true });
      } else {
        const file = await NodeFSP.open(target, "wx", 0o600 | (mode & 0o111));
        try {
          const stream = await zip.openReadStreamPromise(entry);
          for await (const bytes of guardWrites(stream)) {
            await file.writeFile(bytes, { signal });
          }
          const modified = entry.getLastModDate();
          await file.utimes(modified, modified);
        } finally {
          try {
            owned.set(target, { path: target, identity: await file.stat(), directory: false });
          } finally {
            await file.close();
          }
        }
      }
    }
  } catch (error) {
    await removeOwnedEntries(owned);
    if (
      owned.size === 0 &&
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "EEXIST"
    ) {
      throw new Error("The destination folder already exists. Choose a new folder.", {
        cause: error,
      });
    }
    throw error;
  } finally {
    zip.close();
  }
}

/** One authenticated RPC connection owns its archives. Closing it retires its staged files. */
export function makeProjectFolderCopy() {
  let outgoing: Archive | undefined;
  let incoming: Incoming | undefined;
  let active: { id: string; controller: AbortController; promise: Promise<unknown> } | undefined;

  const run = <A>(id: string, operation: (signal: AbortSignal) => Promise<A>) =>
    Effect.tryPromise({
      try: (signal) => {
        if (active)
          throw new Error("A project copy operation is already running on this connection.");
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
        new ProjectFolderCopyError({
          message: error instanceof Error ? error.message : "Could not copy the project folder.",
        }),
    });

  async function clear(direction: "outgoing" | "incoming", id?: string) {
    const archive = direction === "outgoing" ? outgoing : incoming;
    if (!archive || (id && archive.id !== id)) return;
    await discardArchive(archive);
    if (direction === "outgoing") outgoing = undefined;
    else incoming = undefined;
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
        if (outgoing) throw new Error("Another project copy is already active on this connection.");
        const archive = await reserveArchive(id, 0);
        outgoing = archive;
        try {
          const prepared = await packFolder(root, archivePath(archive), signal);
          archive.size = prepared.size;
          return { _tag: "prepared", ...prepared } as const;
        } catch (error) {
          await clear("outgoing", id);
          throw error;
        }
      }),
    read: (id: string, offset: number) =>
      run(id, async () => {
        const archive = requireArchive(outgoing, id);
        if (offset >= archive.size) throw new Error("Invalid project copy offset.");
        const bytes = Buffer.alloc(
          Math.min(PROJECT_FOLDER_COPY_CHUNK_BYTES, archive.size - offset),
        );
        const file = await NodeFSP.open(archivePath(archive), "r");
        try {
          const { bytesRead } = await file.read(bytes, 0, bytes.length, offset);
          if (bytesRead !== bytes.length) throw new Error("The project archive is incomplete.");
          return { _tag: "chunk", bytes } as const;
        } finally {
          await file.close();
        }
      }),
    begin: (id: string, destination: string, size: number, unpackedSize: number) =>
      run(id, async () => {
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
        const archive = await reserveArchive(id, size);
        incoming = { ...archive, destination: resolved, unpackedSize, received: 0 };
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
          offset !== archive.received ||
          bytes.length === 0 ||
          offset + bytes.length > archive.size
        ) {
          throw new Error("The project copy received an invalid chunk.");
        }
        if (offset % DISK_CHECK_INTERVAL < bytes.length) {
          await requireFreeSpace(
            archive.directory,
            BigInt(bytes.length),
            "stage the project archive on the destination",
          );
        }
        await NodeFSP.appendFile(archivePath(archive), bytes);
        archive.received += bytes.length;
        return { _tag: "accepted" } as const;
      }),
    finish: (id: string) =>
      run(id, async (signal) => {
        const archive = requireArchive(incoming, id);
        if (archive.received !== archive.size) throw new Error("The project copy is incomplete.");
        try {
          await unpackFolder(archive, signal);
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
