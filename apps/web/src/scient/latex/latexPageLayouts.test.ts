import { describe, expect, it } from "vite-plus/test";
import type { JSONContent } from "@tiptap/core";
import fixture from "./fixtures/layouts.tex?raw";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";
describe("mixed column and panel layouts", () => {
  it("projects and edits bottom-aligned content without source-only blocks", () => {
    const projection = projectLatexVisualDocument(fixture);
    expect(
      projection.blocks
        .filter((block) => block.node.type === "latexRawBlock")
        .map((block) => block.node.attrs?.raw),
    ).toEqual([]);
    expect(projection.rawBlocks).toBe(0);

    const text = "Bottom-aligned content";
    const next = structuredClone(projection.content);
    let found = false;
    const visit = (node: JSONContent) => {
      if (node.type === "text" && node.text?.includes(text)) {
        node.text = node.text.replace(text, `${text} edited`);
        found = true;
      }
      node.content?.forEach(visit);
    };
    visit(next);
    expect(found).toBe(true);
    const changed = applyLatexVisualDocumentChange(fixture, projection, next);
    expect(changed?.source).toBe(fixture.replace(text, `${text} edited`));
    expect(changed?.projection.rawBlocks).toBe(0);
  });

  it("keeps paragraph terminators in source without inserting blank panel lines", () => {
    const source = String.raw`\begin{minipage}{0.5\linewidth}\textbf{Title}\par Body.\end{minipage}`;
    const projection = projectLatexVisualDocument(source);
    expect(projection.content.content?.[0]?.content).toHaveLength(2);
    const next = structuredClone(projection.content);
    next.content![0]!.content![1]!.content![0]!.text = "Edited body.";
    expect(applyLatexVisualDocumentChange(source, projection, next)?.source).toBe(
      source.replace("Body.", "Edited body."),
    );
    // An explicit editable empty paragraph remains available between blank lines.
    expect(projectLatexVisualDocument("First.\n\n\\par\n\nLast.").content.content).toHaveLength(3);
  });

  it("inserts math in a box without replacing the layout", () => {
    const text = "This box stays";
    const projection = projectLatexVisualDocument(fixture);
    const next = structuredClone(projection.content);
    let found = false;
    const visit = (node: JSONContent) => {
      if (node.type === "paragraph" && node.content?.some((child) => child.text?.includes(text))) {
        node.content.push({ type: "latexInlineMath", attrs: { tex: "q^2", wrapper: "paren" } });
        found = true;
      } else node.content?.forEach(visit);
    };
    visit(next);
    expect(found).toBe(true);
    const changed = applyLatexVisualDocumentChange(fixture, projection, next);
    expect(changed?.source).toContain(String.raw`\(q^2\)`);
    expect(changed?.projection.rawBlocks).toBe(0);
    expect(changed?.source.match(/\\begin\{minipage\}/gu)).toHaveLength(11);
    expect(changed?.source.match(/\\begin\{multicols\}/gu)).toHaveLength(3);
  });
});
