import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { latexBodyDefinitions } from "./latexDocumentMacros";
import {
  applyLatexVisualDocumentChange,
  isLatexBodyDefinition,
  projectLatexVisualDocument,
} from "./latexVisualDocument";

const document = (body: string, preamble = "") =>
  `\\documentclass{article}\n${preamble}\\begin{document}\n${body}\n\\end{document}\n`;

// The shape of a venue sample: one body redefinition before the whole paper.
const venueSample = document(String.raw`\title{A Sample Paper}
\author{Ada Lovelace}
\renewcommand{\shortauthors}{Lovelace et al.}
\maketitle

\section{Introduction}
Analytical engines weave algebraic patterns.

\section{Method}
We count \emph{every} punched card.

\begin{itemize}
\item One
\item Two
\end{itemize}`);

const replaceText = (content: JSONContent, from: string, to: string): JSONContent =>
  JSON.parse(JSON.stringify(content).replace(from, to)) as JSONContent;

describe("body definitions", () => {
  it("reads literal definitions and refuses everything else", () => {
    expect(latexBodyDefinitions(String.raw`\renewcommand{\shortauthors}{A et al.}`)).toEqual([
      { kind: "command", name: "shortauthors", args: 0, optional: false, body: "A et al." },
    ]);
    expect(
      latexBodyDefinitions(String.raw`\newcommand*{\pair}[2][x]{(#1,#2)} % note
\def\twice#1{#1#1}
\let\oldpair=\pair
\DeclareMathOperator*{\argmax}{arg\,max}
\newenvironment{aside}{\begin{quote}}{\end{quote}}`),
    ).toMatchObject([
      { name: "pair", args: 1, optional: true },
      { name: "twice", args: 1 },
      { name: "oldpair", args: null, body: "\\pair" },
      { name: "argmax", args: 0 },
      { kind: "environment", name: "aside" },
    ]);
    for (const source of [
      String.raw`\def\x#1.{#1}`,
      String.raw`\gdef\x{y}`,
      "\\catcode`\\@=11",
      String.raw`\newcommand{\x}{\def\y{z}}`,
      String.raw`\newcommand{\x}{y} and some text`,
      String.raw`\global\let\x\y`,
    ])
      expect(latexBodyDefinitions(source), source).toBeNull();
  });

  it("keeps the rest of a paper editable after a local redefinition", () => {
    const projection = projectLatexVisualDocument(venueSample);
    expect(projection.rawBlocks).toBe(0);
    const definition = projection.blocks.find((block) => isLatexBodyDefinition(block.node))!;
    expect(definition.source).toBe(String.raw`\renewcommand{\shortauthors}{Lovelace et al.}`);
    expect(definition.node.attrs?.kind).toBe("documentCommand");
    expect(projection.blocks.every((block) => block.editable)).toBe(true);
    // Opening and saving without an edit writes nothing.
    expect(
      applyLatexVisualDocumentChange(venueSample, projection, projection.content)?.edit.patches,
    ).toEqual([]);
  });

  it("falls back only for the blocks that use a defined name", () => {
    const source = document(String.raw`First paragraph.

\newcommand{\R}{\mathbb{R}}

The reals $\R$ are complete.

Plain text stays editable.`);
    const projection = projectLatexVisualDocument(source);
    expect(projection.blocks.map((block) => block.node.type)).toEqual([
      "paragraph",
      "latexRichPreview",
      "latexRawBlock",
      "paragraph",
    ]);
    expect(projection.blocks[2]!.editable).toBe(false);
  });

  it("treats a preamble macro that mentions a body name as opaque too", () => {
    const source = document(
      String.raw`\renewcommand{\basis}{e}

Use \vect{x} here.

Plain text.`,
      String.raw`\newcommand{\vect}[1]{\mathbf{#1}\basis}
`,
    );
    const projection = projectLatexVisualDocument(source);
    expect(projection.blocks[1]!.node.type).toBe("latexRawBlock");
    expect(projection.blocks[2]!.node.type).toBe("paragraph");
  });

  it("keeps today's rule for global definitions", () => {
    for (const definition of [
      String.raw`\renewcommand{\section}[1]{#1}`,
      "\\catcode`\\|=13",
      String.raw`\def\x#1.{#1}`,
      String.raw`\gdef\x{y}`,
      String.raw`\renewcommand{\thesection}{A}`,
      String.raw`\renewenvironment{itemize}{}{}`,
    ]) {
      const projection = projectLatexVisualDocument(document(`Before.\n\n${definition}\n\nAfter.`));
      expect(projection.blocks.at(-1)!.node.type, definition).toBe("latexRawBlock");
    }
  });

  it("changes only the edited bytes before and after a definition", () => {
    const projection = projectLatexVisualDocument(venueSample);
    for (const [from, to] of [
      ["A Sample Paper", "A New Paper"],
      ["algebraic patterns", "algebraic flowers"],
    ] as const) {
      const changed = applyLatexVisualDocumentChange(
        venueSample,
        projection,
        replaceText(projection.content, from, to),
      );
      expect(changed?.source, from).toBe(venueSample.replace(from, to));
    }
  });

  it("never changes a definition as part of another edit", () => {
    const source = document(String.raw`One.

\newcommand{\R}{\mathbb{R}}

Two.`);
    const projection = projectLatexVisualDocument(source);
    const content = projection.content.content!;
    // Joining the paragraphs around it would drop the definition: refused.
    expect(
      applyLatexVisualDocumentChange(source, projection, {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "One.Two." }] }],
      }),
    ).toBeNull();
    // An edited copy of its source is not accepted through the transaction path.
    expect(
      applyLatexVisualDocumentChange(source, projection, {
        type: "doc",
        content: [
          content[0]!,
          { ...content[1]!, attrs: { ...content[1]!.attrs, raw: "\\newcommand{\\R}{x}" } },
          content[2]!,
        ],
      }),
    ).toBeNull();
  });

  it("deletes a definition on its own and rereads the names it defined", () => {
    const source = document(String.raw`One.

\newcommand{\R}{\mathbb{R}}

Two $\R$.`);
    const projection = projectLatexVisualDocument(source);
    const content = projection.content.content!;
    const changed = applyLatexVisualDocumentChange(source, projection, {
      type: "doc",
      content: [content[0]!, content[2]!],
    })!;
    expect(changed.source).toBe(document("One.\n\nTwo $\\R$."));
    // \R is now an ordinary unknown math command, drawn by the formula field.
    expect(changed.projection.blocks.at(-1)!.node.type).toBe("paragraph");
  });

  it("edits the definition through its source like any other source block", () => {
    const source = document(String.raw`\newcommand{\R}{\mathbb{R}}

Text.`);
    const projection = projectLatexVisualDocument(source);
    const block = projection.blocks[0]!;
    const replaced =
      source.slice(0, block.from) + "\\newcommand{\\C}{\\mathbb{C}}" + source.slice(block.to);
    expect(projectLatexVisualDocument(replaced).blocks[0]!.source).toBe(
      "\\newcommand{\\C}{\\mathbb{C}}",
    );
  });
});
