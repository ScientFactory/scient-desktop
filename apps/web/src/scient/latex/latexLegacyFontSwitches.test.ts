/**
 * LaTeX 2.09 font switches (`\bf`, `\it`, `\em`, ...) in prose: they read as formatting, the
 * paragraph stays editable, and typing keeps the author's spelling byte for byte.
 */
import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { latexTextDeclarationAt } from "./latexTextFormatting";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";

const document = (body: string) =>
  `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;

const runs = (node: JSONContent) =>
  (node.content ?? []).map(
    (child) => [child.text, (child.marks ?? []).map((mark) => mark.type)] as const,
  );

/** The accepted source after `action` edits a copy of the projected document. */
function edited(source: string, action: (content: JSONContent) => void) {
  const projection = projectLatexVisualDocument(source);
  const content = structuredClone(projection.content) as JSONContent;
  action(content);
  const changed = applyLatexVisualDocumentChange(source, projection, content, {});
  if (changed)
    expect(applyDocumentSourcePatches(source, changed.edit.patches)).toBe(changed.source);
  return changed?.source;
}

describe("legacy font switches", () => {
  const source =
    document(String.raw`The {\bf main result} holds for {\em every} $n$, see {\it Lemma \rm 2}.
Values {\tt x\_max}, {\sc Smith} and {\sl Proc.} and {\sf sans}.

The next paragraph.`);

  it("reads each switch as its formatting and keeps the paragraph editable", () => {
    const projection = projectLatexVisualDocument(source);
    expect(projection.rawBlocks).toBe(0);
    expect(projection.blocks.every((block) => block.editable)).toBe(true);
    expect(runs(projection.content.content![0]!)).toEqual([
      ["The ", []],
      ["main result", ["bold"]],
      [" holds for ", []],
      ["every", ["italic"]],
      [" ", []],
      [undefined, []],
      [", see ", []],
      ["Lemma ", ["italic"]],
      ["2", ["latexRoman"]],
      [". Values ", []],
      ["x_max", ["code"]],
      [", ", []],
      ["Smith", ["latexSmallCaps"]],
      [" and ", []],
      ["Proc.", ["latexSlanted"]],
      [" and ", []],
      ["sans", ["latexSans"]],
      [".", []],
    ]);
  });

  it("saves an unchanged document byte for byte", () => {
    expect(edited(source, () => {})).toBe(source);
  });

  it("keeps the legacy spelling when typing inside the run", () => {
    expect(
      edited(source, (content) => {
        content.content![0]!.content![1]!.text = "main results";
      }),
    ).toBe(source.replace("{\\bf main result}", "{\\bf main results}"));
  });

  it("keeps the run byte for byte when typing beside it or in another paragraph", () => {
    expect(
      edited(source, (content) => {
        content.content![0]!.content![2]!.text = " holds for almost ";
      }),
    ).toBe(source.replace(" holds for ", " holds for almost "));
    expect(
      edited(source, (content) => {
        content.content![1]!.content![0]!.text = "The last paragraph.";
      }),
    ).toBe(source.replace("The next paragraph.", "The last paragraph."));
  });

  it("starts each switch from the normal font, and \\em toggles italic", () => {
    const projection = projectLatexVisualDocument(
      document(
        String.raw`{\it a \bf b} {\bf\it c} {\em d {\em e}} \textbf{f {\em g}} {\sc h \tt i}`,
      ),
    );
    expect(projection.rawBlocks).toBe(0);
    expect(runs(projection.content.content![0]!).filter(([text]) => text?.trim())).toEqual([
      ["a ", ["italic"]],
      ["b", ["bold"]],
      ["c", ["italic"]],
      ["d ", ["italic"]],
      ["e", ["latexUpright"]],
      ["f ", ["bold"]],
      ["g", ["bold", "italic"]],
      ["h ", ["latexSmallCaps"]],
      ["i", ["code"]],
    ]);
  });

  it("writes new formatting with the modern commands", () => {
    expect(
      edited(document(String.raw`Plain {\bf strong}.`), (content) => {
        content.content![0]!.content![0]!.marks = [{ type: "italic" }];
      }),
    ).toBe(document(String.raw`\emph{Plain }{\bf strong}.`));
  });

  it("does not mistake longer commands for switches", () => {
    for (const command of ["\\item x", "\\itshape x", "\\emph{x}", "\\bfx y", "\\ttfamily x"])
      expect(latexTextDeclarationAt(command)?.mark ?? "").not.toMatch(/Legacy/u);
    expect(latexTextDeclarationAt("\\bf{} x")?.length).toBe(5);
    expect(latexTextDeclarationAt("\\em\n x")?.length).toBe(5);
  });
});

describe("edits beside legacy font switches", () => {
  const text = (content: JSONContent, at: number) => content.content![0]!.content![at]!;

  it("deletes the character after a switch without joining it to the next word", () => {
    const source = document(String.raw`A {\bf!Bold} and {\it old} -- End.`);
    expect(
      edited(source, (content) => {
        const bold = text(content, 1);
        expect(bold.text).toBe("!Bold");
        bold.text = "Bold";
      }),
    ).toBe(document(String.raw`A {\bf Bold} and {\it old} -- End.`));
  });

  it("removes bold from a whole legacy group and leaves the other group alone", () => {
    const source = document(String.raw`A {\bf Bold} and {\it old} End.`);
    expect(
      edited(source, (content) => {
        const bold = text(content, 1);
        expect(bold.text).toBe("Bold");
        bold.marks = [];
      }),
    ).toBe(document(String.raw`A Bold and {\it old} End.`));
  });

  it("refuses an edit it cannot make without rewriting another legacy group", () => {
    const source = document(String.raw`A {\bf Bold} and {\it old} End.`);
    expect(
      edited(source, (content) => {
        // Bold on only part of the group has no narrow spelling here.
        const bold = text(content, 1);
        content.content![0]!.content!.splice(
          1,
          1,
          { ...bold, text: "Bo" },
          { type: "text", text: "ld" },
        );
      }) ?? null,
    ).toBeNull();
  });
});

describe("a table cell with a legacy switch", () => {
  it("changes only the typed character", async () => {
    const { patchLatexInlineSource, latexTableInlineContent } =
      await import("./latexVisualDocument");
    const cell = String.raw`A {\bf Bold} B`;
    const content = latexTableInlineContent(cell)!;
    const paragraph: JSONContent = { type: "paragraph", content: structuredClone(content) };
    paragraph.content![0]!.text = "AX ";
    expect(patchLatexInlineSource(cell, paragraph)).toBe(String.raw`AX {\bf Bold} B`);
    // An edit with no narrow spelling is refused rather than modernizing the cell.
    const split: JSONContent = {
      type: "paragraph",
      content: [
        { type: "text", text: "A " },
        { type: "text", text: "Bo", marks: [{ type: "bold" }] },
        { type: "text", text: "ld B" },
      ],
    };
    expect(patchLatexInlineSource(cell, split)).toBeNull();
  });
});
