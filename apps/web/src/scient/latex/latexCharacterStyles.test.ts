/**
 * Underline, strikethrough, subscript, superscript and small caps in LaTeX Visual: the source
 * commands read as marks, the commands written for new marks, and the package they need.
 */
import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { latexConflictingTextMarks } from "./latexTextFormatting";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";

const document = (body: string, preamble = "") =>
  `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}\n`;

function paragraphTexts(source: string) {
  const paragraph = projectLatexVisualDocument(source).content.content![0]!;
  return paragraph.content!.map((node) => [node.text, node.marks?.map((mark) => mark.type)]);
}

/** The source after giving the paragraph's text node `index` one more mark. */
function withMark(source: string, index: number, mark: string) {
  const projection = projectLatexVisualDocument(source);
  const content = structuredClone(projection.content) as JSONContent;
  const node = content.content![0]!.content![index]!;
  node.marks = [...(node.marks ?? []), { type: mark }];
  return applyLatexVisualDocumentChange(source, projection, content, {})?.source;
}

describe("LaTeX character styles", () => {
  it("reads each command as its mark and keeps the bytes", () => {
    const source = document(
      "a \\uline{b} \\underline{c} \\sout{d} H\\textsubscript{2}O x\\textsuperscript{3} \\textsc{e}",
      "\\usepackage[normalem]{ulem}",
    );
    expect(paragraphTexts(source)).toEqual([
      ["a ", undefined],
      ["b", ["latexUline"]],
      [" ", undefined],
      ["c", ["underline"]],
      [" ", undefined],
      ["d", ["latexStrike"]],
      [" H", undefined],
      ["2", ["latexSubscript"]],
      ["O x", undefined],
      ["3", ["latexSuperscript"]],
      [" ", undefined],
      ["e", ["latexSmallCaps"]],
    ]);
    // An edit elsewhere in the paragraph leaves every command's bytes as they were.
    const projection = projectLatexVisualDocument(source);
    const content = structuredClone(projection.content) as JSONContent;
    content.content![0]!.content![0]!.text = "Za ";
    expect(applyLatexVisualDocumentChange(source, projection, content, {})?.source).toBe(
      source.replace("a \\uline", "Za \\uline"),
    );
  });

  it("writes a new underline as \\uline and adds ulem with normalem once", () => {
    const written = withMark(document("one two"), 0, "latexUline");
    expect(written).toContain("\\uline{one two}");
    expect(written).toContain("\\usepackage[normalem]{ulem}");
    expect(withMark(written!, 0, "latexStrike")).not.toMatch(/ulem[\s\S]*ulem/u);
  });

  it("writes a strikethrough as \\sout with ulem", () => {
    const written = withMark(document("one"), 0, "latexStrike");
    expect(written).toContain("\\sout{one}");
    expect(written).toContain("\\usepackage[normalem]{ulem}");
  });

  it("keeps a document's own ulem options", () => {
    const written = withMark(document("one", "\\usepackage{ulem}"), 0, "latexUline");
    expect(written).toContain("\\usepackage{ulem}");
    expect(written).not.toContain("normalem");
  });

  it("replaces superscript with subscript in the source, never nesting them", () => {
    const projection = projectLatexVisualDocument(document("x\\textsuperscript{2}"));
    const content = structuredClone(projection.content) as JSONContent;
    content.content![0]!.content![1]!.marks = [{ type: "latexSubscript" }];
    const written = applyLatexVisualDocumentChange(
      document("x\\textsuperscript{2}"),
      projection,
      content,
      {},
    )?.source;
    expect(written).toContain("x\\textsubscript{2}");
    expect(written).not.toContain("textsuperscript");
  });

  it("writes subscript, superscript and small caps without a package", () => {
    for (const [mark, command] of [
      ["latexSubscript", "textsubscript"],
      ["latexSuperscript", "textsuperscript"],
      ["latexSmallCaps", "textsc"],
    ] as const) {
      const written = withMark(document("one"), 0, mark);
      expect(written).toContain(`\\${command}{one}`);
      expect(written).not.toContain("\\usepackage");
    }
  });
});

describe("marks a LaTeX style replaces", () => {
  it.each([
    ["bold", ["latexMedium"]],
    ["latexUline", ["underline"]],
    ["latexStrike", []],
    ["latexSubscript", ["latexSuperscript"]],
    ["latexSuperscript", ["latexSubscript"]],
    ["latexSmallCaps", ["italic", "latexSlanted", "latexUpright"]],
    ["italic", ["latexSmallCaps", "latexSlanted", "latexUpright"]],
    ["code", ["latexRoman", "latexSans"]],
  ])("%s replaces %j", (mark, expected) => {
    expect([...latexConflictingTextMarks(mark)].sort()).toEqual([...expected].sort());
  });
});
