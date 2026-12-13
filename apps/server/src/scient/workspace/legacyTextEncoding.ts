/** Windows-1252 characters for bytes 0x80–0x9F; 0 marks a byte the encoding leaves undefined. */
const WINDOWS_1252_HIGH = [
  0x20ac, 0, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152,
  0, 0x017d, 0, 0, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161,
  0x203a, 0x0153, 0, 0x017e, 0x0178,
];

/**
 * Text in Windows-1252, the usual encoding of "Latin-1" files, or null when the bytes do not
 * look like text in it: a control character other than tab, line feed, form feed or carriage
 * return, or a byte the encoding leaves undefined. The same on every platform, without ICU.
 * Saving the result back as UTF-8 would change the file's bytes, so callers show it read-only.
 */
export function decodeWindows1252Text(bytes: Uint8Array): string | null {
  const characters: string[] = [];
  for (const byte of bytes) {
    if (
      (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0c && byte !== 0x0d) ||
      byte === 0x7f
    )
      return null;
    const code = byte >= 0x80 && byte < 0xa0 ? WINDOWS_1252_HIGH[byte - 0x80]! : byte;
    if (code === 0) return null;
    characters.push(String.fromCharCode(code));
  }
  return characters.join("");
}
