// oxlint-disable effecttsgo/node-builtin-import -- The archive uses positional file handles and bounded streams.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import * as NodeStreamPromises from "node:stream/promises";
import * as NodeUtil from "node:util";
import * as NodeZlib from "node:zlib";
import * as Schema from "effect/Schema";

const CopyEntry = Schema.Union([
  Schema.TaggedStruct("directory", { path: Schema.String }),
  Schema.TaggedStruct("file", {
    path: Schema.String,
    size: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })),
    mtime: Schema.Finite,
    mode: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 0o111 })),
  }),
]);
const decodeCopyEntry = Schema.decodeUnknownSync(CopyEntry);
const textDecoder = new TextDecoder("utf-8", { fatal: true });
const MAX_HEADER_BYTES = 64 * 1024;
const FILE_BLOCK_BYTES = 256 * 1024;
const COMPRESSION_BLOCK_BYTES = 4 * 1024 ** 2;
const COMPRESSION_SAMPLE_BYTES = 32 * 1024;
const gzip = NodeUtil.promisify(NodeZlib.gzip);
const deflate = NodeUtil.promisify(NodeZlib.deflateRaw);
const ARCHIVE_MAGIC = Buffer.from("SCIENT-FOLDER-1\n");

export const DISK_CHECK_INTERVAL = 32 * 1024 ** 2;
// Leave room for the running server and unrelated writes on the same disk.
const FREE_SPACE_RESERVE = 256n * 1024n ** 2n;

export async function requireFreeSpace(directory: string, bytes: bigint, use: string) {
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
  readonly identity: Pick<NodeFS.Stats, "dev" | "ino" | "size" | "mtimeMs">;
  readonly directory: boolean;
};

function sameEntry(expected: Pick<NodeFS.Stats, "dev" | "ino">, current: NodeFS.Stats) {
  return current.dev === expected.dev && current.ino === expected.ino;
}

/** Roll back only files we created. A user may have added a file while the copy was running. */
function identityOf({ dev, ino, size, mtimeMs }: NodeFS.Stats) {
  return { dev, ino, size, mtimeMs };
}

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

function entryHeader(entry: typeof CopyEntry.Type) {
  const metadata = Buffer.from(JSON.stringify(entry));
  if (metadata.length > MAX_HEADER_BYTES) throw new Error("A project path is too long to copy.");
  const header = Buffer.allocUnsafe(4 + metadata.length);
  header.writeUInt32BE(metadata.length);
  metadata.copy(header, 4);
  return header;
}

function requireUnchangedFile(before: NodeFS.Stats, current: NodeFS.Stats, name: string) {
  if (
    !current.isFile() ||
    !sameEntry(before, current) ||
    current.size !== before.size ||
    current.mtimeMs !== before.mtimeMs ||
    current.ctimeMs !== before.ctimeMs
  )
    throw new Error(`A file changed during the copy: ${name}`);
}

async function* readSourceFile(
  absolute: string,
  name: string,
  before: NodeFS.Stats,
  signal: AbortSignal,
) {
  if ((await NodeFSP.realpath(absolute)) !== absolute) {
    throw new Error(`A file changed during the copy: ${name}`);
  }
  const file = await NodeFSP.open(
    absolute,
    NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
  );
  try {
    requireUnchangedFile(before, await file.stat(), name);
    let position = 0;
    while (position < before.size) {
      signal.throwIfAborted();
      const buffer = Buffer.allocUnsafe(Math.min(FILE_BLOCK_BYTES, before.size - position));
      const { bytesRead } = await file.read(buffer, 0, buffer.length, position);
      if (bytesRead === 0) throw new Error(`A file changed during the copy: ${name}`);
      position += bytesRead;
      yield buffer.subarray(0, bytesRead);
    }
    requireUnchangedFile(before, await file.stat(), name);
  } finally {
    await file.close();
  }
}

