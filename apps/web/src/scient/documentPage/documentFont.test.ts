import { toHtml } from "hast-util-to-html";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { describe, expect, it } from "vite-plus/test";
import {
  DOCUMENT_FONT_SANITIZE_ATTRIBUTES,
  DOCUMENT_FONT_SANITIZE_TAGS,
  documentFontOfMarkdown,
  rehypeApplyFontSpans,
  rehypeMarkFontSpans,
} from "./documentFont";

const schema = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), ...DOCUMENT_FONT_SANITIZE_TAGS],
  attributes: {
    ...defaultSchema.attributes,
    span: [...(defaultSchema.attributes?.span ?? []), ...DOCUMENT_FONT_SANITIZE_ATTRIBUTES.span],
  },
};

async function exported(markdown: string): Promise<string> {
  const processor = unified()
    .use(remarkParse)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(rehypeRaw)
    .use(rehypeMarkFontSpans)
    .use(rehypeSanitize, schema)
    .use(rehypeApplyFontSpans);
  const tree = await processor.run(processor.parse(markdown));
  return toHtml(tree);
}

describe("export of local font styles", () => {
  it("keeps the exact size and family styles through the sanitizer", async () => {
    expect(await exported('a <span style="font-size:14pt">big</span> b')).toContain(
      '<span style="font-size:14pt">big</span>',
    );
    expect(await exported(`<span style="font-family:'Times New Roman'">x</span>`)).toContain(
      "font-family:&#x27;Times New Roman&#x27;,",
    );
  });

  it.each([
    '<span style="color:red">x</span>',
    '<span style="font-size:300pt">x</span>',
    '<span style="font-size:14pt;color:red">x</span>',
    '<span style="font-family:Arial">x</span>',
    `<span style="font-family:'Comic Sans MS'">x</span>`,
  ])("removes any other style: %s", async (markdown) => {
    const html = await exported(markdown);
    expect(html).not.toContain("color");
    expect(html).not.toContain("Arial");
    expect(html).not.toContain("300pt");
    expect(html).not.toContain("Comic");
    expect(html).toContain(">x</span>");
  });

  it("ignores a font data attribute written directly in the document", async () => {
    const html = await exported('<span data-scient-font-size="14">x</span>');
    expect(html).not.toContain("style=");
    expect(html).not.toContain("data-scient-font-size");
  });

  it("reads the whole-document keys of a leading front matter only", () => {
    expect(
      documentFontOfMarkdown(
        "\uFEFF---\ntitle: T\nfontsize: 12pt\nmainfont: Courier New\n---\n\ntext",
      ),
    ).toEqual({ fontFamily: "Courier New", fontSize: "12pt" });
    expect(documentFontOfMarkdown("text\n\n---\nfontsize: 12pt\n---\n")).toEqual({
      fontFamily: null,
      fontSize: null,
    });
  });
});

describe("export of the character style tags", () => {
  it("keeps underline, subscript, superscript and the exact small caps style", async () => {
    const html = await exported(
      'a <u>b</u> H<sub>2</sub>O 10<sup>3</sup> <span style="font-variant:small-caps">c</span>',
    );
    expect(html).toContain("<u>b</u>");
    expect(html).toContain("<sub>2</sub>");
    expect(html).toContain("<sup>3</sup>");
    expect(html).toContain('<span style="font-variant:small-caps">c</span>');
  });

  it.each([
    '<span style="font-variant:all-small-caps">c</span>',
    '<span style="font-variant:small-caps;color:red">c</span>',
    '<span data-scient-small-caps="true">c</span>',
  ])("drops other styles and a forged attribute: %s", async (markdown) => {
    expect(await exported(markdown)).toBe("<p><span>c</span></p>");
  });
});
