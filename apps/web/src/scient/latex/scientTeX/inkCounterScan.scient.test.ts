import {
  compileScientex,
  createHostedSession,
  createLatexEditorSourceSnapshot,
} from "@scientfactory/scientex";
import { describe, expect, it } from "vite-plus/test";
import { assembleLatexProject } from "../latexProjectContext";

const raw = String.raw;

interface Paper {
  /** `article` unless given, with its options as in `IEEEtran[compsoc]`. */
  readonly class?: string;
  readonly preamble?: string;
  /** Packages beside the paper, by file name. */
  readonly packages?: Readonly<Record<string, string>>;
  /** One entry for each block. */
  readonly body: readonly string[];
}

/** What `\ref` gives for each key, as `a=1 b=2.1`, and `?` where Visual cannot know. */
function references(
  { class: declared = "article", preamble = "", packages = {}, body }: Paper,
  expected: string,
) {
  const [, name, options = ""] = /^([^[]+)(?:\[(.*)\])?$/u.exec(declared)!;
  const source = [
    `\\documentclass[${options}]{${name}}\n\\usepackage{amsmath}\n${preamble}\n\\begin{document}`,
    ...body,
    "\\end{document}",
  ].join("\n\n");
  const files = new Map(
    Object.entries({ "main.tex": source, ...packages }).map(([path, contents]) => [
      path,
      { contents, revision: "r", truncated: false },
    ]),
  );
  const { setupSource } = assembleLatexProject("main.tex", files, {
    absent: { has: (path) => !files.has(path) },
  }).context;
  const session = createHostedSession(
    compileScientex(source, 0, setupSource),
    createLatexEditorSourceSnapshot(source, null, setupSource),
    { reveal: () => {}, write: () => ({ accepted: false, reason: "These papers are only read." }) },
  );
  const numbers = new Map(session.labels().map(({ key, number }) => [key, number]));
  return expected
    .split(" ")
    .map((entry) => entry.split("=")[0]!)
    .map((key) => `${key}=${numbers.get(key)?.replace(/\s/gu, "") || "?"}`)
    .join(" ");
}

const check = (papers: Readonly<Record<string, readonly [Paper, string]>>) =>
  it.each(Object.entries(papers))("%s", (_name, [paper, expected]) => {
    expect(references(paper, expected)).toBe(expected);
  });

const equation = (key: string) => raw`\begin{equation}\label{${key}}x\end{equation}`;
const heading = (command: string, key: string) => `\\${command}{Title}\\label{${key}}`;
const HEADINGS = [
  heading("section", "s"),
  heading("subsection", "t"),
  heading("subsubsection", "u"),
  raw`\paragraph{Title}\label{p} Text.`,
  raw`\subparagraph{Title}\label{q} Text.`,
];
const CHAPTERS = [heading("chapter", "c"), ...HEADINGS];

// Every number below is what LaTeX writes for the same source, apart from each `?`. The included
// paper is the exception: LaTeX needs a package to read it.

describe("how deep a class numbers, and what its references print", () => {
  check({
    article: [{ body: HEADINGS }, "s=1 t=1.1 u=1.1.1 p=1.1.1 q=1.1.1"],
    "a group restores the enclosing reference while its counters keep advancing": [
      {
        preamble: raw`\newcounter{example}
\newcommand{\nocontentsline}[3]{}
\newcommand{\tocless}[2]{\bgroup\let\addcontentsline=\nocontentsline#1{#2}\egroup}`,
        body: [
          heading("section", "s"),
          heading("subsection", "two"),
          raw`\tocless\subsubsection{A}\label{after}`,
          heading("subsubsection", "next"),
          raw`{\subsubsection{C}\label{inside}}\label{outside}`,
          raw`\begingroup\refstepcounter{example}\label{local}\endgroup\label{again}`,
          raw`\tocless\subsubsection{D}
\label{later}`,
          heading("subsubsection", "end"),
        ],
      },
      "two=1.1 after=1.1 next=1.1.2 inside=1.1.3 outside=1.1.2 local=1 again=1.1.2 later=1.1.2 end=1.1.5",
    ],
    "article to the last level": [
      { preamble: raw`\setcounter{secnumdepth}{5}`, body: HEADINGS },
      "s=1 t=1.1 u=1.1.1 p=1.1.1.1 q=1.1.1.1.1",
    ],
    book: [{ class: "book", body: CHAPTERS }, "c=1 s=1.1 t=1.1.1 u=1.1.1 p=1.1.1"],
    extbook: [{ class: "extbook", body: CHAPTERS }, "c=1 s=1.1 t=1.1.1 u=1.1.1 p=1.1.1"],
    memoir: [{ class: "memoir", body: CHAPTERS }, "c=1 s=1.1 t=1.1 u=1.1 p=1.1"],
    "memoir asked for more": [
      { class: "memoir", preamble: raw`\setsecnumdepth{subsubsection}`, body: CHAPTERS },
      "c=1 s=1.1 t=1.1.1 u=1.1.1.1 p=1.1.1.1",
    ],
    IEEEtran: [{ class: "IEEEtran", body: HEADINGS }, "s=I t=I-A u=I-A1 p=I-A1a"],
    "IEEEtran for the Computer Society": [
      { class: "IEEEtran[compsoc]", body: HEADINGS },
      "s=1 t=1.1 u=1.1.1 p=1.1.1.1",
    ],
    REVTeX: [{ class: "revtex4-2", body: HEADINGS }, "s=I t=IA u=IA1 p=IA1a"],
    "parts beside sections": [
      { body: [heading("part", "a"), heading("section", "b"), heading("part", "c")] },
      "a=I b=1 c=II",
    ],
  });
});

describe("counters and formats in groups", () => {
  check({
    "a counter outlives its group": [
      {
        body: [
          equation("a"),
          raw`{\setcounter{equation}{5}}`,
          equation("b"),
          raw`\textbf{\addtocounter{equation}{2}x}`,
          equation("c"),
        ],
      },
      "a=1 b=6 c=9",
    ],
    "a format ends with its group, blocks later": [
      {
        body: [
          raw`\begingroup`,
          raw`\renewcommand{\theequation}{S\arabic{equation}}`,
          equation("a"),
          raw`\endgroup`,
          equation("b"),
        ],
      },
      "a=S1 b=2",
    ],
    "a format ends with its environment": [
      {
        body: [
          raw`\begin{quote}\renewcommand{\theequation}{Q\arabic{equation}}${equation("a")}\end{quote}`,
          equation("b"),
        ],
      },
      "a=Q1 b=2",
    ],
    "a global format stays": [
      { body: [raw`{\gdef\theequation{G\arabic{equation}}${equation("a")}}`, equation("b")] },
      "a=G1 b=G2",
    ],
    "a heading in a group counts": [
      {
        body: [
          raw`{${heading("section", "a")}}`,
          raw`{\boldmath{${heading("section", "b")}}}`,
          raw`{\large\section{C}}`,
          heading("section", "d"),
        ],
      },
      "a=1 b=2 d=4",
    ],
    "a heading in an argument that prints it counts": [
      {
        preamble: raw`\usepackage{hyperref}`,
        body: [
          raw`\hypertarget{x}{${heading("section", "a")}}`,
          raw`\hyperdef{}{x}{${heading("section", "b")}}`,
          heading("section", "c"),
        ],
      },
      "a=1 b=2 c=3",
    ],
    "the raised first heading of IEEEtran counts": [
      {
        class: "IEEEtran[journal,compsoc]",
        body: [raw`\IEEEraisesectionheading{${heading("section", "a")}}`, heading("section", "b")],
      },
      "a=1 b=2",
    ],
    "a group the preamble leaves open": [
      { preamble: raw`{\newtheorem{note}{Note}`, body: [heading("section", "a"), equation("b")] },
      "a=1 b=1",
    ],
    "a saved counter": [
      {
        preamble: raw`\newcounter{saved}`,
        body: [
          equation("a"),
          raw`\setcounter{saved}{\value{equation}}`,
          raw`\setcounter{equation}{20}`,
          equation("b"),
          raw`\setcounter{equation}{\value{saved}}`,
          equation("c"),
        ],
      },
      "a=1 b=21 c=2",
    ],
    "the document's own counter": [
      {
        preamble: raw`\newcounter{ex}[section]\renewcommand{\theex}{\thesection.\alph{ex}}`,
        body: [
          raw`\section{A}`,
          raw`\refstepcounter{ex}\label{a} One.`,
          raw`\section{B}`,
          raw`\refstepcounter{ex}\label{b} Two.`,
        ],
      },
      "a=1.a b=2.a",
    ],
  });
});

const branches = (condition: string) =>
  raw`${condition}
\section{L}
${equation("x")}
\else
\section{S}
\fi`;

describe("what LaTeX skips", () => {
  check({
    "a switch that is off": [
      {
        preamble: raw`\newif\iflong`,
        body: [branches(raw`\iflong`), heading("section", "a"), equation("b")],
      },
      "a=2 b=1",
    ],
    "a switch turned on in the body, over several blocks": [
      {
        preamble: raw`\newif\iflong`,
        body: [
          raw`\longtrue`,
          raw`\iflong`,
          raw`\section{L}`,
          equation("x"),
          raw`\else`,
          raw`\section{S}`,
          raw`\fi`,
          heading("section", "a"),
          equation("b"),
        ],
      },
      "x=1 a=2 b=2",
    ],
    "numbering a switch leaves out of the preamble": [
      {
        preamble: raw`\newif\iflong \iflong\numberwithin{equation}{section}\fi`,
        body: [raw`\section{A}`, equation("a")],
      },
      "a=1",
    ],
    "a condition in verbatim text skips nothing": [
      {
        preamble: raw`\usepackage{listings}`,
        body: [
          raw`Write \verb|\iffalse| and \verb|\documentclass{x}|.`,
          heading("section", "a"),
          raw`\begin{lstlisting}
\documentclass{article}
\iffalse
\end{lstlisting}`,
          heading("section", "b"),
        ],
      },
      "a=1 b=2",
    ],
    "a condition in a definition skips nothing": [
      { body: [raw`\newcommand{\hide}{\iffalse}`, heading("section", "a")] },
      "a=1",
    ],
    "an excluded environment": [
      {
        preamble: raw`\usepackage{comment}\excludecomment{draft}`,
        body: [
          raw`\begin{draft}
\section{A}
\end{draft}`,
          heading("section", "b"),
        ],
      },
      "b=1",
    ],
  });

  it("starts an included paper at the body it runs, not at one in a definition", () => {
    const included = raw`\documentclass{article}
\newcommand{\start}{\begin{document}}
\numberwithin{equation}{section}
\begin{document}`;
    const body = [heading("section", "a"), included, heading("section", "b"), equation("c")];
    expect(references({ body }, "a=1 b=2 c=1")).toBe("a=1 b=2 c=1");
  });
});

// LaTeX takes one branch. Visual cannot tell which, so it keeps what both agree on.
describe("conditions Visual cannot decide", () => {
  it("does not trust one branch's chapter or a format that may outlive a group", () => {
    function both(left: string, right: string, grouped: boolean, expected: string) {
      for (const [first, second] of [
        [left, right],
        [right, left],
      ]) {
        const either = raw`\ifnum\day>12\relax ${first}\else ${second}\fi`;
        const body = [grouped ? `{${either}}` : either, heading("chapter", "c"), equation("a")];
        expect(references({ class: "book", body }, expected)).toBe(expected);
      }
    }
    const local = raw`\renewcommand\theequation{A\arabic{equation}}`;
    both(local, "", true, "c=1 a=1.1");
    both(local, raw`\gdef\theequation{B\arabic{equation}}`, true, "c=1 a=?");
    both(raw`\mainmatter`, raw`\frontmatter`, false, "c=? a=?");
  });

  check({
    "branches that count alike": [
      {
        body: [
          raw`\ifx\undefined\relax
\section{L}
\else
\section{S}
\fi`,
          heading("section", "a"),
          equation("b"),
        ],
      },
      "a=2 b=1",
    ],
    "branches that differ leave only that counter unknown": [
      {
        body: [
          heading("section", "a"),
          raw`\ifdim 1pt>2pt
${equation("x")}
\fi`,
          heading("section", "b"),
          equation("c"),
        ],
      },
      "a=1 b=2 c=?",
    ],
    "the count returns where its counter restarts": [
      {
        class: "book",
        body: [
          raw`\chapter{A}`,
          raw`\ifdim 1pt>2pt
${equation("x")}
\fi`,
          equation("a"),
          heading("chapter", "b"),
          equation("c"),
        ],
      },
      "a=? b=2 c=2.1",
    ],
    "a test that reads its branches as arguments": [
      {
        preamble: raw`\usepackage{ifthen}`,
        body: [raw`\ifthenelse{1<2}{\section{A}}{\section{B}}`, heading("section", "a")],
      },
      "a=2",
    ],
  });
});

describe("the author's own commands", () => {
  check({
    "a nested caption definition belongs to the enclosing algorithm": [
      {
        preamble: raw`\usepackage{algorithm}
\newenvironment{brk}{\refstepcounter{algorithm}\renewcommand{\caption}[1]{x ##1}}{}`,
        body: [
          raw`\begin{brk}\caption{First}\label{ar}Body\end{brk}`,
          raw`\begin{algorithm}\caption{Second}\label{a}\end{algorithm}`,
          raw`\begin{figure}\caption{Next}\label{f}\end{figure}`,
        ],
      },
      "ar=1 a=2 f=1",
    ],
    "a caption grouped after an image or panel is outside that command's argument": [
      {
        preamble: raw`\usepackage[demo]{graphicx}\usepackage{subfigure}`,
        body: [
          raw`\begin{figure}\includegraphics[width=1cm]{x}{\small\caption{Image}\label{i}}\end{figure}`,
          raw`\begin{figure}\subfigure[]{Body}{\footnotesize\caption{Whole}\label{w}}\end{figure}`,
          raw`\begin{figure}\vspace*{1pt}{\caption{Space}\label{s}}\end{figure}`,
          raw`\begin{table}\caption{Tab}\label{t}\end{table}`,
        ],
      },
      "i=1 w=2 s=3 t=1",
    ],
    "a counter change inside an environment too large to expand is uncertain": [
      {
        preamble: raw`\newenvironment{largebody}{\stepcounter{equation}${"x".repeat(17_000)}}{}`,
        body: [raw`\begin{largebody}Hi\end{largebody}`, equation("e"), heading("section", "s")],
      },
      "e=? s=1",
    ],
    "a heading that restarts equations": [
      {
        preamble: raw`\let\oldsection\section
\renewcommand{\section}[1]{\oldsection{#1}\setcounter{equation}{0}}`,
        body: [heading("section", "a"), equation("b"), heading("section", "c"), equation("d")],
      },
      "a=1 b=1 c=2 d=1",
    ],
    "a heading with a starred form": [
      {
        preamble: raw`\makeatletter\let\old\section
\renewcommand{\section}{\@ifstar{\old*}{\old}}\makeatother`,
        body: [raw`\section*{A}`, heading("section", "b")],
      },
      "b=1",
    ],
    "a heading from its parts": [
      {
        preamble: raw`\makeatletter
\renewcommand\section{\@startsection{section}{1}{\z@}{1ex}{1ex}{\bfseries}}
\makeatother`,
        body: [raw`\section*{A}`, heading("section", "b"), heading("section", "c")],
      },
      "b=1 c=2",
    ],
    "a paragraph that is only bold text": [
      {
        class: "IEEEtran",
        preamble: raw`\renewcommand{\paragraph}[1]{\textbf{#1}}`,
        body: [heading("section", "a"), raw`\paragraph{B} Text.`, heading("subsection", "b")],
      },
      "a=I b=I-A",
    ],
    "an argument that is dropped": [
      {
        preamble: raw`\newcommand{\hide}[1]{}`,
        body: [raw`\hide{\section{A}${equation("x")}}`, heading("section", "a"), equation("b")],
      },
      "a=1 b=1",
    ],
    "a statement in an environment": [
      {
        preamble: raw`\newtheorem{theorem}{Theorem}
\newenvironment{mybox}{\begin{quote}\begin{theorem}}{\end{theorem}\end{quote}}`,
        body: [
          raw`\begin{mybox}\label{a}X\end{mybox}`,
          raw`\begin{theorem}\label{b}X\end{theorem}`,
        ],
      },
      "a=1 b=2",
    ],
    "an appendix that changes the numbering": [
      {
        preamble: raw`\let\oldapp\appendix
\renewcommand{\appendix}{\oldapp\renewcommand{\theequation}{\thesection\arabic{equation}}\setcounter{equation}{0}}`,
        body: [
          raw`\section{A}`,
          equation("a"),
          raw`\appendix`,
          heading("section", "b"),
          equation("c"),
        ],
      },
      "a=1 b=A c=A1",
    ],
  });
});

describe("displays", () => {
  const only = raw`\usepackage{mathtools}\mathtoolsset{showonlyrefs}`;
  check({
    "a filtered equation with no tag can inherit the surrounding remark's number": [
      {
        preamble: only + raw`\newtheorem{remark}{Remark}[section]`,
        body: [
          heading("section", "s"),
          raw`\setcounter{remark}{6}
\begin{remark}
\begin{equation}x \label{shown}\end{equation}
\begin{equation}x \label{off} \nonumber\end{equation}
\begin{equation*}\begin{split}\label{starred}a&=b\\b&=c\end{split}\end{equation*}
\begin{equation}x \label{unused}\end{equation}
\begin{align}a&=b\label{row}\notag\\b&=c\end{align}
\end{remark}`,
          equation("last"),
          raw`See \eqref{shown}, \eqref{off}, \eqref{row} and \eqref{last}.`,
        ],
      },
      "shown=1 off=1.7 starred=1.7 unused=1.7 row=2 last=3",
    ],
    "only active references request numbers, including aliases and forced lists": [
      {
        preamble: only + raw`\newcommand{\see}[1]{\eqref{#1}}`,
        body: [
          ...Array.from("abcdefg", equation),
          raw`% \eqref{a}
\verb|\eqref{b}| \iffalse \eqref{c} \fi
\newcommand{\unused}{\eqref{c}}
See \see{d} and \refeq{e}. \noeqref{f,g}`,
        ],
      },
      "a=? b=? c=? d=1 e=2 f=3 g=4",
    ],
    "the setting may change within a paper and within a group": [
      {
        body: [
          equation("a"),
          raw`\mathtoolsset{showonlyrefs}`,
          equation("b"),
          raw`{\mathtoolsset{showonlyrefs=false}${equation("c")}}`,
          equation("d"),
          raw`\mathtoolsset{showonlyrefs=false}`,
          equation("z"),
        ],
      },
      "a=1 b=? c=2 d=? z=3",
    ],
  });
  const subequations = (body: string) =>
    raw`\begin{subequations}\label{s}${body}\end{subequations}`;
  check({
    "a row may suppress its own number through a nested command or a copy": [
      {
        preamble: raw`\newcommand{\nn}{\nonumber}\newcommand{\suppress}{\nn}\let\blocktag\nonumber`,
        body: [
          raw`\begin{align}a&=b\suppress\\c&=d\blocktag\\e&=f\label{a}\end{align}`,
          equation("z"),
        ],
      },
      "a=1 z=2",
    ],
    "a copied command keeps its old meaning and a live alias follows a redefinition": [
      {
        preamble: raw`\newcommand{\nn}{\nonumber}\let\saved\nn\newcommand{\useit}{\nn}\renewcommand{\nn}{x}`,
        body: [raw`\begin{align}a&=b\useit\\c&=d\saved\\e&=f\label{a}\end{align}`, equation("z")],
      },
      "a=2 z=3",
    ],
    "a redefined original no longer suppresses numbering": [
      {
        preamble: raw`\renewcommand{\nonumber}{x}`,
        body: [raw`\begin{align}a&=b\nonumber\\c&=d\label{a}\end{align}`, equation("z")],
      },
      "a=2 z=3",
    ],
    "a later definition invalidates previously inert chains": [
      {
        preamble: raw`\newcommand{\nn}{x}\newcommand{\indirect}{\nn}`,
        body: [
          raw`\begin{align}a&=b\indirect\\c&=d\label{a}\end{align}`,
          raw`\renewcommand{\nn}{\nonumber}`,
          raw`\begin{align}a&=b\indirect\\c&=d\label{b}\end{align}`,
          equation("z"),
        ],
      },
      "a=2 b=3 z=4",
    ],
    "an equation's label is captured before a local change to the printed number": [
      {
        body: [
          raw`\begin{equation}\renewcommand{\theequation}{A}a\label{a}\end{equation}`,
          equation("z"),
        ],
      },
      "a=1 z=2",
    ],
    "a starred tag after a copied command": [
      {
        preamble: raw`\let\markit\tag`,
        body: [raw`\begin{align}a&=b\markit*{Here}\label{a}\end{align}`, equation("z")],
      },
      "a=Here z=1",
    ],
    "row separators inside a matrix opened through a shorthand": [
      {
        preamble: raw`\newcommand{\startmat}{\begin{pmatrix}}\newcommand{\stopmat}{\end{pmatrix}}`,
        body: [raw`\begin{align}a&=\startmat b\\c\stopmat\label{a}\end{align}`, equation("z")],
      },
      "a=1 z=2",
    ],
    "an alias may appear on every line of a long alignment": [
      {
        preamble: raw`\newcommand{\nn}{\nonumber}`,
        body: [
          raw`\begin{align}${raw`a&=b\nn\\`.repeat(520)}x&=y\label{a}\end{align}`,
          equation("z"),
        ],
      },
      "a=1 z=2",
    ],
    "an unbounded expansion cannot silently renumber later equations": [
      {
        preamble: raw`\newcommand{\looping}{\nonumber\looping}`,
        body: [raw`\begin{align}a&=b\looping\end{align}`, equation("z")],
      },
      "z=?",
    ],
    "a primitive row end does not request a number": [
      { body: [raw`\begin{align}a&=b\cr c&=d\cr e&=f\label{a}\end{align}`, equation("z")] },
      "a=1 z=2",
    ],
    "a tag may use a dedicated counter": [
      {
        preamble: raw`\newcounter{asm}\renewcommand{\theasm}{A\arabic{asm}}\newcommand{\atag}{\refstepcounter{asm}\tag{\theasm}}`,
        body: [raw`\begin{align}a&=b\atag\label{a}\\c&=d\atag\label{b}\end{align}`, equation("z")],
      },
      "a=A1 b=A2 z=1",
    ],
    "counter changes in a display run in source order": [
      {
        preamble: raw`\newcounter{asm}`,
        body: [
          raw`\begin{align*}a&=b\setcounter{asm}{5}\stepcounter{asm}\tag{H\arabic{asm}}\label{a}\\c&=d\addtocounter{asm}{2}\tag{H\arabic{asm}}\label{b}\end{align*}`,
          equation("z"),
        ],
      },
      "a=H6 b=H8 z=1",
    ],
    "subequations sharing a theorem counter": [
      {
        preamble: raw`\newtheorem{theorem}[equation]{Theorem}`,
        body: [
          subequations(equation("a") + raw`\begin{theorem}\label{t}X\end{theorem}`),
          equation("z"),
        ],
      },
      "s=1 a=1a t=1b z=2",
    ],
    "an explicit subequation format stays local": [
      {
        body: [
          subequations(
            raw`\renewcommand{\theequation}{\theparentequation.\arabic{equation}}` +
              equation("a") +
              equation("b"),
          ),
          equation("z"),
        ],
      },
      "s=1 a=1.1 b=1.2 z=2",
    ],
    "an explicit step advances the subequations only": [
      {
        body: [
          subequations(equation("a") + raw`\addtocounter{equation}{1}` + equation("b")),
          equation("z"),
        ],
      },
      "s=1 a=1a b=1c z=2",
    ],
    "manual tags in a starred alignment share the subequation sequence": [
      {
        preamble: raw`\newcommand\numberthis{\refstepcounter{equation}\tag{\theequation}}`,
        body: [
          subequations(
            raw`\begin{align*}a&=b\numberthis\label{a}\\c&=d\numberthis\label{b}\end{align*}`,
          ),
          equation("z"),
        ],
      },
      "s=1 a=1a b=1b z=2",
    ],
  });

  check({
    "a display whose label is an argument": [
      {
        preamble: raw`\newcommand{\be}[1]{\begin{equation}\label{#1}}
\newcommand{\ee}{\end{equation}}`,
        body: [raw`\be{a}x\ee`, equation("b")],
      },
      "a=1 b=2",
    ],
    "two displays one command opens, over several blocks": [
      {
        preamble: raw`\newcommand{\sbea}{\begin{subequations}\begin{eqnarray}}
\newcommand{\seea}{\end{eqnarray}\end{subequations}}`,
        body: [
          equation("a"),
          raw`\sbea
x&=&1\label{b}\\
y&=&2\label{c}
\seea`,
          equation("d"),
        ],
      },
      "a=1 b=2a c=2b d=3",
    ],
    "a label on a row that drops its number names the next one": [
      {
        body: [
          equation("a"),
          raw`\begin{equation}x\nonumber\label{b}\end{equation}`,
          equation("c"),
          raw`\begin{eqnarray}x&=&y\label{d}\\x&=&y\nonumber\label{e}\end{eqnarray}`,
          equation("f"),
        ],
      },
      "a=1 b=2 c=2 d=3 e=4 f=4",
    ],
    "a shorthand display with a command on its own line, or a display inside it": [
      {
        preamble: raw`\newcommand{\be}{\begin{equation}}\newcommand{\ee}{\end{equation}}
\newcommand{\bsub}{\begin{subequations}}\newcommand{\esub}{\end{subequations}}`,
        body: [
          raw`\be\label{a}
x
\vspace{2mm}
+y
\ee`,
          equation("b"),
          raw`\bsub\label{s}
\begin{align}
x&=y\label{c}
\end{align}
\esub`,
          equation("d"),
        ],
      },
      "a=1 b=2 s=3 c=3a d=4",
    ],
    "a shorthand display that is never closed": [
      {
        preamble: raw`\newcommand{\be}{\begin{equation}}`,
        body: [heading("section", "s"), raw`\be x`, equation("a"), heading("section", "t")],
      },
      "s=1 a=? t=2",
    ],
    "rows in the argument of a command": [
      {
        preamble: raw`\newcommand{\paq}[1]{\left[#1\right]}`,
        body: [
          raw`\begin{eqnarray}&&\paq{a\right.\nonumber\\&&\left.+b}\label{a}\\&&c\label{b}\end{eqnarray}`,
          equation("c"),
        ],
      },
      "a=1 b=2 c=3",
    ],
    xalignat: [
      {
        body: [raw`\begin{xalignat}{2}a&=b\label{a}\\c&=d\label{b}\end{xalignat}`, equation("c")],
      },
      "a=1 b=2 c=3",
    ],
    empheq: [
      {
        preamble: raw`\usepackage{empheq}`,
        body: [
          raw`\begin{empheq}[left=\empheqlbrace]{align}a&=b\label{a}\\c&=d\label{b}\end{empheq}`,
          raw`\begin{empheq}{equation*}z\end{empheq}`,
          equation("c"),
        ],
      },
      "a=1 b=2 c=3",
    ],
    "numcases and subnumcases": [
      {
        preamble: raw`\usepackage{cases}`,
        body: [
          raw`\begin{numcases}{|x|=\label{a}}x, & y\\-x, & z\label{b}\end{numcases}`,
          raw`\begin{subnumcases}{\label{c}|x|=}x, & y\label{d}\\-x, & z\label{e}\end{subnumcases}`,
          equation("f"),
        ],
      },
      "a=1 b=2 c=3 d=3a e=3b f=4",
    ],
    "a statement that is restated": [
      {
        preamble: raw`\usepackage{thmtools,thm-restate}
\newtheorem{theorem}{Theorem}`,
        body: [
          raw`\begin{restatable}[N]{theorem}{key}\label{a}
X ${equation("b")}
\end{restatable}`,
          raw`\begin{theorem}\label{c}X\end{theorem}`,
          raw`\key*`,
          raw`\begin{theorem}\label{d}X\end{theorem}`,
          equation("e"),
        ],
      },
      "a=1 b=1 c=2 d=3 e=2",
    ],
    // LaTeX gives these numbers, in ways Visual does not follow.
    "lettered rows of IEEEtran": [
      {
        class: "IEEEtran",
        body: [
          equation("a"),
          raw`\begin{IEEEeqnarray}{l}x\label{b}\IEEEyessubnumber\\y\IEEEyessubnumber\end{IEEEeqnarray}`,
          equation("c"),
        ],
      },
      "a=1 b=? c=?",
    ],
  });
});

describe("a package beside the paper", () => {
  const numbered = [
    heading("section", "s"),
    raw`\section*{Title}`,
    heading("subsection", "t"),
    raw`\begin{theorem}\label{a}X\end{theorem}`,
    equation("b"),
  ];
  const theorems = raw`\newtheorem{theorem}{Theorem}[section]`;
  check({
    "loading a base class preserves the template's own abstract": [
      {
        class: "frontiersSCNS",
        packages: { "frontiersSCNS.cls": raw`\LoadClass[twoside]{article}` },
        body: [
          raw`\begin{abstract}Text. \section{Keywords:} one\end{abstract}`,
          heading("section", "s"),
          equation("a"),
        ],
      },
      "s=1 a=1",
    ],
    "a local class inherits the numbering of the class it loads": [
      {
        class: "thesis",
        packages: { "thesis.cls": raw`\LoadClass[11pt,twoside]{report}` },
        body: [
          heading("chapter", "c"),
          heading("section", "s"),
          equation("a"),
          heading("chapter", "d"),
          equation("b"),
        ],
      },
      "c=1 s=1.1 a=1.1 d=2 b=2.1",
    ],
    "a class name inside an unused definition does not select a base class": [
      {
        class: "local",
        packages: { "local.cls": raw`\newcommand{\unused}{\LoadClass{book}}` },
        body: [heading("section", "s"), equation("a")],
      },
      "s=1 a=1",
    ],
    "only LoadClassWithOptions forwards the document options": [
      {
        class: "local[eqsecnum]",
        packages: { "local.cls": raw`\LoadClassWithOptions{revtex4-2}` },
        body: [heading("section", "s"), equation("a")],
      },
      "s=I a=1.1",
    ],
    "a reset before the heading also runs for an unnumbered heading": [
      {
        preamble: raw`\usepackage{local}`,
        packages: {
          "local.sty": raw`\renewcommand{\section}{\setcounter{equation}{0}%
% \setcounter{figure}{0}
  \@startsection {section}{1}{\z@}%
  {-6.0ex \@plus -1ex \@minus -.2ex}%
  {2.3ex \@plus.2ex}{\reset@font\large\bfseries}}
\renewcommand{\theequation}{\thesection.\arabic{equation}}`,
        },
        body: [
          heading("section", "s"),
          equation("a"),
          equation("b"),
          raw`\section*{Title}`,
          equation("c"),
          heading("section", "t"),
          equation("d"),
        ],
      },
      "s=1 a=1.1 b=1.2 c=1.1 t=2 d=2.1",
    ],
    "the spelling of the author's own command survives package loading": [
      {
        preamble: raw`\usepackage{local}\newcommand{\catZoom}{\stepcounter{equation}}`,
        packages: { "local.sty": raw`\renewcommand{\theequation}{\arabic{equation}}` },
        body: [raw`\catZoom`, equation("a")],
      },
      "a=2",
    ],
    "headings it styles with LaTeX's internal command": [
      {
        preamble: raw`\usepackage{local}${theorems}`,
        packages: {
          "local.sty": raw`\providecommand{\section}{}
\renewcommand{\section}{%
  \@startsection{section}{1}{\z@}%
    {-2.0ex \@plus -0.5ex \@minus -0.2ex}{1.5ex \@plus 0.3ex}%
    {\large\bf\raggedright}%
}
\providecommand{\subsection}{}
\renewcommand{\subsection}{\@startsection{subsection}{2}{\z@}{-1.8ex}{0.8ex}{\bf}}`,
        },
        body: numbered,
      },
      "s=1 t=1.1 a=1.1 b=1",
    ],
    "equations it numbers within sections": [
      {
        preamble: raw`\usepackage{local}${theorems}`,
        packages: { "local.sty": raw`\numberwithin{equation}{section}` },
        body: numbered,
      },
      "s=1 t=1.1 a=1.1 b=1.1",
    ],
  });
});

describe("a class that reads a file Visual cannot know", () => {
  const unknown = raw`\LoadClass{article}\input{size1\@ptsize.clo}`;
  const restart = raw`\@addtoreset{equation}{section}`;
  const own = raw`\renewcommand{\theequation}{\arabic{section}.\arabic{equation}}`;
  const body = [
    heading("section", "s"),
    equation("a"),
    raw`\begin{subequations}\label{g}\begin{equation}\label{h}x\end{equation}\end{subequations}`,
    heading("section", "t"),
    equation("b"),
  ];
  const local = (contents: string, preamble = ""): Paper => ({
    class: "local",
    preamble,
    packages: { "local.cls": contents },
    body,
  });
  check({
    "the author's later format stands where the class certainly restarts it": [
      local(unknown + restart, own),
      "s=1 a=1.1 g=1.2 h=1.2a t=2 b=2.1",
    ],
    "numbering within sections replaces a format made before the file": [
      local(
        raw`\renewcommand\theequation{\arabic{equation}}` + unknown,
        raw`\numberwithin{equation}{section}`,
      ),
      "s=1 a=1.1 g=1.2 h=1.2a t=2 b=2.1",
    ],
    "a plain format made after the file counts on": [
      local(unknown + raw`\renewcommand\theequation{\arabic{equation}}`),
      "s=1 a=1 g=2 h=2a t=2 b=3",
    ],
    // A missing input may replace an earlier format. A later format still needs any visible restart resolved.
    "a format made before the file is not known": [
      local(raw`\renewcommand\theequation{\arabic{equation}}` + unknown),
      "s=1 a=? g=? h=? t=2 b=?",
    ],
    "a format that prints a section needs a restart that is certain": [
      local(unknown, own),
      "s=1 a=? g=? h=? t=2 b=?",
    ],
    "a heading style made before the file still numbers and restarts": [
      local(
        raw`\LoadClass{article}\renewcommand{\section}{\setcounter{equation}{0}\@startsection{section}{1}{\z@}{-2ex}{1ex}{\large\bf}}\input{size1\@ptsize.clo}`,
        own,
      ),
      "s=1 a=1.1 g=1.2 h=1.2a t=2 b=2.1",
    ],
    "a restart after text where the class reads % as a letter": [
      local(
        unknown +
          "\n\\catcode`\\%=12\n\\newcommand\\journal[1]{\\link{A%2C#1}{#1}}\n\\catcode`\\%=14\n" +
          restart,
        own,
      ),
      "s=1 a=1.1 g=1.2 h=1.2a t=2 b=2.1",
    ],
  });
});

describe("a restart a class makes only on a condition", () => {
  const maybe = raw`\LoadClass{article}\newif\if@bysec\if@bysec\@addtoreset{equation}{section}\fi`;
  const option = raw`\DeclareOption{bysec}{\@addtoreset{equation}{section}}\ProcessOptions\LoadClass{article}`;
  const body = [heading("section", "s"), equation("a"), heading("section", "t"), equation("b")];
  const own = raw`\renewcommand{\theequation}{\arabic{section}.\arabic{equation}}`;
  check({
    "leaves the class's own count as it was": [
      { class: "local", packages: { "local.cls": maybe }, body },
      "s=1 a=1 t=2 b=2",
    ],
    "leaves a format that prints the section open": [
      { class: "local", preamble: own, packages: { "local.cls": maybe }, body },
      "s=1 a=? t=2 b=?",
    ],
    "is not made by an option the paper leaves out": [
      { class: "local", preamble: own, packages: { "local.cls": option }, body },
      "s=1 a=1.1 t=2 b=2.2",
    ],
  });
});

describe("only a declaration the counter reader receives can establish a number", () => {
  const body = [
    heading("section", "s"),
    equation("a"),
    equation("b"),
    heading("section", "t"),
    equation("c"),
  ];
  const own = raw`\renewcommand{\theequation}{\thesection.\arabic{equation}}`;
  const reset = raw`\@addtoreset{equation}{section}`;
  const numbered = "s=1 a=1.1 b=1.2 t=2 c=2.1";
  const unknown = "s=1 a=? b=? t=2 c=?";
  describe.each(["", raw`\input{size1\@ptsize.clo}`])("later input %j", (load) => {
    const local = (code: string, preamble = "", options = ""): Paper => ({
      class: "local" + options,
      body,
      preamble,
      packages: { "local.cls": raw`\LoadClass{article}` + code + load },
    });
    check({
      "reads a literal def alongside its restart": [
        local(reset + raw`\def\theequation{\thesection.\arabic{equation}}`),
        load ? unknown : numbered,
      ],
      "normalizes a literal register in a class, even beside a prefix": [
        local(reset + raw`\renewcommand{\theequation}{\thesection.\@arabic\c@equation}`),
        load ? unknown : numbered,
      ],
      "reads a primitive decimal register in a printed equation number": [
        local(reset + raw`\def\theequation{\thesection.\number\c@equation}`),
        load ? unknown : numbered,
      ],
      "reads the value of a count register in a printed equation number": [
        local(reset + raw`\renewcommand{\theequation}{\thesection.\the \c@equation}`),
        load ? unknown : numbered,
      ],
      "withholds a computed register whose extent cannot be established": [
        local(reset + raw`\def\theequation{\thesection.\number\numexpr\c@equation+1\relax}`),
        unknown,
      ],
      "does not mistake a longer internal name for a register": [
        local(reset + raw`\renewcommand{\theequation}{\thesection.\@arabic\c@equation@alt}`),
        unknown,
      ],
      "applies a restart from a selected deferred hook": [
        local(
          raw`\DeclareOption{bysec}{\AtBeginDocument{\@addtoreset{equation}{section}}}\ProcessOptions`,
          own,
          "[bysec]",
        ),
        numbered,
      ],
      "applies a selected option at ProcessOptions": [
        local(
          raw`\DeclareOption{bysec}{\@addtoreset{equation}{section}}\ProcessOptions`,
          own,
          "[bysec]",
        ),
        numbered,
      ],
      "applies a selected option at ProcessOptions star": [
        local(
          raw`\DeclareOption{bysec}{\@addtoreset{equation}{section}}\ProcessOptions*`,
          own,
          "[bysec]",
        ),
        numbered,
      ],
      "an omitted class option leaves the count alone": [
        local(
          raw`\DeclareOption{bysec}{\AtBeginDocument{\@addtoreset{equation}{section}}}\ProcessOptions`,
          own,
        ),
        load ? unknown : "s=1 a=1.1 b=1.2 t=2 c=2.3",
      ],
      // Package option forwarding is unresolved, unlike the explicit class option list.
      "an unselected package hook cannot establish a restart": [
        {
          class: "article",
          body,
          preamble: raw`\usepackage{opt}` + own,
          packages: {
            "opt.sty":
              raw`\DeclareOption{bysec}{\AtBeginDocument{\@addtoreset{equation}{section}}}\ProcessOptions` +
              load,
          },
        },
        unknown,
      ],
      "a hidden reset inside an opaque heading does not produce a plausible suffix": [
        local(
          raw`\newcommand\section{\ifcustom\else\setcounter{equation}\z@\fi\@startsection{section}{1}{0pt}{0pt}{0pt}{}}` +
            raw`\renewcommand\theequation{\thesection.\@arabic\c@equation}`,
        ),
        unknown,
      ],
      "a possible restart invalidates even a plain numeric format": [
        local(
          raw`\newif\if@maybe\if@maybe\@addtoreset{equation}{section}\fi`,
          raw`\renewcommand{\theequation}{\arabic{equation}}`,
        ),
        unknown,
      ],
    });
  });
});
