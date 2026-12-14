import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { typeInTitleField } from "./latexTitleBlock.testkit";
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
    expect(latexBodyDefinitionRun(shortauthors + "\n\\def\\next{again}", 0, 1)).toEqual({
      definitions: [{ name: "shortauthors", args: 0, body: "A et al." }],
      end: shortauthors.length,
    });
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

  it("keeps today's rule for definitions that change how TeX reads what follows", () => {
    for (const definition of [
      "\\catcode`\\|=13",
      String.raw`\renewenvironment{itemize}{}{}`,
      String.raw`\newenvironment{aside}{\begin{quote}}{\end{quote}}`,
      String.raw`\renewcommand{\par}{}`,
      String.raw`\newcommand{\count}{\setcounter{section}{3}}`,
      String.raw`\newcommand{\x}{y} trailing text`,
      // Internal names, unless the run only keeps a copy it restores from.
      String.raw`\makeatletter\def\@sect{}\makeatother`,
      String.raw`\def\@sect{}`,
      // A \makeatletter left open.
      String.raw`\makeatletter\let\ps@plain\ps@empty`,
    ]) {
      const projection = projectLatexVisualDocument(document(`Before.\n\n${definition}\n\nAfter.`));
      expect(projection.blocks.at(-1)!.node.type, definition).toBe("latexRawBlock");
    }
    // A name the document changes is its own: only its calls stay as written (Rule T).
    for (const [definition, call] of [
      [String.raw`\renewcommand{\section}[1]{#1}`, String.raw`\section{Secret.}`],
      [String.raw`\let\item\relax`, String.raw`\begin{itemize}\item Secret.\end{itemize}`],
      [String.raw`{\gdef\x{y}}`, String.raw`A \x{} Secret.`],
    ])
      expect(
        projectLatexVisualDocument(document(`Before.\n\n${definition}\n\n${call}\n\nAfter.`))
          .blocks.slice(2)
          .map((block) => block.node.type),
        definition,
      ).toEqual(["latexRawBlock", "paragraph"]);
  });

  it("ends the drawing at the first use of a definition Visual cannot bound", () => {
    for (const [definition, use] of [
      [String.raw`\def\x#1.{#1}`, String.raw`\x a.`],
      [String.raw`\gdef\x{y}`, String.raw`\x`],
      [String.raw`\let\x\bfseries`, String.raw`\x`],
      [String.raw`\let\heading\section`, String.raw`\heading{A}`],
      [String.raw`\newcommand{\strong}{\bfseries}`, String.raw`\strong`],
      [String.raw`\newcommand{\open}{\begin{center}}`, String.raw`\open`],
      [String.raw`\newcommand{\tf}[1][{}]{\textbf{#1}}`, String.raw`\tf[x]`],
      [String.raw`\providecommand{\keywords}[1]{\textbf{#1}}`, String.raw`\keywords{a}`],
    ]) {
      const source = document(`Before.\n\n${definition}\n\nMiddle.\n\nA ${use} b.\n\nAfter.`);
      const projection = projectLatexVisualDocument(source);
      expect(
        projection.blocks.map((block) => block.node.type),
        definition,
      ).toEqual(["paragraph", "latexRichPreview", "paragraph", "latexRawBlock", "latexRawBlock"]);
      expect(projection.blocks[1]!.source, definition).toBe(definition);
      expect(
        applyLatexVisualDocumentChange(source, projection, projection.content)?.edit.patches,
        definition,
      ).toEqual([]);
    }
  });

  it("keeps the paper after a supplement's counter changes", () => {
    const supplement = String.raw`\clearpage
\setcounter{figure}{0} % restart
\setcounter{equation}{0}
\renewcommand{\thefigure}{S\arabic{figure}}
\renewcommand{\theequation}{S\arabic{equation}}
\section{Supplement}
Figure~\thefigure{} shows   more.

\section{Methods}
Plain.`;
    for (const source of [document(supplement), document(supplement).replaceAll("\n", "\r\n")]) {
      const projection = projectLatexVisualDocument(source);
      expect(projection.rawBlocks).toBe(0);
      const definition = projection.blocks.find((block) => isLatexBodyDefinition(block.node))!;
      expect(definition.source.replaceAll("\r\n", "\n"))
        .toBe(String.raw`\setcounter{figure}{0} % restart
\setcounter{equation}{0}
\renewcommand{\thefigure}{S\arabic{figure}}
\renewcommand{\theequation}{S\arabic{equation}}`);
      expect(projection.blocks.every((block) => block.editable)).toBe(true);
      expect(
        applyLatexVisualDocumentChange(source, projection, projection.content)?.edit.patches,
      ).toEqual([]);
      // Typing after it changes only the typed bytes; the use of \thefigure stays a piece.
      expect(
        applyLatexVisualDocumentChange(
          source,
          projection,
          replaceText(projection.content, "Plain.", "Plain words."),
        )?.source,
      ).toBe(source.replace("Plain.", "Plain words."));
      expect(
        applyLatexVisualDocumentChange(
          source,
          projection,
          replaceText(projection.content, " shows", " now shows"),
        )?.source,
      ).toBe(source.replace(" shows", " now shows"));
    }
  });

  it("numbers nothing after a run that changes a counter", () => {
    const contents = (body: string) =>
      projectLatexVisualDocument(document(`\\tableofcontents\n\n${body}`)).content.content![0]!
        .attrs?.tocEntries as { number: string; title: string }[];
    expect(
      contents(String.raw`\section{A}

\renewcommand*{\thesection}{S\arabic{section}}

\section{B}`).map((entry) => entry.number),
    ).toEqual(["1", ""]);
    expect(
      contents(String.raw`\section{A}

\renewcommand{\abstractname}{Summary}

\section{B}`).map((entry) => entry.number),
    ).toEqual(["1", "2"]);
  });

  it("numbers nothing after a counter format split by a comment", () => {
    const projection = projectLatexVisualDocument(
      document(String.raw`\tableofcontents

\section{A}

\renewcommand*%
{\thesection}{S\arabic{section}}

\section{B}`),
    );
    const entries = projection.content.content![0]!.attrs?.tocEntries as { number: string }[];
    expect(entries.map((entry) => entry.number)).toEqual(["1", ""]);
  });

  it("reads names that only shape presentation as pieces", () => {
    for (const definition of [
      String.raw`\renewcommand{\abstractname}{Executive Summary}`,
      String.raw`\renewcommand{\bibname}{\textbf{References}}`,
      String.raw`\renewcommand{\labelenumi}{[H\theenumi]}`,
      String.raw`\renewcommand{\chaptermark}[1]{\markboth{#1}{}}`,
      String.raw`\renewcommand*{\arraystretch}{1.3}`,
      String.raw`\def\figurename{Fig.}`,
      String.raw`\let\cleardoublepage\clearpage`,
      String.raw`\makeatletter\let\ps@plain\ps@empty\makeatother`,
      String.raw`\makeatletter
\def\toclevel@chapter{-1}
\makeatother`,
      String.raw`\DeclareMathOperator{\rank}{rank}`,
      String.raw`\setcounter{page}{3}`,
    ]) {
      const source = document(
        `${definition}\n\\begin{abstract}\nShort.\n\\end{abstract}\n\n\\section{One}\n\nText.`,
      );
      const projection = projectLatexVisualDocument(source);
      expect(projection.rawBlocks, definition).toBe(0);
      expect(projection.blocks[0]!.source, definition).toBe(definition);
      expect(isLatexBodyDefinition(projection.blocks[0]!.node), definition).toBe(true);
    }
  });

  it("keeps a copy a run restores from, and the switches inside its group", () => {
    const run = String.raw`\makeatletter
\let\orig@cleardoublepage\cleardoublepage
\let\cleardoublepage\clearpage
\frontmatter
\let\cleardoublepage\orig@cleardoublepage
\makeatother`;
    const source = document(`${run}\n\\pagenumbering{roman}\n\n\\chapter{One}\n\nText.`);
    const projection = projectLatexVisualDocument(source);
    expect(projection.rawBlocks).toBe(0);
    expect(projection.blocks[0]!.source).toBe(run);
    // A restored command is the class's own again: a later \clearpage is a page break.
    const restored = projectLatexVisualDocument(
      document(String.raw`\makeatletter
\let\orig@clearpage\clearpage
\let\clearpage\relax
\let\clearpage\orig@clearpage
\makeatother

\clearpage`),
    );
    expect(restored.blocks.map((block) => block.node.attrs?.kind)).toEqual([
      "documentCommand",
      "pagebreak",
    ]);
  });

  it("leaves a definition inside a group with its group", () => {
    const source = document(String.raw`\begingroup
  \makeatletter\let\ps@plain\ps@empty\makeatother
  Title page.
\endgroup

Text.`);
    const projection = projectLatexVisualDocument(source);
    expect(projection.blocks.some((block) => isLatexBodyDefinition(block.node))).toBe(false);
    expect(projection.blocks.at(-1)!.node.type).toBe("paragraph");
  });

  it("keeps an operator declared in the body as a piece where it is used", () => {
    const source = document(String.raw`\DeclareMathOperator{\rank}{rank}

The $\rank A$ is two.

Plain.`);
    const projection = projectLatexVisualDocument(source);
    expect(projection.rawBlocks).toBe(0);
    expect(projection.blocks[1]!.node.content).toContainEqual(
      expect.objectContaining({ type: "latexInlineCommand" }),
    );
  });

  it("changes only the edited bytes before and after a definition", () => {
    const projection = projectLatexVisualDocument(venueSample);
    const content = structuredClone(projection.content);
    const title = content.content!.find((node) => node.attrs?.kind === "title")!;
    typeInTitleField(title, "title", "A New Paper");
    const retitled = applyLatexVisualDocumentChange(venueSample, projection, content);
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

describe("what a body definition can reach", () => {
  const kinds = (source: string) =>
    projectLatexVisualDocument(source).blocks.map((block) => block.node.type);

  it("reads a quotation with the definitions in force where it stands", () => {
    const source = document(
      String.raw`\let\qtynum\othernum

\begin{quotation}
Now \qtynum{} cases.
\end{quotation}`,
      String.raw`\newcommand{\qtynum}{12}
\newcommand{\othernum}{25}
`,
    );
    const projection = projectLatexVisualDocument(source);
    // The preamble's 12 is never drawn for a name the body has changed.
    expect(JSON.stringify(projection.content)).not.toContain('"proseMacro"');
    expect(
      applyLatexVisualDocumentChange(source, projection, projection.content)?.edit.patches,
    ).toEqual([]);
  });

  it("stops at a wrapper whose inner command changed its arguments", () => {
    expect(
      kinds(
        document(String.raw`\def\flag{a}
\def\showit{\flag}
\def\flag#1.{}

\showit Secret.

After.`),
      ),
    ).toEqual(["latexRichPreview", "latexRawBlock", "latexRawBlock"]);
  });

  it("stops at a name built with csname or an environment a definition changed", () => {
    expect(
      kinds(
        document(String.raw`\long\def\hide#1.{}

\csname hide\endcsname

Secret.`),
      ).at(-1),
    ).toBe("latexRawBlock");
    expect(
      kinds(
        document(String.raw`\let\itemize\enumerate
\let\enditemize\endenumerate

\begin{itemize}
\item Secret.
\end{itemize}`),
      ).at(-1),
    ).toBe("latexRawBlock");
  });

  it("stops at a counter value that calls a command", () => {
    expect(
      kinds(
        document(String.raw`\newcommand{\startnum}{1\gdef\emph##1{}}
\setcounter{section}{\startnum}

\emph{Secret.}`),
      ).at(-1),
    ).toBe("latexRawBlock");
    // Numbers and counter values are read where they stand.
    expect(
      kinds(
        document(String.raw`\setcounter{section}{\value{figure} + 2}

\emph{Shown.}`),
      ),
    ).toEqual(["latexRichPreview", "paragraph"]);
  });

  it("stops at a running head whose replacement changes definitions", () => {
    expect(
      kinds(
        document(String.raw`\renewcommand{\sectionmark}[1]{\gdef\emph##1{}}

\section{A}

\emph{Secret.}`),
      ).at(-1),
    ).toBe("latexRawBlock");
  });

  it("keeps drawing after a new command that changes state, until it is used", () => {
    const body = (definer: string) =>
      document(`${definer}{\\figcap}[1]{\\def\\kind{figure}\\caption{#1}} % used later\r
\r
Middle words.\r
\r
\\figcap{Shown.}\r
\r
After words.`);
    const source = body(String.raw`\newcommand`);
    expect(kinds(source)).toEqual([
      "latexRichPreview",
      "paragraph",
      "latexRawBlock",
      "latexRawBlock",
    ]);
    const projection = projectLatexVisualDocument(source);
    expect(
      applyLatexVisualDocumentChange(source, projection, structuredClone(projection.content))?.edit
        .patches,
    ).toEqual([]);
    expect(
      applyLatexVisualDocumentChange(
        source,
        projection,
        replaceText(projection.content, "Middle words.", "Middle words, typed."),
      )?.source,
    ).toBe(source.replace("Middle words.", "Middle words, typed."));
    // A redefinition reads the same: an earlier call is checked at its own place (Rule T).
    for (const definer of [String.raw`\renewcommand`, String.raw`\providecommand`])
      expect(kinds(body(definer))).toEqual([
        "latexRichPreview",
        "paragraph",
        "latexRawBlock",
        "latexRawBlock",
      ]);
    expect(
      kinds(
        document(
          String.raw`\newcommand{\caption}[1]{\def\kind{figure}}

Middle words.`,
        ),
      ).at(-1),
    ).toBe("latexRawBlock");
  });

  it("stops at a new command that text before it, a built name or an unread input may call", () => {
    for (const [body, preamble] of [
      [
        String.raw`\title{A\wipe}

\newcommand{\wipe}{\gdef\emph##1{}}

\maketitle

\emph{Secret.}`,
      ],
      [
        String.raw`\AddToHook{env/quote/before}{\wipe}

\newcommand{\wipe}{\gdef\emph##1{}}

\begin{quote}
Q.
\end{quote}

\emph{Secret.}`,
      ],
      [
        String.raw`\newcommand{\wipe}{\gdef\emph##1{}}

\callit

\emph{Secret.}`,
        "\\newcommand{\\callit}{\\csname wipe\\endcsname}\n",
      ],
      [
        String.raw`\newcommand{\wipe}{\gdef\emph##1{}}

\input{\jobname-chapter}

\emph{Secret.}`,
      ],
      // Only the statement's own definer creates the name, not one inside another replacement.
      [
        String.raw`\title{A\wipe}

\def\wipe{\gdef\emph##1{}}
\newcommand{\install}{\newcommand{\wipe}{X}}

\maketitle

\emph{Secret.}`,
      ],
    ] as const)
      expect(kinds(document(body, preamble)).at(-1), body).toBe("latexRawBlock");
  });

  it("keeps drawing after a command held in a box or picture, past its use", () => {
    const body = (definition: string) =>
      document(`${definition} % key icon\r
\r
Press \\enterkey{} to run.\r
\r
After words.`);
    const source = body(
      String.raw`\newcommand{\enterkey}{\raisebox{-1pt}{\includegraphics[height=1em]{keys/enter}}}`,
    );
    expect(kinds(source).at(-1)).toBe("paragraph");
    const projection = projectLatexVisualDocument(source);
    expect(
      applyLatexVisualDocumentChange(source, projection, structuredClone(projection.content))?.edit
        .patches,
    ).toEqual([]);
    expect(
      applyLatexVisualDocumentChange(
        source,
        projection,
        replaceText(projection.content, "After words.", "After words, typed."),
      )?.source,
    ).toBe(source.replace("After words.", "After words, typed."));
    expect(
      kinds(
        body(String.raw`\def\enterkey{\begin{tikzpicture}\draw (0,0) -- (1,0);\end{tikzpicture}}`),
      ).at(-1),
    ).toBe("paragraph");
    // A declaration, a number, or arguments read from what follows can reach past the call.
    for (const definition of [
      String.raw`\newcommand{\enterkey}{\small\fbox{enter}}`,
      String.raw`\newcommand{\enterkey}{\fbox{enter}\label{k}}`,
      String.raw`\newcommand{\enterkey}[2]{\raisebox{-1pt}{\includegraphics{keys/#1}}}`,
      String.raw`\long\def\enterkey#1.{\mbox{}}`,
      String.raw`\newcommand{\enterkey}{\mbox{enter}\global\let\x\relax}`,
    ])
      expect(kinds(body(definition)).at(-1), definition).toBe("latexRawBlock");
  });

  it("stops at a box or picture command that calls a helper not yet read", () => {
    for (const badge of [
      String.raw`\fbox{\wipe}`,
      String.raw`\begin{tikzpicture}\node{\wipe};\end{tikzpicture}`,
    ])
      expect(
        kinds(
          document(`\\newcommand{\\badge}{${badge}}
\\newcommand{\\wipe}{\\gdef\\emph##1{}}

\\badge

\\emph{Secret.}`),
        ).at(-1),
        badge,
      ).toBe("latexRawBlock");
    // A plain TikZ badge makes only the block that uses it source.
    expect(
      kinds(
        document(String.raw`\newcommand{\badge}{\begin{tikzpicture}\node[draw]{B};\end{tikzpicture}}

Press \badge{} here.

After.`),
      ),
    ).toEqual(["latexRichPreview", "latexRawBlock", "paragraph"]);
  });

  it("counts a copy of a changed internal command as no restore", () => {
    expect(
      kinds(
        document(String.raw`\makeatletter
\def\@startsection#1#2#3#4#5#6#7{}
\let\backup\@startsection
\makeatother

\section{Secret}`),
      ).at(-1),
    ).toBe("latexRawBlock");
  });

  it("stops after an argument that a macro passes on without a group", () => {
    for (const call of ["\\applyit{", "\\applyit%\n{"])
      expect(
        kinds(
          document(`\\def\\pass#1{#1}
\\let\\applyit\\pass

${call}\\def\\emph#1{}}

\\emph{Secret.}`),
        ).at(-1),
        call,
      ).toBe("latexRawBlock");
    // A brace group of its own keeps the definition inside it.
    expect(
      kinds(
        document(String.raw`{\def\emph#1{}}

\emph{Shown.}`),
      ).at(-1),
    ).toBe("paragraph");
  });

  it("stops at a copy of a command whose meaning Visual cannot read", () => {
    // The class calls a running head by itself: the copy is judged where it stands.
    expect(
      kinds(
        document(String.raw`\newcommand{\hideit}[1]{\gdef\emph##1{}}
\let\sectionmark\hideit

\section{A}

\emph{Secret.}`),
      ).at(-1),
    ).toBe("latexRawBlock");
    // A copy of a built-in still draws until it is used; copying it again does not use it.
    expect(
      kinds(
        document(String.raw`\let\mybold\bfseries

Middle.

\let\other\mybold

More.`),
      ),
    ).toEqual(["latexRichPreview", "paragraph", "latexRichPreview", "paragraph"]);
  });
});
