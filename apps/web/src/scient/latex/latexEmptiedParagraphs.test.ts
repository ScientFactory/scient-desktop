import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";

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
  return (
    applyLatexVisualDocumentChange(source, projection, emptied(projection.content, text))?.source ??
    null
  );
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
