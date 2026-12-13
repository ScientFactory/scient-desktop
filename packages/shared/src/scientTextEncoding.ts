import { createLegacyTextEncodingDetector, type LegacyTextEncoding } from "./legacyTextEncoding.ts";

export type ScientTextEncoding = LegacyTextEncoding | "windows-1252";

// Formats whose header is text; the bytes after it are never shown as text.
const BINARY_SIGNATURE =
  /^(?:%PDF-|\x89PNG|GIF8[79]a|\xFF\xD8\xFF|PK\x03\x04|RIFF|OggS|ID3|fLaC|P[1-7]\s)/;
const HEAD_BYTES = 8;
// The five bytes Windows-1252 leaves undefined.
const UNDEFINED_1252 = new Set([0x81, 0x8d, 0x8f, 0x90, 0x9d]);
// Which of 0x80-0xFF are letters in Windows-1252; null where the runtime lacks the decoder.
const LETTERS_1252 = (() => {
  try {
    const high = new TextDecoder("windows-1252").decode(
      Uint8Array.from({ length: 128 }, (_, index) => index + 0x80),
    );
    return Array.from(high, (char) => /\p{L}/u.test(char));
  } catch {
    return null;
  }
})();

const isAsciiLetter = (byte: number) => (byte | 0x20) >= 0x61 && (byte | 0x20) <= 0x7a;
const isControl = (byte: number) =>
  (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0c && byte !== 0x0d) ||
  byte === 0x7f;

/**
 * Picks how to read bytes that are not UTF-8, or null when no reading is certain. Chinese or
 * Korean needs a byte pair in the GB2312 / KS X 1001 main block; Western (Windows-1252) needs
 * prose: single accented letters inside ASCII words, never two high bytes in a row.
 */
export function createTextEncodingDetector() {
  const legacy = createLegacyTextEncodingDetector();
  let head = "";
  // Chinese and Korean evidence, read in GB18030 byte alignment across pushes.
  let lead = -1;
  let skip = 0;
  let mainBlockPairs = 0;
  // Western evidence.
  let western = LETTERS_1252 !== null;
  let previous = 0x0a;
  let letterAfterNonLetter = false;
  let asciiLetters = 0;
  let highBytes = 0;
  let accentedInWords = 0;
  return {
    push(bytes: Uint8Array) {
      legacy.push(bytes);
      for (const byte of bytes) {
        if (head.length < HEAD_BYTES) head += String.fromCharCode(byte);
        if (skip > 0) skip--;
        else if (lead >= 0) {
          if (byte >= 0x30 && byte <= 0x39) skip = 2;
          else if (lead >= 0xa1 && byte >= 0xa1 && byte <= 0xfe) mainBlockPairs++;
          lead = -1;
        } else if (byte >= 0x81 && byte <= 0xfe) lead = byte;
        if (!western) continue;
        if (byte >= 0x80) {
          if (previous >= 0x80 || UNDEFINED_1252.has(byte)) western = false;
          highBytes++;
          letterAfterNonLetter = LETTERS_1252![byte - 0x80] === true && !isAsciiLetter(previous);
          if (LETTERS_1252![byte - 0x80] && isAsciiLetter(previous)) accentedInWords++;
        } else {
          if (isControl(byte)) western = false;
          if (isAsciiLetter(byte)) {
            asciiLetters++;
            if (letterAfterNonLetter) accentedInWords++;
          }
          letterAfterNonLetter = false;
        }
        previous = byte;
      }
    },
    encoding(): ScientTextEncoding | null {
      if (BINARY_SIGNATURE.test(head)) return null;
      if (mainBlockPairs > 0) return legacy.encoding();
      return western && accentedInWords > 0 && asciiLetters >= 8 && asciiLetters >= 3 * highBytes
        ? "windows-1252"
        : null;
    },
  };
}
