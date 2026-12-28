// oxlint-disable effecttsgo/node-builtin-import -- electron-builder's hook streams raw ZIP segments with Node's zlib.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeStreamPromises from "node:stream/promises";
import * as NodeZlib from "node:zlib";
import { getRawHeader, type DirectoryRecord } from "@electron/asar";
import * as Effect from "effect/Effect";

const largeFile = 256 * 1024;
const zip64Marker = 0xffff_ffff;
const endRecordSize = 22;

interface MacArtifact {
  readonly file: string;
  readonly isWriteUpdateInfo?: boolean;
  readonly target: { readonly name: string } | null;
  readonly packager: {
    readonly platform: { readonly buildConfigurationKey: string };
    readonly appInfo: { readonly productFilename: string };
  };
  updateInfo?: { readonly size: number; readonly sha512: string };
}

async function readAt(file: NodeFSP.FileHandle, position: number, length: number) {
  const bytes = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const { bytesRead } = await file.read(bytes, offset, length - offset, position + offset);
    if (bytesRead === 0) throw new Error("Truncated Mac update ZIP");
    offset += bytesRead;
  }
  return bytes;
}

// Extra fields are length-prefixed. A ZIP64 field can carry its own sizes and offsets,
// which the classic header rewrites below would leave stale.
function hasClassicExtras(bytes: Buffer) {
  let at = 0;
  while (at < bytes.length) {
    if (at + 4 > bytes.length || bytes.readUInt16LE(at) === 0x0001) return false;
    at += 4 + bytes.readUInt16LE(at + 2);
  }
  return at === bytes.length;
}

// Only handle the single-disk, classic ZIP layout produced by 7-Zip. Keep every original
// record (including Unix attributes, symlinks, extra fields and timestamps) byte for byte
// except the ASAR compressed sizes and offsets that move when its stream changes length.
async function readLayout(file: NodeFSP.FileHandle, member: Buffer) {
  const { size } = await file.stat();
  if (size < endRecordSize || size >= zip64Marker) return;
  const end = await readAt(file, size - endRecordSize, endRecordSize);
  const count = end.readUInt16LE(10);
  const length = end.readUInt32LE(12);
  const start = end.readUInt32LE(16);
  if (
    end.readUInt32LE() !== 0x06054b50 ||
    end.readUInt32LE(4) !== 0 ||
    count === 0xffff ||
    count !== end.readUInt16LE(8) ||
    end.readUInt16LE(20) !== 0 ||
    start + length + endRecordSize !== size ||
    length > 64 * 1024 * 1024
  )
    return;

  const directory = await readAt(file, start, length);
  const records: Buffer[] = [];
  let entry: Buffer | undefined;
  let cursor = 0;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > length || directory.readUInt32LE(cursor) !== 0x02014b50) return;
    const nameLength = directory.readUInt16LE(cursor + 28);
    const extra = directory.readUInt16LE(cursor + 30);
    const comment = directory.readUInt16LE(cursor + 32);
    const next = cursor + 46 + nameLength + extra + comment;
    const record = directory.subarray(cursor, next);
    // 7-Zip sets the high byte to 3 (Unix); the low byte is the required ZIP version.
    if (
      next > length ||
      record.readUInt8(6) >= 45 ||
      record.readUInt16LE(34) !== 0 ||
      record.readUInt32LE(42) >= start ||
      (extra !== 0 && !hasClassicExtras(record.subarray(46 + nameLength, 46 + nameLength + extra)))
    )
      return;
    if (record.subarray(46, 46 + nameLength).equals(member)) {
      if (entry) return;
      entry = record;
    }
    records.push(record);
    cursor = next;
  }
  if (!entry || cursor !== length) return;
  const localOffset = entry.readUInt32LE(42);
  const crc = entry.readUInt32LE(16);
  const packed = entry.readUInt32LE(20);
  const unpacked = entry.readUInt32LE(24);
  // Method 8 only. Reject encryption, data descriptors and flags other than UTF-8 and level.
  if (
    entry.readUInt16LE(10) !== 8 ||
    (entry.readUInt16LE(8) & ~0x806) !== 0 ||
    unpacked < largeFile ||
    unpacked >= 4_000_000_000 ||
    packed === 0
  )
    return;
  const local = await readAt(file, localOffset, 30 + member.length);
  const extraLength = local.readUInt16LE(28);
  const data = localOffset + local.length + extraLength;
  if (
    local.readUInt32LE() !== 0x04034b50 ||
    local.readUInt8(4) >= 45 ||
    !local.subarray(6, 26).equals(entry.subarray(8, 28)) ||
    local.readUInt16LE(26) !== member.length ||
    !local.subarray(30).equals(member) ||
    data + packed > start ||
    (extraLength !== 0 && !hasClassicExtras(await readAt(file, data - extraLength, extraLength)))
  )
    return;

  const relocate = (compressedSize: number) => {
    const delta = compressedSize - packed;
    if (size + delta >= zip64Marker) return false;
    for (const record of records) {
      const offset = record.readUInt32LE(42);
      if (offset >= data + packed) record.writeUInt32LE(offset + delta, 42);
      else if (offset >= localOffset && record !== entry) return false;
    }
    local.writeUInt32LE(compressedSize, 18);
    entry.writeUInt32LE(compressedSize, 20);
    end.writeUInt32LE(start + delta, 16);
    return true;
  };
  return { localOffset, local, data, packed, unpacked, crc, start, directory, end, relocate };
}

