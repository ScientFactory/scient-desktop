import type { JSONContent } from "@tiptap/core";
import { Schema } from "@tiptap/pm/model";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { describe, expect, it } from "vite-plus/test";
import type { LatexSourceEdit } from "./latexSourceEditPlan";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import {
  LATEX_PASTE_MARKER,
  copiedMathFieldSource,
  latexMathClipboardSource,
  latexClipboardBlocks,
  latexEquationPasteSource,
  latexClipboardContent,
  latexExactPasteEdit,
  latexSelectedBlocksSource,
  latexSelectionClipboard,
  latexSelectionHoldsProtectedSource,
} from "./latexClipboard";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "inline*", attrs: { sourceId: { default: null } } },
    text: { group: "inline" },
    hardBreak: { group: "inline", inline: true },
    latexInlineCommand: {
      group: "inline",
      inline: true,
      atom: true,
      marks: "",
      attrs: {
        name: { default: "command" },
        argument: { default: "" },
        linkText: { default: null },
        raw: { default: "" },
      },
    },
    latexInlineMath: {
      group: "inline",
      inline: true,
      atom: true,
      attrs: { tex: { default: "" }, wrapper: { default: "dollar" } },
    },
    latexDisplayMath: {
      group: "block",
      atom: true,
      attrs: {
        tex: { default: "" },
        wrapper: { default: "bracket" },
        environment: { default: null },
      },
    },
    blockquote: { group: "block", content: "block+" },
    bulletList: { group: "block", content: "listItem+", attrs: { sourceMeta: { default: null } } },
    listItem: { content: "paragraph block*", attrs: { sourceMeta: { default: null } } },
    latexRawBlock: { group: "block", atom: true, attrs: { raw: { default: "" } } },
    latexRichPreview: {
      group: "block",
      atom: true,
      attrs: {
        kind: { default: "" },
        environment: { default: null },
        raw: { default: "" },
        body: { default: "" },
        editable: { default: false },
        sourceId: { default: null },
      },
    },
  },
  marks: { bold: {}, italic: {}, latexEnglish: {}, latexHebrew: {} },
});

function document(source: string) {
  const projected = projectLatexVisualDocument(source);
  expect(projected.rawBlocks).toBe(0);
  return schema.nodeFromJSON(projected.content);
}

function select(source: string) {
  const doc = document(source);
  return TextSelection.create(doc, 1, doc.content.size - 1).content();
}

describe("LaTeX selection clipboard", () => {
  it.each([
    String.raw`\ref{sec:one}`,
    String.raw`\cite{alpha}`,
    String.raw`\citep[see][p.~7]{alpha,beta}`,
    String.raw`\href{https://example.test}{Read this}`,
    String.raw`\hyperref[sec:one]{Read this}`,
    String.raw`\footnote{Footnote text.}`,
    String.raw`\verb|a_b%|`,
  ])("preserves a selected command without requiring a formula: %s", (source) => {
    const copied = latexSelectionClipboard(select(source));
    expect(copied).toBe(source);
    expect(projectLatexVisualDocument(copied).rawBlocks).toBe(0);
  });

  it("preserves a command NodeSelection", () => {
    const doc = document(String.raw`\ref{sec:one}`);
    const slice = NodeSelection.create(doc, 1).content();
    expect(slice.openStart).toBe(0);
    expect(latexSelectionClipboard(slice)).toBe(String.raw`\ref{sec:one}`);
  });

  it.each([
    String.raw`See \ref{sec:one} now.`,
    "לפני \\ref{sec:one} אחרי.",
    String.raw`50\% \ref{sec:one} \& \#1.`,
    "$x$ and $y$",
  ])("preserves commands and adjacent selected prose: %s", (source) => {
    expect(latexSelectionClipboard(select(source))).toBe(source);
  });

  it("serializes only the selected open paragraph range", () => {
    const doc = document(String.raw`Before \ref{sec:one} after.`);
    const slice = TextSelection.create(doc, 8, 9).content();
    expect(slice.openStart).toBe(1);
    expect(latexSelectionClipboard(slice)).toBe(String.raw`\ref{sec:one}`);
  });

  it("copies only the selected command inside an imported list item", () => {
    const doc = document(
      String.raw`\begin{itemize}\item Before \ref{sec:one} after.\item Unselected sibling.\end{itemize}`,
    );
    let position: number | null = null;
    doc.descendants((node, at) => {
      if (node.type.name === "latexInlineCommand") position = at;
    });
    const slice = TextSelection.create(doc, position!, position! + 1).content();
    expect(slice.openStart).toBe(3);
    const copied = latexSelectionClipboard(slice);
    expect(copied).toContain(String.raw`\ref{sec:one}`);
    expect(copied).not.toContain("Before");
    expect(copied).not.toContain("after");
    expect(copied).not.toContain("Unselected sibling");
  });

  it("copies two thousand command atoms without dropping or reordering keys", () => {
    const source = Array.from(
      { length: 2000 },
      (_, index) => `Item ${index}: \\ref{key:${index}}.`,
    ).join(" ");
    const copied = latexSelectionClipboard(select(source));
    expect(copied).toBe(source);
    expect([...copied.matchAll(/\\ref\{key:(\d+)\}/gu)].map((match) => Number(match[1]))).toEqual(
      Array.from({ length: 2000 }, (_, index) => index),
    );
  });
});

