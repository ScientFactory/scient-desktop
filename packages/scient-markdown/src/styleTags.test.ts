import { describe, expect, it } from "vite-plus/test";
import { createMarkdownSourceLedger } from "./sourceLedger.ts";
import { markdownHtmlTag, markdownStyleTagOfOpen, markdownStyleTagOfStyle } from "./styleTags.ts";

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

describe("markdownHtmlTag", () => {
  it("reads the whole element name, as HTML does", () => {
    expect(markdownHtmlTag("<u-widget>")).toEqual({ name: "u-widget", closing: false });
    expect(markdownHtmlTag("</U>")).toEqual({ name: "u", closing: true });
    expect(markdownHtmlTag('<span style="x">')).toEqual({ name: "span", closing: false });
    expect(markdownHtmlTag("<!-- u -->")).toBeNull();
  });
});

describe("style tag pairs in the source ledger", () => {
  const pairs = (source: string) => createMarkdownSourceLedger(source).blocks[0]!.styleTags;

  it("lists each pair with the source it holds, in source order", () => {
    expect(pairs("a <u>b <sup>c</sup></u> d\n")).toEqual(["<u>b <sup>c</sup>", "<sup>c"]);
    expect(pairs("> a <u>b\n> c</u>\n")).toEqual(["<u>b\nc"]);
  });

  it.each(["<u>unclosed\n", "a </sub> b\n", "<u-widget>a</u-widget>\n", '<u class="a">x</u>\n'])(
    "finds no pair where no recognised tag closes: %s",
    (source) => {
      expect(pairs(source)).toEqual([]);
    },
  );

  it.each([
    ["<u>a \\</u> b</u>\n", "<u>a \\</u> b"],
    ["<u>f $\\text{</u>}y$ g</u>\n", "<u>f $\\text{</u>}y$ g"],
    ["<u>x `a` y</u> `</u>`\n", null],
    ['<span style="font-size:12pt">2*3</span>\n', '<span style="font-size:12pt">2*3'],
    ["<u>a *b* c</u>\n", "<u>a *b* c"],
    ["<u>a ***b*** c **d**</u>\n", "<u>a ***b*** c **d**"],
    ["<u>snake_case</u>\n", "<u>snake_case"],
    ["<u>[a](b)</u>\n", "<u>[a](b)"],
  ])("pairs across syntax that hides or closes inside the tags: %s", (source, pair) => {
    expect(pairs(source)).toEqual(pair === null ? "unreadable" : [pair]);
  });

  it.each([
    "*x <u>a* b *c</u> y*\n",
    "<u>a *b</u> c*\n",
    "<u>a ~~b</u> c~~\n",
    "<u>a _b</u> c_\n",
    "<u>[a</u>](b)\n",
    "<u>a `b` c</u>\n",
    "<u>a <!-- b --> c</u>\n",
    "<u>a <b>t</b> c</u>\n",
    '<u>a <b title="</u>">t</b> c</u>\n',
    "<u>b <u-widget>c</u-widget> d</u>\n",
    "<u>a <u>b</u> c</u>\n",
    "<sup>a<sub>b</sub>c</sup>\n",
    "<u>a<sub>b</u>c</sub>\n",
    "<u>x</U>\n",
  ])("reports a pair that cannot become marks as unreadable: %s", (source) => {
    expect(pairs(source)).toBe("unreadable");
  });
});
