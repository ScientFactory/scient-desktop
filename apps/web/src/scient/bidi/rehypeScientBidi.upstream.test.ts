import { describe, expect, it } from "vite-plus/test";

import { rehypeScientBidi } from "./rehypeScientBidi";

const text = (value: string) => ({ type: "text", value });
const element = (
  tagName: string,
  children: object[],
  properties: Record<string, unknown> = {},
) => ({
  type: "element",
  tagName,
  properties,
  children,
});

function directed(...blocks: ReturnType<typeof element>[]) {
  rehypeScientBidi({ direction: "ltr", requestedDirection: "auto" })({
    type: "root",
    children: blocks,
  });
  return blocks;
}

describe("rehypeScientBidi upstream assertion conservation", () => {
  it("keeps raw HTML list items apart when counting words", () => {
    const [list] = directed(
      element("ul", [element("li", [text("مرحبا")]), element("li", [text("hello world")])]),
    );
    expect(list!.properties.dir).toBe("ltr");
  });

  it("leaves code blocks to their own left-to-right frame", () => {
    const code = element("code", [text("// احسب المجموع هنا")]);
    const [pre] = directed(element("pre", [code]));
    expect(pre!.properties.dir).toBeUndefined();
    expect(code.properties.dir).toBeUndefined();
  });

  it("keeps authored ltr/rtl dir and replaces other dir values with detected direction", () => {
    const cases = [
      ["rtl", "Hello world", "rtl"],
      ["ltr", "مرحبا بالعالم", "ltr"],
      ["RTL", "Hello world", "RTL"],
      ["auto", "مرحبا بالعالم", "rtl"],
      [" rtl", "مرحبا بالعالم", "rtl"],
    ] as const;
    for (const [authored, sample, expected] of cases) {
      const [block] = directed(element("p", [text(sample)], { dir: authored }));
      expect(block!.properties.dir, `dir=${JSON.stringify(authored)}`).toBe(expected);
    }
  });

  it("keeps prose direction separate from inline math", () => {
    const math = (letter: string) =>
      element("span", [text(`${letter}_{max} + ${letter}_{min}`)], {
        dir: "ltr",
        dataMarkdownMath: "inline",
      });
    const [paragraph, list] = directed(
      element("p", [text("المتغيرات "), math("a"), text("، "), math("b"), text("، "), math("c")]),
      element("ul", [
        element("li", [text("المتغيرات: "), math("a"), text("، "), math("b")]),
        element("li", [text("القيم: "), math("x"), text("، "), math("y")]),
      ]),
    );
    expect(paragraph!.properties.dir).toBe("rtl");
    expect(list!.properties.dir).toBe("rtl");
  });

  it("gives a block whose letters are all in inline math the formula's direction", () => {
    // Scient's KaTeX source code and Words' own math, in a right-to-left message.
    const katex = (source: string) =>
      element("code", [text(source)], { className: ["language-math", "math-inline"] });
    const words = (source: string) =>
      element("span", [text(source)], { dir: "ltr", dataMarkdownMath: "inline" });
    const blocks = [
      element("p", [text("10 - "), katex("x"), text(" = 7?")]),
      element("p", [text("١٠ - "), words("𝑥"), text(" = ٧؟")]),
      element("ul", [element("li", [katex("a")]), element("li", [katex("b")])]),
      element("p", [text("המשתנה "), katex("x"), text(" גדול מ־7")]),
      element("p", [text("١٢٣")]),
    ];
    rehypeScientBidi({ direction: "rtl", requestedDirection: "auto" })({
      type: "root",
      children: blocks,
    });
    expect(blocks.map((block) => block.properties.dir)).toEqual([
      "ltr",
      "ltr",
      "ltr",
      "rtl",
      "rtl",
    ]);
  });
});