describe("whole blocks on the clipboard", () => {
  const source = "Alpha   word % note\r\n and \\ref{sec:one} beta.\n\n% between\nNext.";
  const projection = projectLatexVisualDocument(source);
  const doc = schema.nodeFromJSON(projection.content);
  const first = doc.child(0).nodeSize;

  it("copies a whole paragraph as its exact source, comments and spacing included", () => {
    expect(latexSelectedBlocksSource(doc, 1, first - 1, projection, source)).toBe(
      "Alpha   word % note\r\n and \\ref{sec:one} beta.",
    );
  });

  it("copies the source between whole blocks", () => {
    expect(latexSelectedBlocksSource(doc, 0, doc.content.size, projection, source)).toBe(source);
    // A paragraph and the list after it, selected to the last item's last character: the
    // copy held four plain paragraphs and no list.
    const listed = "Before.\n\n\\begin{itemize}\n\\item One\n\\item Two\n\\end{itemize}";
    const listProjection = projectLatexVisualDocument(listed);
    const listDoc = schema.nodeFromJSON(listProjection.content);
    let lastCharacter = 0;
    listDoc.descendants((node, position) => {
      if (node.isText) lastCharacter = position + node.nodeSize;
    });
    expect(latexSelectedBlocksSource(listDoc, 1, lastCharacter, listProjection, listed)).toBe(
      listed,
    );
  });

  it("leaves a selection that cuts into a block to the serializer", () => {
    expect(latexSelectedBlocksSource(doc, 2, first - 1, projection, source)).toBeNull();
    expect(latexSelectedBlocksSource(doc, 1, first + 2, projection, source)).toBeNull();
    const display = document("First.\n\n\\[x+1\\]\n\nLast.");
    const slice = TextSelection.create(display, 2, 12).content();
    expect(latexSelectionClipboard(slice)).toBe("irst.\n\n\\[\nx+1\n\\]\n\nLa");
  });

  it("never reads blocks against source they were not read from", () => {
    expect(latexSelectedBlocksSource(doc, 1, first - 1, projection, `${source} `)).toBeNull();
    const edited = schema.nodeFromJSON(projectLatexVisualDocument("Alpha.\n\nNext.").content);
    expect(latexSelectedBlocksSource(edited, 1, 7, projection, source)).toBeNull();
  });
});

