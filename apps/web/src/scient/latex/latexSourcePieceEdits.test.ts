import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import {
  applyLatexVisualDocumentChange,
  latexSourcePieceEdit,
  projectLatexVisualDocument,
} from "./latexVisualDocument";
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

  it("refuses an edit that changes how neighbouring source reads", () => {
    // The review's probes: a bracket would become the note mark's argument,
    const mark = document(String.raw`A \footnotemark\todo{check this}[7] B.`);
    expect(pieceEdit(mark, 0, String.raw`\todo{check this}`, "")).toBeNull();
    // and a comment, the document's end or an open group would swallow what follows.
    const keep = document(String.raw`Alpha \todo{check this} beta \mbox{keep}.`);
    for (const draft of ["%off", String.raw`\end{document}`, String.raw`\mbox{a`, "x\n\ny"])
      expect(pieceEdit(keep, 0, String.raw`\todo{check this}`, draft), draft).toBeNull();
    // A blank line or a definition starts something new after the chip.
    expect(
      pieceEdit(keep, 0, String.raw`\todo{check this}`, String.raw`\newcommand{\q}{Q}`),
    ).toBeNull();
    // Ordinary replacements are written exactly.
    expect(pieceEdit(keep, 0, String.raw`\todo{check this}`, String.raw`\todo{new}`)).toBe(
      document(String.raw`Alpha \todo{new} beta \mbox{keep}.`),
    );
    expect(pieceEdit(keep, 1, String.raw`\mbox{keep}`, "kept")).toBe(
      document(String.raw`Alpha \todo{check this} beta kept.`),
    );
  });

  it("separates a control word from a following letter or space", () => {
    // The review's probe: deleting the chip must not make \abcé one control word.
    const unicode = String.raw`\newcommand{\abc}{Z}

A \abc\todo{check this}é.`;
    expect(pieceEdit(document(unicode), 1, String.raw`\todo{check this}`, "", 1)).toBe(
      document(String.raw`\newcommand{\abc}{Z}

A \abc{}é.`),
    );
    // A space TeX printed after the chip is not skipped after the control word.
    expect(pieceEdit(document(String.raw`A \zoo\todo{x} beta.`), 1, String.raw`\todo{x}`, "")).toBe(
      document(String.raw`A \zoo{} beta.`),
    );
    // A replacement that starts with a letter after a control word is separated too.
    expect(
      pieceEdit(document(String.raw`A \zoo\todo{x} beta.`), 1, String.raw`\todo{x}`, "é"),
    ).toBe(document(String.raw`A \zoo{}é beta.`));
  });
});

const glossary = String.raw`\usepackage{glossaries}
\newglossaryentry{cat}{name=cat,description=animal}
`;
const atomRaws = (source: string) =>
  projectLatexVisualDocument(source).blocks.flatMap((block) =>
    (block.node.content ?? []).flatMap((node) =>
      node.type === "latexInlineCommand" ? [String(node.attrs?.raw)] : [],
    ),
  );
const replaceText = (content: JSONContent, from: string, to: string): JSONContent =>
  JSON.parse(JSON.stringify(content).replace(from, to)) as JSONContent;

describe("optional arguments after a piece", () => {
  it("reads a glossary insert only when it follows immediately", () => {
    // The review's probe: a separate bracketed phrase is not part of the chip.
    const spaced = document(String.raw`A \gls{cat} [keep] B.`, glossary);
    expect(atomRaws(spaced)).toEqual([String.raw`\gls{cat}`]);
    expect(pieceEdit(spaced, 0, String.raw`\gls{cat}`, "")).toBe(
      document(String.raw`A  [keep] B.`, glossary),
    );
    // The printed space after the call stays text.
    expect(atomRaws(document(String.raw`A \gls{cat} followed.`, glossary))).toEqual([
      String.raw`\gls{cat}`,
    ]);
    expect(atomRaws(document(String.raw`A \gls{cat}[keep] B.`, glossary))).toEqual([
      String.raw`\gls{cat}[keep]`,
    ]);
    // Typing a bracket right after the chip never becomes its insert.
    const plain = document(String.raw`A \gls{cat} B.`, glossary);
    const projection = projectLatexVisualDocument(plain);
    for (const typed of ["[x]", " [x]"]) {
      const changed = applyLatexVisualDocumentChange(
        plain,
        projection,
        replaceText(projection.content, " B.", `${typed} B.`),
      );
      if (changed) expect(atomRaws(changed.source), typed).toEqual([String.raw`\gls{cat}`]);
    }
  });

  it("keeps a paragraph as source when a comment hides an optional argument", () => {
    // The review's probe, with a piece: TeX reads [7] as the glossary insert.
    for (const body of ["A \\gls{cat}% xx\n[7] hi.", "A \\gls{cat}%\n  [7] hi."]) {
      const projection = projectLatexVisualDocument(document(body, glossary));
      expect(projection.blocks[0]!.node.type, body).toBe("latexRawBlock");
    }
    // The review's own probe: a note mark's number past a comment or a line break.
    expect(
      projectLatexVisualDocument(document("A \\footnotemark% xx\n[7] hi.")).blocks[0]!.node.type,
    ).toBe("latexRawBlock");
    expect(atomRaws(document("A \\footnotemark\n[7] hi."))).toEqual(["\\footnotemark\n[7]"]);
  });

  it("lets a literal star stand after a slot that reads only a bracket", () => {
    // The review's probe, with a piece: no edit anywhere was accepted.
    const source = document(
      String.raw`A \gls{cat}* hi.

Next.`,
      glossary,
    );
    const projection = projectLatexVisualDocument(source);
    expect(
      applyLatexVisualDocumentChange(source, projection, projection.content)?.edit.patches,
    ).toEqual([]);
    expect(
      applyLatexVisualDocumentChange(
        source,
        projection,
        replaceText(projection.content, "Next.", "Later."),
      )?.source,
    ).toBe(
      document(
        String.raw`A \gls{cat}* hi.

Later.`,
        glossary,
      ),
    );
  });
});
