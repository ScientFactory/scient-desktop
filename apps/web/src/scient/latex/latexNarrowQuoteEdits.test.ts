import { describe, expect, it } from "vite-plus/test";
import type { JSONContent } from "@tiptap/core";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";

const document = (body: string) =>
  `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;

function appendToLastText(content: JSONContent, suffix: string): JSONContent {
  const next = structuredClone(content);
  let last: JSONContent | null = null;
  const visit = (node: JSONContent) => {
    if (node.type === "text") last = node;
    node.content?.forEach(visit);
  };
  visit(next);
  (last as JSONContent | null)!.text += suffix;
  return next;
}

describe("narrow edits beside multi-character commands and in quotes", () => {
  it("keeps \\qquad when text after it changes", () => {
    const source = document("A\\\\\n  \\qquad B end");
    const projection = projectLatexVisualDocument(source);
    const changed = applyLatexVisualDocumentChange(
      source,
      projection,
      appendToLastText(projection.content, "s"),
    );
    expect(changed?.source).toBe(source.replace("B end", "B ends"));
  });

  it("changes only the edited line of a quote", () => {
    const source = document(
      "\\begin{quote}\n  So far we've only unpacked definitions!{} We've\n  reformulated it ``here''.\n  Last line\n\\end{quote}",
    );
    const projection = projectLatexVisualDocument(source);
    expect(projection.blocks[0]?.node.type).toBe("blockquote");
    const changed = applyLatexVisualDocumentChange(
      source,
      projection,
      appendToLastText(projection.content, "s"),
    );
    expect(changed?.source).toBe(source.replace("Last line", "Last lines"));
  });
});
