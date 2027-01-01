// oxlint-disable effecttsgo/node-builtin-import -- synchronous digest checks inside node:sqlite callbacks.
import type * as NodeCrypto from "node:crypto";
import type * as NodeSqlite from "node:sqlite";
import type * as NodeZlib from "node:zlib";

export const HISTORY_FRAME_BYTES = 64 * 1024;

// Self-contained so the inline SQLite workers and synchronous fallback use the same decoder.
// v1 consists of a version byte, big-endian length, SHA-256 of the original bytes, then one Zstandard frame.
// Never size an allocation from a value stored in the database.
export function installHistoryReader(
  db: NodeSqlite.DatabaseSync,
  zlib: typeof NodeZlib,
  crypto: typeof NodeCrypto,
  frameBytes: number,
) {
  const readHeader = (data: NodeSqlite.SQLOutputValue) => {
    if (!(data instanceof Uint8Array) || data[0] !== 1 || data.byteLength < 38)
      throw new Error("Invalid packed history header");
    const size = new DataView(data.buffer, data.byteOffset).getUint32(1);
    if (!size || size > 4 * 1024 * 1024) throw new Error("Invalid packed history length");
    return { data, size };
  };
  db.function(
    "scient_unpacked_size_v1",
    { deterministic: true },
    (prefix) => readHeader(prefix).size,
  );
  const unpack = (value: NodeSqlite.SQLOutputValue) => {
    const { data, size } = readHeader(value);
    const raw = zlib.zstdDecompressSync(data.subarray(37), {
      maxOutputLength: size,
      params: { [zlib.constants.ZSTD_d_windowLogMax]: 22 },
    });
    if (
      raw.length !== size ||
      !crypto.createHash("sha256").update(raw).digest().equals(data.subarray(5, 37))
    )
      throw new Error("Packed history checksum mismatch");
    return raw;
  };
  db.function("scient_sha256_v1", { deterministic: true }, (data) => {
    if (!(data instanceof Uint8Array)) throw new Error("Expected history bytes");
    return crypto.createHash("sha256").update(data).digest();
  });
  db.function("scient_unpack_v1", { deterministic: true }, unpack);
  // A recovery scan must continue to the next owner. Normal reads still throw.
  db.function("scient_probe_v1", { deterministic: true }, (data) => {
    try {
      return unpack(data);
    } catch {
      return null;
    }
  });
  // Only handoffs can contain v2. The digest covers the ordered length-prefixed
  // records, including every v1 digest. Check it before decoding any frame.
  const unpackHandoff = (data: NodeSqlite.SQLOutputValue) => {
    if (!(data instanceof Uint8Array) || data[0] !== 2) return unpack(data);
    if (data.length < 37) throw new Error("Invalid handoff header");
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const size = view.getUint32(1);
    if (size <= 4 * 1024 * 1024 || size > 8 * 1024 * 1024 || data.length >= size)
      throw new Error("Invalid handoff length");
    if (
      !crypto.createHash("sha256").update(data.subarray(37)).digest().equals(data.subarray(5, 37))
    )
      throw new Error("Handoff checksum mismatch");
    const parts: Buffer[] = [];
    let pos = 37;
    for (let offset = 0; offset < size; offset += frameBytes) {
      if (pos + 4 > data.length) throw new Error("Missing handoff frame");
      const length = view.getUint32(pos);
      pos += 4;
      if (
        length < 38 ||
        length > 2 * frameBytes ||
        pos + length > data.length ||
        view.getUint32(pos + 1) !== Math.min(frameBytes, size - offset)
      )
        throw new Error("Invalid handoff frame length");
      parts.push(unpack(data.subarray(pos, pos + length)));
      pos += length;
    }
    if (pos !== data.length) throw new Error("Trailing handoff data");
    return Buffer.concat(parts);
  };
  db.function("scient_unpack_handoff_v2", { deterministic: true }, unpackHandoff);
  db.function("scient_probe_handoff_v2", { deterministic: true }, (data) => {
    try {
      return unpackHandoff(data);
    } catch {
      return null;
    }
  });
  const frame = (
    data: NodeSqlite.SQLOutputValue,
    hash: NodeSqlite.SQLOutputValue,
    offset: NodeSqlite.SQLOutputValue,
    bytes: NodeSqlite.SQLOutputValue,
  ) => {
    const raw = unpack(data);
    if (
      !(hash instanceof Uint8Array) ||
      hash.byteLength !== 32 ||
      typeof offset !== "number" ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset % frameBytes !== 0 ||
      typeof bytes !== "number" ||
      !Number.isSafeInteger(bytes) ||
      bytes > 134217728 ||
      offset >= bytes ||
      raw.length !== 36 + Math.min(frameBytes, bytes - offset) ||
      !raw.subarray(0, 32).equals(hash) ||
      raw.readUInt32BE(32) !== offset
    )
      throw new Error("Invalid history frame position");
    return raw.subarray(36);
  };
  db.function("scient_frame_v1", { deterministic: true }, frame);
  db.function("scient_probe_frame_v1", { deterministic: true }, (data, hash, offset, bytes) => {
    try {
      return frame(data, hash, offset, bytes);
    } catch {
      return null;
    }
  });
  db.function("scient_checked_body_v1", { deterministic: true }, (data, hash) => {
    if (
      !(data instanceof Uint8Array) ||
      !(hash instanceof Uint8Array) ||
      !crypto.createHash("sha256").update(data).digest().equals(hash)
    )
      throw new Error("Incomplete shared history body");
    return data;
  });
}