describe("pasted LaTeX", () => {
  const setup = "\\documentclass{article}\n\\usepackage{todonotes}\n\\begin{document}\n";

  it("refuses LaTeX Visual would lock or keep as source instead of escaping it", () => {
    expect(latexClipboardContent(String.raw`\todo{X}`, setup)).toBe("source");
    expect(latexClipboardContent(String.raw`\mbox{x}`, setup)).toBe("source");
    expect(latexClipboardContent(String.raw`\newcommand{\zoo}{Z}`, setup)).toBe("source");
    expect(latexClipboardContent(String.raw`C:\Users\foo`, setup)).toBe("source");
  });

  it("pastes supported LaTeX as content and plain text as text", () => {
    expect(latexClipboardContent(String.raw`\textbf{x} y`, setup)).toEqual([
      {
        type: "paragraph",
        attrs: { sourceId: null },
        content: [
          { type: "text", text: "x", marks: [{ type: "bold" }] },
          { type: "text", text: " y" },
        ],
      },
    ]);
    expect(latexClipboardContent("plain words", setup)).toBeNull();
    expect(latexClipboardContent("costs $5", setup)).toBeNull();
  });

  it("pastes text from elsewhere as typed unless it holds a complete formula", () => {
    // The review's probe: the percent sign started a comment and hid the rest.
    expect(latexClipboardContent("Save 10% on $50", setup, true)).toBeNull();
    expect(latexClipboardContent("From $5 to $10", setup, true)).toBeNull();
    // A path after the percent sign: as LaTeX the page would show only "the 5".
    expect(latexClipboardContent(" the 5% level of C:\\data and more", setup, true)).toBeNull();
    expect(latexClipboardContent("Area $x^2$ here", setup, true)).toEqual([
      expect.objectContaining({ type: "paragraph" }),
    ]);
  });

  it("pastes a Windows path from elsewhere as typed", () => {
    // The review's probes: one was refused, the other became C:æø.
    for (const path of [String.raw`C:\Users\foo`, String.raw`C:\ae\o`])
      expect(latexClipboardContent(path, setup, true), path).toBeNull();
    expect(latexClipboardContent("C:\\Users\\foo\n\\todo{X}", setup, true)).toBe("source");
  });

  it("refuses a note or piece that ordinary deletion could not remove", () => {
    // The review's probes: the planner accepted each and refused deleting it again.
    for (const piece of [
      String.raw`\marginpar{check}`,
      String.raw`\footnotemark[7]`,
      String.raw`\footnotetext[2]{note}`,
      String.raw`\marginpar{\todo{check}}`,
    ])
      expect(latexClipboardContent(piece, setup), piece).toBe("source");
    const slides = "\\documentclass{beamer}\n\\begin{document}\n\\begin{frame}\n";
    expect(latexClipboardContent(String.raw`A \pause B`, slides)).toBe("source");
  });

  it("refuses LaTeX whose bytes it would not write back as they are", () => {
    // The review's probe: the comment was dropped, the spaces collapsed and \textit respelled.
    expect(latexClipboardContent("A  \\textit{kept} % comment\nB.", setup)).toBe("source");
    expect(latexClipboardContent("Save 10% on $50", setup)).toBe("source");
  });
});

