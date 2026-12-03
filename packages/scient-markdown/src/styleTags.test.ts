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

  it("finds no pair when the close is missing", () => {
    expect(readMarkdownStyleTagPair("<u>unclosed", 0)).toBeNull();
  });

  it.each([
    "<u>a `b` c</u>",
    "<u>a <!-- b --> c</u>",
    "<u>a \\</u> b</u>",
    "<u>a \\\\`</u>` b</u>",
    '<u>a <b title="</u>">t</b> c</u>',
    '<span style="font-size:14pt">a <b title="</span>">t</b> c</span>',
    "<u>x <a title='>' b='</u>'> y</u>",
    '<u>x <a title=">" b="</u>"> y</u>',
    "<u>a <u>b</u> c</u>",
    "<sup>a<sub>b</sub>c</sup>",
    "<sub>a<sup>b</sup>c</sub>",
    "<u>a *b</u> c*",
    "<u>a **b</u> c**",
    "<u>a ~~b</u> c~~",
    "<u>a _b</u> c_",
    "<u>[a](b</u>)",
    "<u>[a</u>](b)",
  ])("reports a pair the editor leaves as source: %s", (src) => {
    expect(readMarkdownStyleTagPair(src, 0)).toBe("unsupported");
  });

  it.each([
    "<u>p \\< 0.05</u>",
    "<u>use the \\` key</u>",
    "<u>a \\\\</u>",
    "<u>a \\<b</u>",
    "<u>a <b>t</b> c</u>",
  ])("reads escaped characters that hide no tag: %s", (src) => {
    expect(readMarkdownStyleTagPair(src, 0)).toMatchObject({
      mark: "underline",
      end: src.length,
    });
  });

  it.each([
    "<u>a *b* c</u>",
    "<u>a ~~b~~ c</u>",
    "<u>a ***b*** c **d**</u>",
    "<u>snake_case</u>",
    "<u>2\\*3</u>",
    "<u>$a*b$</u>",
    "<u>[a](b)</u>",
  ])("reads Markdown syntax closed inside the tags: %s", (src) => {
    expect(readMarkdownStyleTagPair(src, 0)).toMatchObject({ mark: "underline" });
  });

  it("lets marks that do not exclude each other nest", () => {
    expect(readMarkdownStyleTagPair("<u>a <sub>b</sub></u>", 0)).toMatchObject({
      mark: "underline",
    });
    expect(
      readMarkdownStyleTagPair(
        '<span style="font-variant:small-caps">a <span style="font-size:14pt">b</span></span>',
        0,
      ),
    ).toMatchObject({ mark: "small_caps" });
  });
});