async function compressionBoundaries(path: string, size: number) {
  const file = await NodeFSP.open(path, "r");
  try {
    // Bound the allocation getRawHeader makes from the ASAR's Pickle size prefix.
    const prefix = await readAt(file, 0, 8);
    const limit = Math.min(size - 8, 64 * 1024 * 1024);
    if (prefix.readUInt32LE() !== 4 || prefix.readUInt32LE(4) > limit) return;
  } finally {
    await file.close();
  }
  let header;
  try {
    header = getRawHeader(path);
  } catch (error) {
    if (error instanceof Error && "syscall" in error) throw error;
    return; // Opaque ASAR; leave the builder's original ZIP and map alone.
  }
  const base = 8 + header.headerSize;
  const cuts = new Set([base, size]);
  let found = false;
  function collect(directory: DirectoryRecord): boolean {
    for (const file of Object.values(directory.files)) {
      if ("files" in file) {
        if (!collect(file)) return false;
      } else if (!file.unpacked && "offset" in file) {
        const start = base + Number(file.offset);
        const end = start + file.size;
        if (
          !Number.isSafeInteger(start) ||
          !Number.isSafeInteger(end) ||
          start < base ||
          end > size
        )
          return false;
        if (file.size >= largeFile) {
          cuts.add(start);
          cuts.add(end);
          found = true;
        }
      }
    }
    return true;
  }
  if (collect(header.header) && found) return [...cuts].sort((a, b) => a - b);
}