async function* compressArchive(stream: AsyncIterable<Buffer>) {
  const buffer = Buffer.allocUnsafe(COMPRESSION_BLOCK_BYTES);
  let filled = 0;
  async function compressBlock(length: number) {
    const block = buffer.subarray(0, length);
    if (length <= COMPRESSION_SAMPLE_BYTES) {
      return gzip(block, { level: NodeZlib.constants.Z_BEST_SPEED });
    }
    const start = Math.floor((length - COMPRESSION_SAMPLE_BYTES) / 2);
    const sample = block.subarray(start, start + COMPRESSION_SAMPLE_BYTES);
    const compressed = await deflate(sample, { level: NodeZlib.constants.Z_BEST_SPEED });
    return gzip(block, {
      level:
        compressed.length >= sample.length * 0.95
          ? NodeZlib.constants.Z_NO_COMPRESSION
          : NodeZlib.constants.Z_BEST_SPEED,
    });
  }
  // Each bounded block is a gzip member, so a single gunzip stream decodes the archive.
  for await (const chunk of stream) {
    let offset = 0;
    while (offset < chunk.length) {
      const end = Math.min(chunk.length, offset + buffer.length - filled);
      filled += chunk.copy(buffer, filled, offset, end);
      offset = end;
      if (filled === buffer.length) {
        yield await compressBlock(filled);
        filled = 0;
      }
    }
  }
  if (filled > 0) yield await compressBlock(filled);
}

export async function packFolder(rootPath: string, outputPath: string, signal: AbortSignal) {
  const root = await NodeFSP.realpath(rootPath);
  let unpackedSize = 0;
  async function* records(): AsyncGenerator<Buffer> {
    yield ARCHIVE_MAGIC;
    const pending = [""];
    while (pending.length > 0) {
      const relativeDirectory = pending.pop()!;
      const directory = NodePath.join(root, relativeDirectory);
      if ((await NodeFSP.realpath(directory)) !== directory) {
        throw new Error(`A folder changed during the copy: ${relativeDirectory}`);
      }
      for await (const entry of await NodeFSP.opendir(directory)) {
        signal.throwIfAborted();
        if (entry.name.toLowerCase() === ".git") continue;
        const relative = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
        relativeComponents(relative);
        const absolute = NodePath.join(root, ...relative.split("/"));
        const info = await NodeFSP.lstat(absolute);
        if (info.isDirectory()) {
          yield entryHeader({ _tag: "directory", path: relative });
          pending.push(relative);
        } else if (info.isFile()) {
          unpackedSize += info.size;
          if (!Number.isSafeInteger(unpackedSize)) {
            throw new Error("The project size cannot be represented by the copy protocol.");
          }
          yield entryHeader({
            _tag: "file",
            path: relative,
            size: info.size,
            mtime: info.mtimeMs,
            mode: info.mode & 0o111,
          });
          yield* readSourceFile(absolute, relative, info, signal);
        } else {
          throw new Error(`The project contains a symbolic link or special file: ${relative}`);
        }
      }
    }
    yield Buffer.alloc(4);
  }

  const hash = NodeCrypto.createHash("sha256");
  await NodeStreamPromises.pipeline(
    NodeStream.Readable.from(records(), { objectMode: false }),
    compressArchive,
    guardDiskWrites(NodePath.dirname(outputPath), "prepare the project archive on the source"),
    async function* (stream: AsyncIterable<Buffer>) {
      for await (const bytes of stream) {
        hash.update(bytes);
        yield bytes;
      }
    },
    NodeFS.createWriteStream(outputPath, { flags: "wx", mode: 0o600 }),
    { signal },
  );
  return {
    size: (await NodeFSP.stat(outputPath)).size,
    unpackedSize,
    digest: `sha256:${hash.digest("hex")}`,
  };
}

