/**
 * Formulas render even where the editor cannot edit them: `$$ … $$` inside a paragraph is a
 * display of its own, and a numbered display with comments renders locked. Unknown commands in
 * prose maths keep their paragraph editable.
 */
import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";

const r = String.raw;
const document = (body: string, preamble = "") =>
  `\\documentclass{article}\n\\usepackage{amsmath}\n${preamble}\\begin{document}\n${body}\n\\end{document}\n`;

function edited(source: string, action: (content: JSONContent) => void) {
  const projection = projectLatexVisualDocument(source);
  const content = structuredClone(projection.content) as JSONContent;
  action(content);
  const changed = applyLatexVisualDocumentChange(source, projection, content, {});
  if (changed)
    expect(applyDocumentSourcePatches(source, changed.edit.patches)).toBe(changed.source);
  return changed?.source ?? null;
}

describe("maths that used to fall back to raw source", () => {
  const inParagraph = document(r`Then
$$
\int_0^1 f(x)\,dx = 1
$$
holds for every density $f$, and $$ g = 0 $$ too.

Next paragraph.`);

  it("splits a paragraph around $$ displays and keeps every byte", () => {
    const projection = projectLatexVisualDocument(inParagraph);
    expect(projection.rawBlocks).toBe(0);
    expect(projection.content.content!.map((node) => node.type)).toEqual([
      "paragraph",
      "latexDisplayMath",
      "paragraph",
      "latexDisplayMath",
      "paragraph",
      "paragraph",
    ]);
    expect(projection.content.content![1]!.attrs).toMatchObject({
      tex: r`\int_0^1 f(x)\,dx = 1`,
      wrapper: "double-dollar",
    });
    expect(edited(inParagraph, () => {})).toBe(inParagraph);
  });

  it("edits the display, the prose around it and the next paragraph narrowly", () => {
    expect(
      edited(inParagraph, (content) => {
        content.content![1]!.attrs!.tex = r`\int_0^1 f(x)\,dx = 2`;
      }),
    ).toBe(inParagraph.replace("dx = 1", "dx = 2"));
    expect(
      edited(inParagraph, (content) => {
        const words = content.content![2]!.content![0]!;
        words.text = words.text!.replace("every", "each");
      }),
    ).toBe(inParagraph.replace("for every density", "for each density"));
    expect(
      edited(inParagraph, (content) => {
        content.content![5]!.content![0]!.text = "Last paragraph.";
      }),
    ).toBe(inParagraph.replace("Next paragraph.", "Last paragraph."));
  });

  it("does not split at an escaped dollar", () => {
    const source = document(r`It costs \$$x$ dollars.`);
    expect(projectLatexVisualDocument(source).content.content!.map((node) => node.type)).toEqual([
      "paragraph",
    ]);
  });

  const commented = r`\begin{equation}
  E = mc^2 % rest energy
  \label{eq:energy}
\end{equation}`;

  it("renders a numbered display with comments locked and saves it unchanged", () => {
    const source = document(`Before.\n\n${commented}\n\nAfter.`);
    const projection = projectLatexVisualDocument(source);
    expect(projection.rawBlocks).toBe(0);
    expect(projection.content.content![1]!.attrs).toMatchObject({
      tex: "E = mc^2",
      environment: "equation",
      numbering: [[r`\label{eq:energy}`]],
      lockedSource: commented,
    });
    expect(edited(source, () => {})).toBe(source);
    expect(
      edited(source, (content) => {
        content.content![2]!.content![0]!.text = "After all.";
      }),
    ).toBe(source.replace("After.", "After all."));
    expect(
      edited(source, (content) => {
        content.content![1]!.attrs!.tex = "E = m";
      }),
    ).toBeNull();
  });

  it("keeps a statement with $$ displays and unknown commands rendered", () => {
    const source = document(
      r`\begin{theorem}
For all $n$
$$ \mathbbm{1}_A \le 1 $$
and \[ \smashoperator{\sum_{i}} a_i = 0. \]
\end{theorem}`,
      "\\newtheorem{theorem}{Theorem}\n",
    );
    const projection = projectLatexVisualDocument(source);
    expect(projection.rawBlocks).toBe(0);
    const statement = projection.content.content!.find((node) => node.type === "latexScientific")!;
    expect(statement.content!.map((node) => [node.type, node.attrs?.locked ?? null])).toEqual([
      ["paragraph", null],
      ["latexDisplayMath", true],
      ["paragraph", null],
      ["latexDisplayMath", true],
    ]);
    expect(edited(source, () => {})).toBe(source);
  });

  it("keeps prose maths with unknown commands rendered and editable", () => {
    const source = document(r`See $\mathbbm{1}_A$ and \(\Tr A\) here.`);
    const projection = projectLatexVisualDocument(source);
    expect(projection.rawBlocks).toBe(0);
    expect(projection.blocks[0]!.editable).toBe(true);
    expect(
      edited(source, (content) => {
        content.content![0]!.content![1]!.attrs!.tex = r`\mathbbm{1}_B`;
      }),
    ).toBe(source.replace(r`\mathbbm{1}_A`, r`\mathbbm{1}_B`));
  });
});

describe("$$ inside a paragraph", () => {
  it("keeps the rest of the paper editable after an unmatched $$", () => {
    const source = document("A $$x\n\nNext paragraph.\n\n\\section{New}\nText.");
    const projection = projectLatexVisualDocument(source);
    expect(projection.rawBlocks).toBe(1);
    expect(projection.content.content!.slice(1).map((node) => node.type)).toEqual([
      "paragraph",
      "heading",
      "paragraph",
    ]);
    expect(
      edited(source, (content) => {
        content.content![1]!.content![0]!.text = "Last paragraph.";
      }),
    ).toBe(source.replace("Next paragraph.", "Last paragraph."));
  });

  it("splits at $$ after a line break \\\\", () => {
    const source = document(r`A \\$$x$$ text`);
    const projection = projectLatexVisualDocument(source);
    expect(projection.content.content!.map((node) => node.type)).toEqual([
      "paragraph",
      "latexDisplayMath",
      "paragraph",
    ]);
    expect(projection.content.content![1]!.attrs?.tex).toBe("x");
    expect(edited(source, () => {})).toBe(source);
  });
});
