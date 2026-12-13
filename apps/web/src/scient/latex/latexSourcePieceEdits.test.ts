import { describe, expect, it } from "vite-plus/test";
import { latexSourcePieceEdit, projectLatexVisualDocument } from "./latexVisualDocument";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";

const packages = String.raw`\usepackage{todonotes}
\usepackage{glossaries}
\newcommand{\zoo}{Z}
`;
const document = (body: string, preamble = packages) =>
  `\\documentclass{article}\n${preamble}\\begin{document}\n${body}\n\\end{document}\n`;

/** Applies the explicit edit of the `occurrence`-th locked atom of the first block. */
const pieceEdit = (
  source: string,
  occurrence: number,
  original: string,
  replacement: string,
  blockIndex = 0,
) => {
  const projection = projectLatexVisualDocument(source);
  const edit = latexSourcePieceEdit(
    source,
    projection,
    blockIndex,
    occurrence,
    original,
    replacement,
  );
  return edit && applyDocumentSourcePatches(edit.source, edit.patches);
};

describe("explicit piece edits", () => {
  it("delete the chip itself, never equal bytes inside a note or a formula", () => {
    // The review's probes: the first equal copy sits in a note's argument or in math.
    expect(
      pieceEdit(
        document(String.raw`A \footnote{\todo{check this}} B \todo{check this} end.`),
        0,
        String.raw`\todo{check this}`,
        "",
      ),
    ).toBe(document(String.raw`A \footnote{\todo{check this}} B  end.`));
    expect(
      pieceEdit(document(String.raw`A $\mbox{X}$ B \mbox{X} end.`), 0, String.raw`\mbox{X}`, ""),
    ).toBe(document(String.raw`A $\mbox{X}$ B  end.`));
    // Inside a longer piece, equal bytes are part of that piece.
    expect(
      pieceEdit(document(String.raw`A \mbox{\zoo} B \zoo{} end.`), 1, String.raw`\zoo`, ""),
    ).toBe(document(String.raw`A \mbox{\zoo} B {} end.`));
    // Two identical chips: each is its own.
    const twins = document(String.raw`One \todo{x} two \todo{x} three.`);
    expect(pieceEdit(twins, 1, String.raw`\todo{x}`, "")).toBe(
      document(String.raw`One \todo{x} two  three.`),
    );
    expect(pieceEdit(twins, 0, String.raw`\todo{x}`, String.raw`\todo{y}`)).toBe(
      document(String.raw`One \todo{y} two \todo{x} three.`),
    );
  });

  it("refuses when the atom's bytes do not match", () => {
    const source = document(String.raw`A \todo{x} end.`);
    expect(pieceEdit(source, 0, String.raw`\todo{y}`, "")).toBeNull();
    expect(pieceEdit(source, 1, String.raw`\todo{x}`, "")).toBeNull();
  });
});
