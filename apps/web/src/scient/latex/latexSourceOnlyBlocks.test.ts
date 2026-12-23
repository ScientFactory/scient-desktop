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

it("edits around endnote, code and label wrappers without expanding them", () => {
  const setup = r`\newcommand{\note}[1]{\endnote{#1}}
\newcommand{\sectlabel}[1]{\label{sect:#1}}
\newcommand{\ttstyle}{\normalfont\ttfamily}
\newcommand{\env}[1]{{\protect\ttstyle#1}}`;
  edit(paper(r`First\note{An $x$ and \emph{more}.} in \env{split}.\sectlabel{intro}`, setup));
});

it("can explicitly edit a standalone endnote without changing adjacent math", () => {
  const raw = r`\note{First $x$.}`;
  const source = paper(raw + "\n\nAfter $y$.", r`\newcommand{\note}[1]{\endnote{#1}}`);
  const projection = projectLatexVisualDocument(source);
  const change = latexSourcePieceEdit(source, projection, 0, 0, raw, raw.replace("First", "Next"));
  expect(change).not.toBeNull();
  expect(applyDocumentSourcePatches(source, change!.patches)).toBe(source.replace("First", "Next"));
});

it("reads margin notes as a retained call and edits the nearby paragraph", () => {
  const setup = r`\renewcommand{\footnote}[1]{\refstepcounter{marginnote}\textsuperscript{\themarginnote}\marginpar{\color{darkgray}\raggedright\footnotesize\textsuperscript{\themarginnote}#1}}`;
  edit(paper(r`First\footnote{A note.} and $y$.`, setup));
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
  statement.attrs!.title = "Flattened";
  statement.attrs!.titleSource = null;
  expect(applyLatexVisualDocumentChange(source, projection, doc, {})).toBeNull();
});

it("accepts paired heading helpers only with the correct saved target and star", () => {
  const setup = r`\makeatletter
\let\origsection\section
\renewcommand\section{\@ifstar{\starsection}{\nostarsection}}
\newcommand\nostarsection[1]{\prelude\origsection{#1}}
\newcommand\starsection[1]{\prelude\origsection*{#1}}
\newcommand\prelude{\vspace{1em}}
\makeatother`;
  edit(paper("\\section{First}", setup));
  edit(paper("\\section*{First}", setup));
  expect(projectLatexVisualDocument(paper("\\section[Short]{First}", setup)).rawBlocks).toBe(1);
  expect(
    projectLatexVisualDocument(
      paper("\\section{First}", setup.replace("origsection*", "origsection")),
    ).rawBlocks,
  ).toBe(1);
});

it("reads a section with a literal style and unchanged title grammar", () => {
  const setup = r`\makeatletter
\renewcommand\section{\@startsection {section}{1}{\z@}%
  {-3.5ex \@plus -1ex \@minus -.2ex}%
  {2.3ex \@plus.2ex}%
  {\raggedright\normalfont\Large\bfseries}}
\makeatother`;
  edit(paper("\\section{First}\\label{sec:first}", setup));
  expect(
    projectLatexVisualDocument(paper("\\section{First}", setup.replace("bfseries", "unknown")))
      .rawBlocks,
  ).toBe(1);
});

it("keeps a closed page setup with its dimension while editing what follows", () => {
  const body = r`\makeatletter
\def\@makecol{\hbox{\vrule width\marginrulewidth}}
\newdimen\marginrulewidth
\setlength{\marginrulewidth}{.1pt}
\makeatother

First $x$.`;
  edit(paper(body));
  for (const broken of [
    body.replace(".1pt", "\\unknown"),
    body.replace("\\makeatother", ""),
    body.replace("width}{.1pt", "other}{.1pt"),
  ])
    expect(projectLatexVisualDocument(paper(broken)).blocks.at(-1)?.node.type).toBe(
      "latexRawBlock",
    );
});
