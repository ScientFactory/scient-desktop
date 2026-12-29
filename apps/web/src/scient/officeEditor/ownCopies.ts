import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils";

const KEY = "scient-office-copies";

/**
 * Which copied document parts came from Scient's own editor. The editor drops citation fields
 * (`ADDIN`) from pasted content, since a web page can put anything on the clipboard. A page
 * cannot write this list, so a paste whose content is on it keeps them. Every Scient window reads
 * the same list. The editor's patch calls these.
 */
export const ownCopies = {
  own: new WeakSet<Uint8Array>(),
  pasting: false,
  list(): string[] {
    try {
      const list: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
      return Array.isArray(list) ? list.filter((item) => typeof item === "string") : [];
    } catch {
      return [];
    }
  },
  copied(fragment: string) {
    const digest = digestOf(fragment);
    try {
      localStorage.setItem(
        KEY,
        JSON.stringify([digest, ...this.list().filter((item) => item !== digest)].slice(0, 20)),
      );
    } catch {
      // Without storage the paste is treated like one from outside.
    }
  },
  read(fragment: string, bytes: Uint8Array) {
    if (this.list().includes(digestOf(fragment))) this.own.add(bytes);
  },
  paste<T>(bytes: Uint8Array, run: () => T): T {
    const before = this.pasting;
    this.pasting = this.own.has(bytes);
    try {
      return run();
    } finally {
      this.pasting = before;
    }
  },
};

const digestOf = (text: string) => bytesToHex(sha256(utf8ToBytes(text)));

(globalThis as Record<symbol, unknown>)[Symbol.for("scient.office.copies")] = ownCopies;
