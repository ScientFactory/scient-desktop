import { sha256 } from "@noble/hashes/sha2";

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Hashes off the main thread where Web Crypto exists; plain-HTTP origins fall back to noble. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  if (typeof crypto !== "undefined" && crypto.subtle) {
    const buffer =
      bytes.buffer instanceof ArrayBuffer &&
      bytes.byteOffset === 0 &&
      bytes.byteLength === bytes.buffer.byteLength
        ? bytes.buffer
        : bytes.slice().buffer;
    return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", buffer)));
  }
  return hex(sha256(bytes));
}
