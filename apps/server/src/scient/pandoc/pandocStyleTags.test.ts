/**
 * The Markdown style tags in Word export, on a hand-built Pandoc tree (no Pandoc needed).
 */
import { describe, expect, it } from "vite-plus/test";

import { str, type PandocNode } from "./pandocAst.ts";
import { applyStyleTags } from "./pandocStyleTags.ts";

const raw = (html: string): PandocNode => ({ t: "RawInline", c: ["html", html] });
const paragraph = (inlines: Array<PandocNode>) => [{ t: "Para", c: inlines }];

describe("applyStyleTags", () => {
  it("turns each recognised tag pair into its Pandoc inline", () => {
    const blocks = paragraph([
      raw("<u>"),
      str("a"),
      raw("</u>"),
      str("H"),
      raw("<sub>"),
      str("2"),
      raw("</sub>"),
      raw("<sup>"),
      str("3"),
      raw("</sup>"),
      raw('<span style="font-variant:small-caps">'),
      str("b"),
      raw("</span>"),
    ]);
    applyStyleTags(blocks);
    expect(blocks[0]!.c).toEqual([
      { t: "Underline", c: [str("a")] },
      str("H"),
      { t: "Subscript", c: [str("2")] },
      { t: "Superscript", c: [str("3")] },
      { t: "SmallCaps", c: [str("b")] },
    ]);
  });
});