describe("pasted LaTeX written as its own bytes", () => {
  const source = "\\documentclass{article}\n\\begin{document}\nX\n\nY\n\\end{document}\n";
  /** Pastes `bytes` at the start of Y: the marker typed there finds the place. */
  const paste = (bytes: string, document = source, setup = document, root: string | null = null) =>
    pasted(bytes, document, setup, root, (edit) =>
      applyDocumentSourcePatches(edit.source, edit.patches),
    );
  function pasted<T>(
    bytes: string,
    source: string,
    setup: string,
    root: string | null,
    read: (edit: LatexSourceEdit) => T,
  ) {
    const projection = projectLatexVisualDocument(source, 0, setup);
    const blocks = latexClipboardBlocks(bytes, setup);
    if (!Array.isArray(blocks)) return blocks;
    const at = (text: (y: JSONContent[]) => JSONContent[]) => {
      const content = structuredClone(projection.content);
      const block = content.content![1]!;
      const y = block.type === "paragraph" ? block : block.content![0]!;
      y.content = text(y.content ?? []);
      return content;
    };
    const typed = applyLatexVisualDocumentChange(
      source,
      projection,
      at((y) => [{ type: "text", text: LATEX_PASTE_MARKER }, ...y]),
      { setupSource: setup },
    );
    const edit = latexExactPasteEdit(
      bytes,
      setup,
      typed?.edit ?? null,
      blocks[0]!.content ?? [],
      root,
    );
    return edit && read(edit);
  }

  it.each(["theorem", "frame"])(
    "keeps the pasted bytes inside a %s without hiding the following text",
    (env) => {
      const setup =
        env === "frame"
          ? "\\documentclass{beamer}"
          : "\\documentclass{article}\n\\newtheorem{theorem}{Theorem}";
      const document = `${setup}\n\\begin{document}\nX\n\n\\begin{${env}}\nY\n\\end{${env}}\n\\end{document}\n`;
      const bytes = "\\emph{New}  text";
      expect(paste(bytes, document)).toBe(document.replace("\nY", `\n${bytes}Y`));
      expect(paste(bytes + " % comment", document)).toBeNull();
    },
  );

  it("pastes a paragraph Visual would respell as the bytes that were copied", () => {
    // The review's probe: a cut paragraph with \textit moves by paste.
    expect(paste(String.raw`A \textit{word}.`)).toBe(
      source.replace("\nY\n", `\n${String.raw`A \textit{word}.`}Y\n`),
    );
    expect(paste("A  \\textit{kept} % comment\nB.")).toBe(
      source.replace("\nY\n", "\nA  \\textit{kept} % comment\nB.Y\n"),
    );
  });

  it("adds the packages the pasted bytes need", () => {
    // The review's probes: hyperref was missing after an exact paste.
    const article = source.replace("\\begin{document}", "\\usepackage{amsmath}\n\\begin{document}");
    for (const bytes of [
      "X  \\href{https://x.org}{link}",
      "\\textit{X} \\href{https://x.org}{link}",
    ])
      expect(paste(bytes, article), bytes).toBe(
        article
          .replace("\\usepackage{amsmath}\n", "\\usepackage{amsmath}\n\\usepackage{hyperref}\n")
          .replace("\nY\n", `\n${bytes}Y\n`),
      );
    // A file whose preamble is its root's: the root gains it, or the paste is refused.
    const body = "X\n\nY\n";
    const root = "\\documentclass{article}\n\\begin{document}\n\\input{body}\n\\end{document}\n";
    const bytes = "X  \\href{https://x.org}{link}";
    expect(
      pasted(bytes, body, root, root, (edit) =>
        applyDocumentSourcePatches(edit.root!.source, edit.root!.patches),
      ),
    ).toBe(root.replace("\\begin{document}", "\\usepackage{hyperref}\n\\begin{document}"));
    expect(paste(bytes, body, root, null)).toBeNull();
  });

  it("refuses bytes the destination would read otherwise, and a definition", () => {
    // A comment at the end would hide Y.
    expect(paste(String.raw`A \textit{word}. % note`)).toBeNull();
    expect(latexClipboardBlocks(String.raw`\setcounter{section}{3}`, source)).toBe("source");
  });

  it("pastes a locked note or piece whole, as the bytes that were cut", () => {
    // The review's probe: a cut note could not go back in.
    for (const piece of [
      String.raw`\marginpar{R}`,
      String.raw`\footnotemark[3]`,
      String.raw`\footnotetext{N}`,
      String.raw`\mbox{x}`,
    ])
      expect(paste(piece), piece).toBe(source.replace("\nY\n", `\n${piece}Y\n`));
    // Before a letter it would read as another command.
    expect(paste(String.raw`\footnotemark`)).toBeNull();
  });
});

describe("a body definition between partial paragraphs", () => {
  it("copies the definition whole and refuses a cut", () => {
    const doc = document(String.raw`Before.

\setcounter{section}{3}

After.`);
    // From "fore." through "Afte".
    const slice = TextSelection.create(doc, 3, 15).content();
    expect(latexSelectionClipboard(slice)).toBe("fore.\n\n\\setcounter{section}{3}\n\nAfte");
    expect(latexSelectionHoldsProtectedSource(slice)).toBe(true);
  });
});

it("reserves existing and unresolved keys and rewrites references only in the pasted copy", () => {
  const equation = "\\begin{equation}\\label{eq:x}x=1\\end{equation}";
  const paper = equation + "\n\nSee \\ref{eq:x} and \\ref{eq:x-copy}.";
  const payload = "See \\eqref{eq:x}.\n\n" + equation;
  expect(latexEquationPasteSource(payload, paper, paper, () => "")).toBe(
    payload.replaceAll("eq:x", "eq:x-copy-2"),
  );
  expect(latexEquationPasteSource(payload, paper, paper, () => equation)).toBe(payload);
  const section = "\\section{Example}\\label{eq:x}";
  expect(latexEquationPasteSource(section, paper, paper, () => "")).toBe(section);
});

it.each(["alignat", "alignat*"])("copies %s with its required pair count", (env) => {
  const original = "\\begin{" + env + "}{2}a&=b&c&=d\\end{" + env + "}";
  const { attributes } = latexMathClipboardSource(original)!;
  for (const selection of ["a", attributes.tex]) {
    const copy = copiedMathFieldSource(attributes, selection, true);
    expect(copy).toContain("\\begin{" + env + "}{2}");
    expect(latexMathClipboardSource(copy)?.attributes.tex.trim()).toBe(selection.trim());
  }
});
