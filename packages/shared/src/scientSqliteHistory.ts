// @effect-diagnostics nodeBuiltinImport:off -- synchronous digest checks inside node:sqlite callbacks.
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
  const unpack = (data: NodeSqlite.SQLOutputValue) => {
    if (!(data instanceof Uint8Array) || data[0] !== 1 || data.byteLength < 38)
      throw new Error("Invalid packed history header");
    const size = new DataView(data.buffer, data.byteOffset).getUint32(1);
    if (!size || size > 4 * 1024 * 1024) throw new Error("Invalid packed history length");
    const raw = zlib.zstdDecompressSync(data.subarray(37), { maxOutputLength: size });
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
  db.function("scient_frame_v1", { deterministic: true }, (data, hash, offset, bytes) => {
    const raw = unpack(data);
    if (
      !(hash instanceof Uint8Array) ||
      typeof offset !== "number" ||
      typeof bytes !== "number" ||
      raw.length !== 36 + Math.min(frameBytes, bytes - offset) ||
      !raw.subarray(0, 32).equals(hash) ||
      raw.readUInt32BE(32) !== offset
    )
      throw new Error("Invalid history frame position");
    return raw.subarray(36);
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
