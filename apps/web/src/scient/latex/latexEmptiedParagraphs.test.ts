import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { crlf, expectReversible, saveRewrite, walk } from "./latexVisualDocument.testkit";
import { projectLatexVisualDocument } from "./latexVisualDocument";

const document = (body: string) =>
  `\\documentclass{article}\n\\newtheorem{theorem}{Theorem}\n\\begin{document}\n${body}\n\\end{document}\n`;

/** The content with the paragraph that reads `text` emptied, as clearing it leaves it. */
const emptied = (node: JSONContent, text: string): JSONContent =>
  node.type === "paragraph" && node.content?.some((child) => child.text === text)
    ? { ...node, content: [] }
    : node.content
      ? { ...node, content: node.content.map((child) => emptied(child, text)) }
      : node;

const cleared = (body: string, text: string) => {
  const source = document(body);
  const projection = projectLatexVisualDocument(source);
  return saveRewrite(source, projection, emptied, text)?.source ?? null;
};

describe("a paragraph the user empties is removed with its one separator", () => {
  it.each([
    ["the top level", "First.\n\nSecond.\n\n  Third."],
    ["a quote", "\\begin{quote}\nFirst.\n\nSecond.\n\n  Third.\n\\end{quote}"],
    ["a theorem", "\\begin{theorem}\nFirst.\n\nSecond.\n\n  Third.\n\\end{theorem}"],
    ["a list item", "\\begin{itemize}\n\\item First.\n\n  Second.\n\n  Third.\n\\end{itemize}"],
  ])("in %s, the gap after it kept", (_case, body) => {
    expect(cleared(body, "Second.")).toBe(document(body.replace(/\n\n *Second\./u, "")));
  });

  it("leaves an authored \\par in place", () => {
    const body = "First.\n\n\\par\n\nSecond.\n\nThird.";
    expect(cleared(body, "Second.")).toBe(document("First.\n\n\\par\n\nThird."));
  });
});

describe("a column group's authored \\par stays when the group is edited", () => {
  // A column group keeps the document's block IDs; its body is written from a reading of
  // its own, where the same IDs can name other blocks.
  const columns = (body: string) => document(body).replace("{article}", "[twocolumn]{article}");
  const pars = "\\par\n\n\\par\n\n\\par";
  /** The content with the last text that reads `from` retyped as `to`. */
  const retyped = (node: JSONContent, from: string, to: string): JSONContent => {
    const next = structuredClone(node);
    const text = walk(next).findLast((child) => child.type === "text" && child.text === from)!;
    text.text = to;
    return next;
  };
  const write = (source: string, rewrite: (content: JSONContent) => JSONContent) => {
    const change = saveRewrite(source, projectLatexVisualDocument(source), rewrite);
    if (change) expectReversible(source, change);
    return change?.source ?? null;
  };

  it.each([
    ["typed before them", `\\clearpage\n\nFirst.\n\n${pars}\n\n Last.`, "First."],
    ["typed after them", `\\clearpage\n\nFirst.\n\n${pars}\n\n Last.`, "Last."],
    ["typed far before them", `Away.\n\n\\clearpage\n\nFar.\n\nFirst.\n\n${pars}\n\nLast.`, "Far."],
    [
      "with a comment",
      "\\clearpage\n\nFirst.\n\n\\par % keep\n\n\\par\n\n\\par\n\nLast.",
      "First.",
    ],
    ["between repeated paragraphs", `\\clearpage\n\nSame.\n\n${pars}\n\nSame.`, "Same."],
  ])("%s", (_case, body, text) => {
    for (const source of [columns(body), crlf(columns(body))]) {
      const at = source.lastIndexOf(text) + text.length - 1;
      const expected = `${source.slice(0, at)}!${source.slice(at)}`;
      expect(write(source, (content) => retyped(content, text, text.replace(".", "!.")))).toBe(
        expected,
      );
    }
  });

  // ProseMirror's split keeps the paragraph's attributes on both halves.
  const blocks = (content: JSONContent, text: string) => {
    const owner = walk(content).find((node) =>
      node.content?.some((child) => child.content?.[0]?.text === text),
    )!;
    return {
      list: owner.content!,
      at: owner.content!.findIndex((child) => child.content?.[0]?.text === text),
    };
  };
  it.each([
    [
      "Enter",
      (content: JSONContent) => {
        const { list, at } = blocks(content, "First.");
        const [one, two] = [{ ...list[at]! }, { ...list[at]! }];
        one.content = [{ type: "text", text: "Fir" }];
        two.content = [{ type: "text", text: "st." }];
        list.splice(at, 1, one, two);
      },
    ],
    [
      "Backspace",
      (content: JSONContent) => {
        const { list, at } = blocks(content, "Second.");
        list[at - 1]!.content = [...list[at - 1]!.content!, ...list[at]!.content!];
        list.splice(at, 1);
      },
    ],
  ])("%s writes what it writes in one column", (_key, action) => {
    const body = `\\clearpage\n\nFirst.\n\nSecond.\n\n${pars}\n\n Last.`;
    const once = (source: string) =>
      write(source, (content) => {
        const next = structuredClone(content);
        action(next);
        return next;
      });
    const single = once(document(body));
    expect(single).toContain(pars);
    expect(once(columns(body))).toBe(single!.replace("{article}", "[twocolumn]{article}"));
  });

  it("removes only the paragraph the user empties", () => {
    const body = `\\clearpage\n\nFirst.\n\n${pars}\n\nSecond.\n\n  Third.`;
    expect(write(columns(body), (content) => emptied(content, "Second."))).toBe(
      columns(body.replace(/\n\nSecond\./u, "")),
    );
  });
});
