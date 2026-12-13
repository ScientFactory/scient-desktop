import { describe, expect, it } from "vite-plus/test";

import { decodeFilePreviewText } from "./filePreview.ts";

const ascii = (text: string) => Array.from(new TextEncoder().encode(text));
const decode = (bytes: ReadonlyArray<number>) => decodeFilePreviewText(Uint8Array.from(bytes)).text;

describe("text that is not UTF-8", () => {
  // regression: a Windows-1252 guess on the server showed GBK and CP949 as Latin-1 mojibake.
  it("keeps the Chinese and Korean readings", () => {
    expect(decode([0xd6, 0xd0, 0xce, 0xc4])).toBe("中文");
    expect(decode([0xb9, 0xe8, 0xc1, 0xa4])).toBe("배정");
  });

  it("shows a Latin-1 chapter as Western text", () => {
    const chapter = [
      ...ascii("\\chapter{Caf"),
      0xe9,
      ...ascii("}\r\nLe caf"),
      0xe9,
      ...ascii(" est servi "),
      0x96,
      ...ascii(" na"),
      0xef,
      ...ascii("vement.\n"),
    ];
    expect(decode(chapter)).toBe("\\chapter{Café}\r\nLe café est servi – naïvement.\n");
  });

  // regression: unmarked UTF-16, a binary image after a text header and short samples were shown.
  it("shows no text when no reading is certain", () => {
    for (const bytes of [
      [0x2d, 0x4e, 0x87, 0x65], // "中文" in UTF-16 LE without a byte order mark
      [...ascii("P5\n2 1\n255\n"), 0xd6, 0xd0], // a 2x1 PGM image
      [...ascii("P5\n2 1\n255\n"), 0x61, 0xe9], // the same, with pixels that look Western
      [...ascii("Caf"), 0xe9], // too short to tell
      [...ascii("Caf"), 0xe9, 0x80, ...ascii(" au lait, merci")], // a run of high bytes
      [...ascii("Caf"), 0xe9, 0x01, ...ascii(" au lait, merci")], // a control byte
      [...ascii("Caf"), 0x81, ...ascii(" au lait, merci")], // undefined in Windows-1252
    ])
      expect(() => decode(bytes), bytes.join(" ")).toThrow("UTF-8");
  });
});
