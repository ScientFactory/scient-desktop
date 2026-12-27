import { expect, it } from "vite-plus/test";
import type { JSONContent } from "@tiptap/core";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import {
  applyLatexVisualDocumentChange,
  latexSourcePieceEdit,
  projectLatexVisualDocument,
} from "./latexVisualDocument";

const r = String.raw;
const paper = (body: string, setup = "") =>
  "\\documentclass{article}\n" + setup + "\n\\begin{document}\n" + body + "\n\\end{document}";

function edit(source: string, before = "First", after = "Next") {
  const projection = projectLatexVisualDocument(source);
  const doc = structuredClone(projection.content);
  const find = (node: JSONContent): JSONContent | undefined =>
    node.text?.includes(before) ? node : node.content?.map(find).find(Boolean);
  const text = find(doc);
  expect(text, source).toBeDefined();
  text!.text = text!.text!.replace(before, after);
  const result = applyLatexVisualDocumentChange(source, projection, doc, {});
  expect(result?.source).toBe(source.replace(before, after));
  expect(applyDocumentSourcePatches(source, result!.edit.patches)).toBe(result!.source);
  expect(projectLatexVisualDocument(result!.source).rawBlocks).toBe(projection.rawBlocks);
}

it.each([
  {
    name: "endnote, code and label wrappers",
    body: r`First\note{An $x$ and \emph{more}.} in \env{split}.\sectlabel{intro}`,
    setup: r`\newcommand{\note}[1]{\endnote{#1}}
\newcommand{\sectlabel}[1]{\label{sect:#1}}
\newcommand{\ttstyle}{\normalfont\ttfamily}
\newcommand{\env}[1]{{\protect\ttstyle#1}}`,
  },
  {
    name: "a margin note call",
    body: r`First\footnote{A note.} and $y$.`,
    setup: r`\renewcommand{\footnote}[1]{\refstepcounter{marginnote}\textsuperscript{\themarginnote}\marginpar{\color{darkgray}\raggedright\footnotesize\textsuperscript{\themarginnote}#1}}`,
  },
  {
    name: "a closed page setup with its dimension",
    body: r`\makeatletter
\def\@makecol{\hbox{\vrule width\marginrulewidth}}
\newdimen\marginrulewidth
\setlength{\marginrulewidth}{.1pt}
\makeatother

First $x$.`,
    broken: [
      [".1pt", "\\unknown"],
      ["\\makeatother", ""],
      ["width}{.1pt", "other}{.1pt"],
    ] as const,
  },
])("keeps $name unexpanded while editing the prose beside it", ({ body, setup, broken = [] }) => {
  edit(paper(body, setup));
  for (const [from, to] of broken)
    expect(
      projectLatexVisualDocument(paper(body.replace(from, to))).blocks.at(-1)?.node.type,
      to,
    ).toBe("latexRawBlock");
});

it("can explicitly edit a standalone endnote without changing adjacent math", () => {
  const raw = r`\note{First $x$.}`;
  const source = paper(raw + "\n\nAfter $y$.", r`\newcommand{\note}[1]{\endnote{#1}}`);
  const projection = projectLatexVisualDocument(source);
  const change = latexSourcePieceEdit(source, projection, 0, 0, raw, raw.replace("First", "Next"));
  expect(change).not.toBeNull();
  expect(applyDocumentSourcePatches(source, change!.patches)).toBe(source.replace("First", "Next"));
});

it("preserves math in a theorem title when its text or formula body changes", () => {
  const source = paper(
    r`\begin{theorem}[Cyclic group $C_n$]
First $x$.
\end{theorem}`,
    r`\usepackage{amsthm}
\newtheorem{theorem}{Theorem}`,
  );
  edit(source);
  const projection = projectLatexVisualDocument(source);
  const doc = structuredClone(projection.content);
  const statement = doc.content![0]!;
  expect(statement.type).toBe("latexScientific");
  const math = statement.content![0]!.content!.find((n) => n.type === "latexInlineMath")!;
  math.attrs!.tex = "y";
  expect(applyLatexVisualDocumentChange(source, projection, doc, {})?.source).toBe(
    source.replace("$x$", "$y$"),
  );
  const claim = paper(
    r`\begin{claim}\label{prop:limit}
The unique stationary distribution is $\vect\pi=(1/4,1/2,1/4)$.
\end{claim}`,
    r`\usepackage{bm}
\newcommand{\vect}[1]{\bm{#1}}
\newtheorem{claim}{Proposition}[section]`,
  );
  const claimed = projectLatexVisualDocument(claim);
  const changed = structuredClone(claimed.content);
  const vector = changed.content![0]!.content![0]!.content!.find(
    (n) => n.type === "latexInlineMath",
  )!;
  vector.attrs!.tex += "x";
  expect(applyLatexVisualDocumentChange(claim, claimed, changed, {})?.source).toBe(
    claim.replace("1/4)$", "1/4)x$"),
  );
  statement.attrs!.title = "Flattened";
  statement.attrs!.titleSource = null;
  expect(applyLatexVisualDocumentChange(source, projection, doc, {})).toBeNull();
});

it.each([
  {
    name: "paired helpers with the correct saved target and star",
    setup: r`\makeatletter
\let\origsection\section
\renewcommand\section{\@ifstar{\starsection}{\nostarsection}}
\newcommand\nostarsection[1]{\prelude\origsection{#1}}
\newcommand\starsection[1]{\prelude\origsection*{#1}}
\newcommand\prelude{\vspace{1em}}
\makeatother`,
    read: ["\\section{First}", "\\section*{First}"],
    unread: "\\section[Short]{First}",
    broken: ["origsection*", "origsection"],
  },
  {
    name: "a literal style and unchanged title grammar",
    setup: r`\makeatletter
\renewcommand\section{\@startsection {section}{1}{\z@}%
  {-3.5ex \@plus -1ex \@minus -.2ex}%
  {2.3ex \@plus.2ex}%
  {\raggedright\normalfont\Large\bfseries}}
\makeatother`,
    read: ["\\section{First}\\label{sec:first}"],
    broken: ["bfseries", "unknown"],
  },
])("edits a section redefined with $name", ({ setup, read, unread, broken }) => {
  for (const heading of read) edit(paper(heading, setup));
  if (unread) expect(projectLatexVisualDocument(paper(unread, setup)).rawBlocks).toBe(1);
  const other = setup.replace(broken[0]!, broken[1]!);
  expect(projectLatexVisualDocument(paper("\\section{First}", other)).rawBlocks).toBe(1);
});
