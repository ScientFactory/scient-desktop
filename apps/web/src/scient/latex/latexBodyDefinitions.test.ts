import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { latexBodyDefinitionRun } from "./latexDocumentMacros";
import { invertLatexSourcePatches } from "./latexSourceEditPlan";
import {
  applyLatexVisualDocumentChange,
  isLatexBodyDefinition,
  projectLatexSourceEdit,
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
    const shortauthors = String.raw`\renewcommand{\shortauthors}{A et al.}`;
    expect(latexBodyDefinitionRun(shortauthors)).toEqual({
      definitions: [{ name: "shortauthors", args: 0, body: "A et al." }],
      end: shortauthors.length,
    });
    expect(
      latexBodyDefinitionRun(String.raw`\newcommand*{\pair}[2]{(#1,#2)}
\def\twice#1{#1#1}`)?.definitions,
    ).toEqual([
      { name: "pair", args: 2, body: "(#1,#2)" },
      { name: "twice", args: 1, body: "#1#1" },
    ]);
    for (const source of [
      String.raw`\def\x#1.{#1}`,
      String.raw`\gdef\x{y}`,
      String.raw`\providecommand{\x}{y}`,
      String.raw`\let\x\y`,
      String.raw`\newcommand{\x}[1][d]{#1}`,
      String.raw`\newcommand{\x}{\def\y{z}}`,
      String.raw`\newcommand{\x}{#2}`,
      String.raw`\newenvironment{aside}{}{}`,
    ])
      expect(latexBodyDefinitionRun(source), source).toBeNull();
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
      "paragraph",
      "paragraph",
    ]);
    // The formula reads the body definition, so it stays exact source inside its paragraph.
    expect(projection.blocks[2]!.node.content).toContainEqual({
      type: "latexInlineCommand",
      attrs: { name: "source", argument: "", linkText: "", raw: "$\\R$" },
    });
    expect(projection.rawBlocks).toBe(0);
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
    expect(projection.blocks[1]!.node.content).toContainEqual({
      type: "latexInlineCommand",
      attrs: { name: "source", argument: "\\vect", linkText: "m", raw: "\\vect{x}" },
    });
    expect(projection.blocks[2]!.node.type).toBe("paragraph");
    // A use the piece grammar cannot bound keeps its block as source.
    const unbounded = projectLatexVisualDocument(
      source.replace("Use \\vect{x} here.", "Use \\vect x here."),
    );
    expect(unbounded.blocks[1]!.node.type).toBe("latexRawBlock");
  });

  it("keeps today's rule for global definitions", () => {
    for (const definition of [
      String.raw`\renewcommand{\section}[1]{#1}`,
      "\\catcode`\\|=13",
      String.raw`\def\x#1.{#1}`,
      String.raw`\gdef\x{y}`,
      String.raw`\renewcommand{\thesection}{A}`,
      String.raw`\renewenvironment{itemize}{}{}`,
      String.raw`\newenvironment{aside}{\begin{quote}}{\end{quote}}`,
      String.raw`\let\x\bfseries`,
      String.raw`\let\heading\section`,
      String.raw`\newcommand{\strong}{\bfseries}`,
      String.raw`\newcommand{\open}{\begin{center}}`,
      String.raw`\newcommand{\big}{\Large}`,
      String.raw`\newcommand{\count}{\setcounter{section}{3}}`,
      String.raw`\newcommand{\x}{y} trailing text`,
      String.raw`{\gdef\x{y}}`,
    ]) {
      const projection = projectLatexVisualDocument(document(`Before.\n\n${definition}\n\nAfter.`));
      expect(projection.blocks.at(-1)!.node.type, definition).toBe("latexRawBlock");
    }
  });

  it("changes only the edited bytes before and after a definition", () => {
    const projection = projectLatexVisualDocument(venueSample);
    const content = projection.content.content!;
    const title = content.findIndex((node) => node.attrs?.kind === "title");
    const retitled = applyLatexVisualDocumentChange(venueSample, projection, {
      type: "doc",
      content: content.map((node, index) =>
        index === title ? { ...node, attrs: { ...node.attrs, title: "A New Paper" } } : node,
      ),
    });
    expect(retitled?.source).toBe(venueSample.replace("A Sample Paper", "A New Paper"));
    const changed = applyLatexVisualDocumentChange(
      venueSample,
      projection,
      replaceText(projection.content, "algebraic patterns", "algebraic flowers"),
    );
    expect(changed?.source).toBe(venueSample.replace("algebraic patterns", "algebraic flowers"));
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

  it("refuses to delete a definition through Visual", () => {
    const source = document(String.raw`One.

\newcommand{\R}{\mathbb{R}}

Two.`);
    const projection = projectLatexVisualDocument(source);
    const content = projection.content.content!;
    expect(
      applyLatexVisualDocumentChange(source, projection, {
        type: "doc",
        content: [content[0]!, content[2]!],
      }),
    ).toBeNull();
    // Moving it is a deletion and an insertion: refused too.
    expect(
      applyLatexVisualDocumentChange(source, projection, {
        type: "doc",
        content: [content[1]!, content[0]!, content[2]!],
      }),
    ).toBeNull();
  });

  it("splits a definition line out of the block around it", () => {
    const source = document(String.raw`\affiliation{Analytical Society}
\email{ada@example.org}
\renewcommand{\shortauthors}{Lovelace et al.}
\maketitle

Text.`);
    const projection = projectLatexVisualDocument(source);
    const definition = projection.blocks.find((block) => isLatexBodyDefinition(block.node))!;
    expect(definition.source).toBe(String.raw`\renewcommand{\shortauthors}{Lovelace et al.}`);
    expect(projection.blocks.at(-1)!.node.type).toBe("paragraph");
    expect(
      applyLatexVisualDocumentChange(source, projection, projection.content)?.edit.patches,
    ).toEqual([]);
    const changed = applyLatexVisualDocumentChange(
      source,
      projection,
      replaceText(projection.content, "Text.", "New text."),
    );
    expect(changed?.source).toBe(source.replace("Text.", "New text."));
  });

  it("keeps today's rule for a definition inside a paragraph", () => {
    const projection = projectLatexVisualDocument(
      document(String.raw`Some words
\newcommand{\R}{\mathbb{R}}
more words.

After.`),
    );
    expect(projection.blocks.at(-1)!.node.type).toBe("latexRawBlock");
  });

  it("classifies a later use the same way after an edit as on reopening", () => {
    const source = document(String.raw`\newcommand{\R}{\mathbb{R}}

Plain.`);
    const projection = projectLatexVisualDocument(source);
    const content = projection.content.content!;
    // A formula using the defined name, inserted the way paste or the math field does.
    const changed = applyLatexVisualDocumentChange(source, projection, {
      type: "doc",
      content: [
        content[0]!,
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Plain " },
            { type: "latexInlineMath", attrs: { tex: String.raw`\R` } },
            { type: "text", text: "." },
          ],
        },
      ],
    });
    // The whole document is revalidated: the use reads as source, so the edit is refused
    // rather than shown as a formula that reopens differently.
    expect(changed).toBeNull();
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

describe("edits in a paper with a body definition", () => {
  const paragraph = `Alpha ${"plain text ".repeat(45)}end.`;
  const appendX = (content: JSONContent, index: number): JSONContent => {
    const blocks = content.content!.slice();
    const text = blocks[index]!.content![0]!;
    blocks[index] = { ...blocks[index]!, content: [{ ...text, text: `${text.text}x` }] };
    return { ...content, content: blocks };
  };
  const reading = (blocks: ReturnType<typeof projectLatexVisualDocument>["blocks"]) =>
    blocks.map((block) => [block.from, block.to, block.editable, block.node.type]);

  // regression: one inert definition made every edit reread the whole paper (0.5 s at 1 MB).
  it("checks an ordinary edit locally and reads every block as reopening does", () => {
    const source = document(
      [
        String.raw`\newcommand{\zoo}{Z}`,
        String.raw`Uses \zoo{} here.`,
        ...Array.from({ length: 200 }, () => paragraph),
      ].join("\n\n"),
    );
    const projection = projectLatexVisualDocument(source);
    const at = projection.blocks[100]!.from + paragraph.length;
    const changed = applyLatexVisualDocumentChange(
      source,
      projection,
      appendX(projection.content, 100),
    );
    expect(changed?.source).toBe(`${source.slice(0, at)}x${source.slice(at)}`);
    expect(reading(changed!.projection.blocks)).toEqual(
      reading(projectLatexVisualDocument(changed!.source).blocks),
    );
    // Blocks before the edit were not reread: a whole reread builds every block anew.
    expect(changed!.projection.blocks[50]).toBe(projection.blocks[50]);
    // Undo goes through the explicit source path and reads the same way.
    const undone = projectLatexSourceEdit(
      {
        source: changed!.source,
        patches: invertLatexSourcePatches(source, changed!.edit.patches),
      },
      projection.content,
      changed!.source,
      changed!.projection,
    );
    expect(undone?.source).toBe(source);
    expect(reading(undone!.projection.blocks)).toEqual(reading(projection.blocks));
    expect(undone!.projection.blocks[50]).toBe(changed!.projection.blocks[50]);
  });

  it("checks a split next to the definition against the definition's reading", () => {
    const source = document(String.raw`\newcommand{\zoo}{Z}

One two.

Three.`);
    const projection = projectLatexVisualDocument(source);
    const content = projection.content.content!;
    const changed = applyLatexVisualDocumentChange(source, projection, {
      type: "doc",
      content: [
        content[0]!,
        { type: "paragraph", content: [{ type: "text", text: "One" }] },
        { type: "paragraph", content: [{ type: "text", text: "two." }] },
        content[2]!,
      ],
    });
    expect(changed?.source).toBe(
      document(String.raw`\newcommand{\zoo}{Z}

One

two.

Three.`),
    );
    expect(reading(changed!.projection.blocks)).toEqual(
      reading(projectLatexVisualDocument(changed!.source).blocks),
    );
  });
});
