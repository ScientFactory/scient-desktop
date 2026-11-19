import { describe, expect, it } from "vite-plus/test";
import {
  markdownStyleTagOfOpen,
  markdownStyleTagOfStyle,
  readMarkdownStyleTagPair,
} from "./styleTags.ts";

describe("markdown style tags", () => {
  it("read only the exact opening forms", () => {
    expect(markdownStyleTagOfOpen("<u>")).toBe("underline");
    expect(markdownStyleTagOfOpen("<sub>")).toBe("subscript");
    expect(markdownStyleTagOfOpen("<sup>")).toBe("superscript");
    expect(markdownStyleTagOfOpen('<span style="font-variant:small-caps">')).toBe("small_caps");
    for (const other of [
      "<U>",
      "<u >",
      '<u class="a">',
      "<ins>",
      '<span style="font-variant: small-caps">',
    ])
      expect(markdownStyleTagOfOpen(other)).toBeNull();
  });

  it("read small caps from its style value only", () => {
    expect(markdownStyleTagOfStyle("font-variant:small-caps")).toBe("small_caps");
    expect(markdownStyleTagOfStyle("font-variant:all-small-caps")).toBeNull();
  });
});

describe("readMarkdownStyleTagPair", () => {
  it("pairs a recognised tag with its close and reports the offsets", () => {
    const src = "a <u>b <sup>c</sup></u> d";
    expect(readMarkdownStyleTagPair(src, 2)).toEqual({
      mark: "underline",
      open: "<u>",
      contentStart: 5,
      contentEnd: 19,
      end: 23,
    });
  });

  it.each([
    "<u>a `b` c</u>",
    "<u>a <!-- b --> c</u>",
    "<u>a \\</u> b</u>",
    "<u>a <u>b</u> c</u>",
    "<sup>a<sub>b</sub>c</sup>",
    "<sub>a<sup>b</sup>c</sub>",
    "<u>unclosed",
  ])("refuses what the editor leaves as source: %s", (src) => {
    expect(readMarkdownStyleTagPair(src, 0)).toBeNull();
  });

  it("lets marks that do not exclude each other nest", () => {
    expect(readMarkdownStyleTagPair("<u>a <sub>b</sub></u>", 0)?.mark).toBe("underline");
    expect(
      readMarkdownStyleTagPair(
        '<span style="font-variant:small-caps">a <span style="font-size:14pt">b</span></span>',
        0,
      )?.mark,
    ).toBe("small_caps");
  });
});
