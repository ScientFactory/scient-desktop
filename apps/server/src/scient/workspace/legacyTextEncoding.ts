/** Windows-1252 characters for bytes 0x80–0x9F; 0 marks a byte the encoding leaves undefined. */
const WINDOWS_1252_HIGH = [
  0x20ac, 0, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152,
  0, 0x017d, 0, 0, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161,
  0x203a, 0x0153, 0, 0x017e, 0x0178,
];

/** Byte order marks: UTF-8, UTF-16 LE (also the start of UTF-32 LE) and UTF-16 BE. */
const BYTE_ORDER_MARKS = [
  [0xef, 0xbb, 0xbf],
  [0xff, 0xfe],
  [0xfe, 0xff],
];

/** Leading bytes of binary formats whose first bytes are otherwise allowed here. */
const BINARY_SIGNATURES = [
  "%PDF-",
  "GIF87a",
  "GIF89a",
  "BM",
  "PK\u0003\u0004",
  "RIFF",
  "OggS",
  "ID3",
  "fLaC",
  "\u0089PNG",
  "ÿØÿ",
].map((signature) => Array.from(signature, (character) => character.charCodeAt(0)));
/** Netpbm images (PBM, PGM, PPM, PAM): "P1" to "P7", then whitespace. */
const NETPBM = /^P[1-7]\s/;

const startsWith = (bytes: Uint8Array, prefix: ReadonlyArray<number>) =>
  prefix.length <= bytes.length && prefix.every((byte, index) => bytes[index] === byte);

/** The bytes a UTF-8 character starting with `lead` takes, or 0 when it can't start one. */
const utf8Width = (lead: number) =>
  lead >= 0xc2 && lead <= 0xdf
    ? 2
    : lead >= 0xe0 && lead <= 0xef
      ? 3
      : lead >= 0xf0 && lead <= 0xf4
        ? 4
        : 0;

/** Whether a well-formed multi-byte UTF-8 character starts at `index`. */
function startsUtf8Character(bytes: Uint8Array, index: number): boolean {
  const width = utf8Width(bytes[index]!);
  if (width === 0 || index + width > bytes.length) return false;
  for (let offset = 1; offset < width; offset += 1) {
    const byte = bytes[index + offset]!;
    if (byte < 0x80 || byte > 0xbf) return false;
  }
  return true;
}

/**
 * Text in Windows-1252 ("Latin-1"), or null unless the bytes are plausibly that: no byte order
 * mark or binary signature, no control or undefined byte, and no well-formed UTF-8 character.
 * Callers show it read-only, since saving it as UTF-8 would change the file's bytes.
 */
export function decodeWindows1252Text(bytes: Uint8Array): string | null {
  if (BYTE_ORDER_MARKS.some((mark) => startsWith(bytes, mark))) return null;
  if (BINARY_SIGNATURES.some((signature) => startsWith(bytes, signature))) return null;
  if (NETPBM.test(String.fromCharCode(...bytes.subarray(0, 3)))) return null;
  const characters: string[] = [];
  for (let index = 0; index < bytes.length; index += 1) {
    const byte = bytes[index]!;
    if (
      (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0c && byte !== 0x0d) ||
      byte === 0x7f
    )
      return null;
    if (byte >= 0x80 && startsUtf8Character(bytes, index)) return null;
    const code = byte >= 0x80 && byte < 0xa0 ? WINDOWS_1252_HIGH[byte - 0x80]! : byte;
    if (code === 0) return null;
    characters.push(String.fromCharCode(code));
  }
  return characters.join("");
}