function archiveReader(stream: AsyncIterable<Buffer>) {
  const chunks = stream[Symbol.asyncIterator]();
  let remainder: Buffer<ArrayBufferLike> = Buffer.alloc(0);

  async function* take(size: number): AsyncGenerator<Buffer> {
    let left = size;
    while (left > 0) {
      if (remainder.length === 0) {
        const next = await chunks.next();
        if (next.done) throw new Error("The project archive ended unexpectedly.");
        remainder = Buffer.from(next.value.buffer, next.value.byteOffset, next.value.byteLength);
      }
      const bytes = remainder.subarray(0, left);
      remainder = remainder.subarray(bytes.length);
      left -= bytes.length;
      yield bytes;
    }
  }

  return {
    take,
    read: async (size: number) => {
      const output = Buffer.allocUnsafe(size);
      let offset = 0;
      for await (const bytes of take(size)) offset += bytes.copy(output, offset);
      return output;
    },
    finished: async () => remainder.length === 0 && (await chunks.next()).done === true,
  };
}

export async function unpackFolder(
  archive: { path: string; destination: string; unpackedSize: number },
  signal: AbortSignal,
) {
  const source = NodeFS.createReadStream(archive.path, { signal });
  const decode = NodeZlib.createGunzip({ chunkSize: FILE_BLOCK_BYTES });
  const transfer = NodeStreamPromises.pipeline(source, decode, { signal });
  void transfer.catch(() => {});
  const reader = archiveReader(decode);
  const owned = new Map<string, OwnedEntry>();
  try {
    if (!(await reader.read(ARCHIVE_MAGIC.length)).equals(ARCHIVE_MAGIC)) {
      throw new Error("The project archive has an unknown format.");
    }
    await requireFreeSpace(
      NodePath.dirname(archive.destination),
      BigInt(archive.unpackedSize),
      "unpack the project on the destination",
    );
    await NodeFSP.mkdir(archive.destination, { mode: 0o700 });
    owned.set(archive.destination, {
      path: archive.destination,
      identity: identityOf(await NodeFSP.lstat(archive.destination)),
      directory: true,
    });
    let unpacked = 0;
    let entries = 0;
    const guardWrites = guardDiskWrites(
      archive.destination,
      "unpack the project on the destination",
    );
    for (;;) {
      signal.throwIfAborted();
      const headerLength = (await reader.read(4)).readUInt32BE();
      if (headerLength === 0) break;
      if (headerLength > MAX_HEADER_BYTES)
        throw new Error("The project archive contains invalid metadata.");
      const entry = decodeCopyEntry(
        JSON.parse(textDecoder.decode(await reader.read(headerLength))),
      );
      const target = NodePath.join(archive.destination, ...relativeComponents(entry.path));
      if (++entries % 512 === 0) {
        await requireFreeSpace(archive.destination, 0n, "unpack the project on the destination");
      }
      const parent = NodePath.dirname(target);
      const parentEntry = owned.get(parent);
      const current = await NodeFSP.lstat(parent);
      if (
        !parentEntry?.directory ||
        !current.isDirectory() ||
        !sameEntry(parentEntry.identity, current) ||
        (await NodeFSP.realpath(parent)) !== parent
      )
        throw new Error("The destination folder changed during the project copy.");
      if (entry._tag === "directory") {
        await NodeFSP.mkdir(target, { mode: 0o700 });
        owned.set(target, {
          path: target,
          identity: identityOf(await NodeFSP.lstat(target)),
          directory: true,
        });
        continue;
      }
      if (entry.size > archive.unpackedSize - unpacked) {
        throw new Error("The project archive does not match its reported size.");
      }
      const file = await NodeFSP.open(target, "wx", 0o600 | entry.mode);
      try {
        for await (const bytes of guardWrites(reader.take(entry.size))) {
          await file.writeFile(bytes, { signal });
        }
        const modified = entry.mtime / 1_000;
        await file.utimes(modified, modified);
      } finally {
        try {
          owned.set(target, {
            path: target,
            identity: identityOf(await file.stat()),
            directory: false,
          });
        } finally {
          await file.close();
        }
      }
      unpacked += entry.size;
    }
    if (unpacked !== archive.unpackedSize || !(await reader.finished())) {
      throw new Error("The project archive does not match its reported size.");
    }
    await transfer;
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
    decode.destroy();
    await transfer.catch(() => {});
  }
}
