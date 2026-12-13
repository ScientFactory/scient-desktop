import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import {
  applyLatexVisualDocumentChange,
  isLatexBodyDefinition,
  latexSourcePieceEdit,
  projectLatexVisualDocument,
  serializeLatexVisualBlock,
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
    // Re-check B4: a written paragraph separates the chip from a Unicode letter too.
    for (const text of ["é", "א", "b"])
      expect(
        serializeLatexVisualBlock({
          type: "paragraph",
          content: [
            { type: "latexInlineCommand", attrs: { name: "source", argument: "", raw: "\\zoo" } },
            { type: "text", text },
          ],
        }),
      ).toBe(`\\zoo{}${text}`);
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

describe("typing beside pieces whose bytes repeat", () => {
  const numbers = String.raw`\newcommand{\NCand}{12}
\newcommand{\NCandLtSeven}{5}
`;
  const typed = (source: string, from: string, to: string) => {
    const projection = projectLatexVisualDocument(source);
    return applyLatexVisualDocumentChange(
      source,
      projection,
      replaceText(projection.content, from, to),
    )?.source;
  };

  it("does not take the start of a longer command for another piece", () => {
    // A paper's own number macros: \NCand is also how \NCandLtSeven begins.
    const source = document(
      String.raw`We found \NCand{} candidates, \NCandLtSeven{} of them faint.`,
      numbers,
    );
    expect(typed(source, "of them faint.", "of them faintX.")).toBe(
      source.replace("faint.", "faintX."),
    );
    expect(pieceEdit(source, 0, String.raw`\NCand`, "")).toBe(
      source.replace(String.raw`\NCand{}`, "{}"),
    );
  });

  it("applies and deletes a chip whose bytes also stand where no chip is", () => {
    // Too long to tell the copies apart on every key; an explicit edit tries them in order.
    const filler = "Plain words fill the paragraph. ".repeat(2500);
    const body = String.raw`${filler}A $x\NCand$, $y\NCand$, $z\NCand$, $w\NCand$, then \NCand{} and \mbox{\NCand} end.`;
    const source = document(body, numbers);
    expect(pieceEdit(source, 0, String.raw`\NCand`, String.raw`\NCandLtSeven`)).toBe(
      source.replace(String.raw`then \NCand{}`, String.raw`then \NCandLtSeven{}`),
    );
    expect(pieceEdit(source, 0, String.raw`\NCand`, "")).toBe(
      source.replace(String.raw`then \NCand{}`, "then {}"),
    );
  });

  it("applies and deletes a chip in a two-column paper", () => {
    const source = `\\documentclass[twocolumn]{article}\n${numbers}\\begin{document}\nWe test \\NCand\\ candidates.\r\n\r\nMore   text.\n\\end{document}\n`;
    expect(pieceEdit(source, 0, String.raw`\NCand`, String.raw`\NCandLtSeven`)).toBe(
      source.replace(String.raw`\NCand\ `, String.raw`\NCandLtSeven\ `),
    );
    expect(pieceEdit(source, 0, String.raw`\NCand`, "")).toBe(
      source.replace(String.raw`\NCand\ `, String.raw`\ `),
    );
  });

  it("refuses a chip edit two equal chips would read the same after", () => {
    // The review's sources: a listing keeps the pieces from being told apart, and deleting
    // either text chip reads the same, so neither place is proved.
    const listings = String.raw`\usepackage{listings}
`;
    for (const first of [String.raw`$\mbox{X}$`, String.raw`\footnote{\mbox{X}}`]) {
      const source = document(`${first} \\mbox{X}{}\\mbox{X} \\lstinline[mathescape]|x|`, listings);
      // The last chip holding these bytes is the second text chip.
      const second = [0, 1, 2, 3].findLast(
        (occurrence) =>
          pieceEdit(source, occurrence, String.raw`\mbox{X}`, String.raw`\mbox{X}`) !== null,
      )!;
      expect(pieceEdit(source, second - 1, String.raw`\mbox{X}`, ""), first).toBe(
        source.replace(String.raw` \mbox{X}{}`, " {}"),
      );
      expect(pieceEdit(source, second, String.raw`\mbox{X}`, ""), first).toBeNull();
      expect(
        pieceEdit(source, second, String.raw`\mbox{X}`, String.raw`\mbox{X}\mbox{X}`),
        first,
      ).toBeNull();
    }
    // More copies than are tried: refused, never the first that reads the same.
    const many = document(
      String.raw`$\mbox{X}\mbox{X}\mbox{X}\mbox{X}\mbox{X}\mbox{X}\mbox{X}\mbox{X}$ then \mbox{X} end. \lstinline[mathescape]|x|`,
      listings,
    );
    expect(pieceEdit(many, 0, String.raw`\mbox{X}`, "")).toBeNull();
  });

  it("locks every copy, not the whole block, when the pieces cannot be told apart", () => {
    // Too long to read again for each copy on every key.
    const filler = "Plain words fill the paragraph. ".repeat(2500);
    const body = String.raw`${filler}A \NCand{} in $x\NCand$, $y\NCand$, $z\NCand$, $w\NCand$ and \mbox{\NCand} end.`;
    const source = document(body, numbers);
    expect(typed(source, " end.", " endX.")).toBe(source.replace(" end.", " endX."));
    // The formula's copy may be the piece, so it stays as it is.
    const projection = projectLatexVisualDocument(source);
    for (const patched of [
      source.replace(String.raw`$x\NCand$`, "$x$"),
      // Nor can the text piece go: which copy it is stays unproved.
      source.replace(String.raw`A \NCand{}`, "A {}"),
    ])
      expect(
        applyLatexVisualDocumentChange(
          source,
          projection,
          projectLatexVisualDocument(patched).content,
        ),
      ).toBeNull();
  });
});

const contents = (source: string) =>
  projectLatexVisualDocument(source).blocks.flatMap((block) =>
    block.node.attrs?.kind === "toc"
      ? (block.node.attrs.tocEntries as { number: string; title: string }[])
      : [],
  );
const types = (source: string) =>
  projectLatexVisualDocument(source).blocks.map((block) => block.node.type);

describe("calls whose effect reaches past them", () => {
  it("keeps a call that runs a counter change exact, and numbers nothing after it", () => {
    // The review's probes: \pass and \mbox run \setcounter without a group. The call is a
    // locked piece of the paragraph.
    for (const call of [
      String.raw`\pass{\setcounter{section}{9}}`,
      String.raw`\mbox{\setcounter{section}{9}}`,
    ]) {
      const source = document(String.raw`\tableofcontents

\newcommand{\pass}[1]{#1}

A ${call}.

\section{Next}`);
      expect(types(source)[2], call).toBe("paragraph");
      expect(contents(source), call).toEqual([
        expect.objectContaining({ number: "", title: "Next" }),
      ]);
    }
    // A definition that changes a counter when it runs keeps the paper as source from its use.
    const provided = document(String.raw`\tableofcontents

\providecommand{\pass}{\setcounter{section}{9}}

\pass

\section{Next}`);
    expect(types(provided).slice(1)).toEqual([
      "latexRichPreview",
      "latexRawBlock",
      "latexRawBlock",
    ]);
    expect(contents(provided)).toEqual([]);
  });

  it("refuses an alias that reads the text after its call", () => {
    // The review's probe: \strong{Next} prints Next in bold.
    const source = document(String.raw`\newcommand{\strong}{\textbf}

A \strong{Next} B.`);
    expect(types(source)).toEqual(["latexRichPreview", "latexRawBlock"]);
    for (const definition of [
      String.raw`\newcommand{\twice}[1]{\frac{#1}}`,
      String.raw`\newcommand{\hatted}{\'}`,
    ])
      expect(
        types(document(`${definition}\n\nA \\twice{1}{2}\\hatted e.\n\nB.`)),
        definition,
      ).toEqual(["latexRichPreview", "latexRawBlock", "latexRawBlock"]);
    // Complete replacements and argument-free symbols still change only their uses.
    for (const definition of [
      String.raw`\newcommand{\R}{\mathbb{R}}`,
      String.raw`\newcommand{\eps}{\varepsilon}`,
      String.raw`\newcommand{\pair}[2]{\frac{#1}{#2}}`,
      String.raw`\newcommand{\cafe}{caf\'e}`,
    ])
      expect(types(document(`${definition}\n\nA.`)), definition).toEqual([
        "latexRichPreview",
        "paragraph",
      ]);
  });

  it("keeps units and lengths as pieces", () => {
    const source = document(
      String.raw`A \SI{3}{\metre\per\second} and \hspace{0.5\textwidth} x.`,
      String.raw`\usepackage{siunitx}
`,
    );
    expect(atomRaws(source)).toEqual([
      String.raw`\SI{3}{\metre\per\second}`,
      String.raw`\hspace{0.5\textwidth}`,
    ]);
  });
});

describe("preamble definitions in a scope", () => {
  it("never reads a call by a definition in a group or a conditional", () => {
    // The review's probes: kernel \mbox takes one argument; {Keep} belongs to the paper.
    for (const preamble of [
      String.raw`{\renewcommand{\mbox}[2]{#1#2}}`,
      String.raw`\iffalse\renewcommand{\mbox}[2]{#1#2}\fi`,
      String.raw`\begingroup\renewcommand{\mbox}[2]{#1#2}\endgroup`,
      String.raw`\bgroup\renewcommand{\mbox}[2]{#1#2}\egroup`,
      String.raw`\newenvironment{local}{}{}
\begin{local}
\renewcommand{\mbox}[2]{#1#2}
\end{local}`,
      // The review's probe: a stored \end closes nothing, so the definition is still local.
      String.raw`\newenvironment{local}{}{}
\begin{local}
\newcommand{\ee}{\end{equation}}
\renewcommand{\mbox}[2]{#1#2}
\end{local}`,
      String.raw`\begingroup
\let\ee\endgroup
\renewcommand{\mbox}[2]{#1#2}
\endgroup`,
    ]) {
      const source = document(String.raw`A \mbox{X}{Keep} B.`, `${preamble}\n`);
      expect(types(source), preamble).toEqual(["latexRawBlock"]);
      expect(pieceEdit(source, 0, String.raw`\mbox{X}{Keep}`, ""), preamble).toBeNull();
    }
    // A top-level definition is read, also after a declared conditional.
    const declared = document(
      String.raw`A \pair{X}{Keep} B.`,
      String.raw`\newif\ifdraft
\newcommand{\pair}[2]{#1#2}
`,
    );
    expect(atomRaws(declared)).toEqual([String.raw`\pair{X}{Keep}`]);
    // A stored \begin opens nothing: a definition after it is still at the top level.
    for (const stored of [
      String.raw`\newcommand{\be}{\begin{equation}}`,
      String.raw`\def\be{\begingroup}`,
      String.raw`\let\be\begingroup`,
    ]) {
      const between = document(
        String.raw`A \pair{X}{Keep} B.`,
        `${stored}\n\\newcommand{\\pair}[2]{#1#2}\n\\newcommand{\\ee}{\\end{equation}}\n`,
      );
      expect(atomRaws(between), stored).toEqual([String.raw`\pair{X}{Keep}`]);
    }
  });

  it("never reads a call by a definition a later unreadable one replaces, or one in a written file", () => {
    // The review's probes: the second definition holds at the call; a file's text never runs.
    const redefined = document(
      String.raw`A \term{X}{Keep} B.`,
      String.raw`\newcommand{\term}[2]{#1#2}
\renewcommand{\term}[2][a]{#1#2}
`,
    );
    expect(pieceEdit(redefined, 0, String.raw`\term{X}{Keep}`, "")).toBeNull();
    const written = document(
      String.raw`A \mbox{X}{Keep} B.`,
      String.raw`\begin{filecontents*}{defs.tex}
\renewcommand{\mbox}[2]{#1#2}
\end{filecontents*}
`,
    );
    expect(atomRaws(written)).not.toContain(String.raw`\mbox{X}{Keep}`);
    expect(pieceEdit(written, 0, String.raw`\mbox{X}{Keep}`, "")).toBeNull();
  });
});

describe("redefined definers", () => {
  it("never hides a declaration whose definer was redefined", () => {
    // The review's probe: TeX prints VISIBLE, then After.
    for (const body of [
      String.raw`\def\newcommand#1#2{VISIBLE}
\newcommand{\abc}{Z}

After.`,
      String.raw`\def\newcommand#1#2{VISIBLE}

\newcommand{\abc}{Z}

After.`,
    ]) {
      const projection = projectLatexVisualDocument(document(body, ""));
      expect(
        projection.blocks.some((block) => isLatexBodyDefinition(block.node)),
        body,
      ).toBe(false);
      expect(
        projection.blocks.every((block) => block.node.type === "latexRawBlock"),
        body,
      ).toBe(true);
    }
    // The same redefinition in the preamble.
    const preamble = projectLatexVisualDocument(
      document(
        String.raw`\newcommand{\abc}{Z}

After.`,
        String.raw`\def\newcommand#1#2{VISIBLE}
`,
      ),
    );
    expect(preamble.blocks.some((block) => isLatexBodyDefinition(block.node))).toBe(false);
  });
});