async function rewriteZip(source: string, member: Buffer, staged: string, asar: string) {
  const file = await NodeFSP.open(source, "r");
  const layout = await readLayout(file, member).finally(() => file.close());
  if (!layout) return false;
  const { data, packed, unpacked, start } = layout;
  const range = (from: number, to: number) =>
    NodeFS.createReadStream(source, { start: from, end: to - 1 });
  // Read the actual archived bytes, not a second copy selected by architecture or name.
  let size = 0;
  let crc = 0;
  await NodeStreamPromises.pipeline(
    range(data, data + packed),
    NodeZlib.createInflateRaw(),
    async function* (chunks) {
      for await (const chunk of chunks) {
        size += chunk.length;
        if (size > unpacked) throw new Error("Oversized app.asar in Mac update ZIP");
        crc = NodeZlib.crc32(chunk, crc);
        yield chunk;
      }
    },
    NodeFS.createWriteStream(asar, { flags: "wx" }),
  );
  if (size !== unpacked || crc !== layout.crc)
    throw new Error("Invalid app.asar in Mac update ZIP");
  const cuts = await compressionBoundaries(asar, size);
  if (!cuts) return false;

  let compressedSize = 0;
  const records = async function* () {
    yield* range(0, data);
    let from = 0;
    for (const to of cuts) {
      // Full flush leaves a byte-aligned block with BFINAL clear. Independent regions
      // concatenate into one standard DEFLATE stream; only its last block is final.
      const finishFlush =
        to === size ? NodeZlib.constants.Z_FINISH : NodeZlib.constants.Z_FULL_FLUSH;
      const input = NodeFS.createReadStream(asar, { start: from, end: to - 1 });
      const deflate = NodeZlib.createDeflateRaw({ level: 6, finishFlush });
      for await (const chunk of input.compose(deflate)) {
        compressedSize += chunk.length;
        yield chunk;
      }
      if (input.bytesRead !== to - from) throw new Error("Truncated app.asar while compressing");
      from = to;
    }
    if (data + packed < start) yield* range(data + packed, start);
  };
  const output = NodeFS.createWriteStream(staged, { flags: "wx" });
  await NodeStreamPromises.pipeline(records(), output);
  if (output.bytesWritten !== start + compressedSize - packed)
    throw new Error("Incomplete Mac update ZIP");
  if (!layout.relocate(compressedSize)) return false;
  await NodeStreamPromises.pipeline(
    [layout.local],
    NodeFS.createWriteStream(staged, { flags: "r+", start: layout.localOffset }),
  );
  await NodeFSP.appendFile(staged, Buffer.concat([layout.directory, layout.end]));
  return true;
}

// Requires electron-builder --publish never: the original blockmap event has already fired.
// Scient publishes from disk later. The ZIP event is still mutable, so PublishManager
// will use its updated size and SHA-512 for both YAML representations.
export default async function artifactBuildCompleted(event: MacArtifact): Promise<void> {
  if (
    !event.isWriteUpdateInfo ||
    event.target?.name !== "zip" ||
    event.packager.platform.buildConfigurationKey !== "mac" ||
    !event.file.endsWith(".zip")
  )
    return;
  const source = event.file;
  const member = Buffer.from(
    `${event.packager.appInfo.productFilename}.app/Contents/Resources/app.asar`,
  );
  const temp = await NodeFSP.mkdtemp(NodePath.join(NodePath.dirname(source), ".mac-update-zip-"));
  try {
    const staged = NodePath.join(temp, "update.zip");
    if (!(await rewriteZip(source, member, staged, NodePath.join(temp, "app.asar")))) {
      await Effect.runPromise(
        Effect.logWarning(
          "Mac update ZIP unchanged: unsupported ZIP/ASAR layout or no large packed entries.",
        ),
      );
      return;
    }
    const originalSize = (await NodeFSP.stat(source)).size;
    const desktop = NodeModule.createRequire(
      new URL("../../apps/desktop/package.json", import.meta.url),
    );
    const builder = NodeModule.createRequire(desktop.resolve("electron-builder"));
    const { buildBlockMap } = builder("app-builder-lib/out/targets/blockmap/blockmap.js") as {
      buildBlockMap(
        file: string,
        format: "gzip",
        map: string,
      ): Promise<NonNullable<MacArtifact["updateInfo"]>>;
    };
    const info = await buildBlockMap(staged, "gzip", `${staged}.blockmap`);
    const oldMap = NodePath.join(temp, "original.blockmap");
    await NodeFSP.link(`${source}.blockmap`, oldMap);
    await NodeFSP.rename(`${staged}.blockmap`, `${source}.blockmap`);
    try {
      await NodeFSP.rename(staged, source);
    } catch (error) {
      await NodeFSP.rename(oldMap, `${source}.blockmap`);
      throw error;
    }
    event.updateInfo = info;
    await Effect.runPromise(
      Effect.logInfo(`Mac update ZIP recompressed: ${originalSize} → ${info.size} bytes.`),
    );
  } finally {
    await NodeFSP.rm(temp, { force: true, recursive: true });
  }
}
