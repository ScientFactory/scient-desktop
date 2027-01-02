import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import {
  compileScientex,
  createHostedSession,
  createLatexEditorSourceSnapshot,
} from "@scientfactory/scientex";
import { describe, expect, it } from "vite-plus/test";
import { invertLatexSourcePatches, latexOwnedSourcePatch } from "../latexSourceEditPlan";

const raw = String.raw;

function open(source: string, compiled = compileScientex(source)) {
  let current = createLatexEditorSourceSnapshot(source);
  const session = createHostedSession(compiled, current, {
    reveal: () => {},
    write({ edit }) {
      const next = applyDocumentSourcePatches(current.source, edit.patches);
      const patches = invertLatexSourcePatches(current.source, edit.patches);
      current = createLatexEditorSourceSnapshot(next);
      return { accepted: true, snapshot: current, inverseEdit: { source: next, patches } };
    },
  });
  const { paper } = session;
  const views = () => Array.from({ length: paper.length }, (_, index) => paper.block(index));
  return {
    session,
    paper,
    views,
    source: () => current.source,
    references: () =>
      session.labels().map(({ key, number }) => `${key}=${number.replace(/\s/gu, "") || "?"}`),
    /** What the page prints before each caption, and nothing for a caption without a number. */
    prefixes: () =>
      views().flatMap(({ figure, figurePrefix, figureLayout, table }) =>
        figure || figureLayout?.caption || table?.caption
          ? [figurePrefix ?? figureLayout?.prefix ?? table?.prefix ?? ""]
          : [],
      ),
    edit(from: string, to: string) {
      const { source } = current;
      const at = source.indexOf(from);
      const patch = latexOwnedSourcePatch(source, at, at + from.length, to)!;
      return session.editSource({ source, patches: [patch] }, current);
    },
  };
}

const IMAGE = raw`\includegraphics[width=.4\linewidth]{a.png}`;
const caption = (key: string) => `\\caption{${key}}\\label{${key}}`;
const figure = (...lines: string[]) => raw`\begin{figure}[h]${lines.join("\n")}\end{figure}`;
const table = (...lines: string[]) =>
  raw`\begin{table}[h]${lines.join("\n")}\begin{tabular}{l}x\end{tabular}\end{table}`;
const fig = (key: string) => figure(IMAGE, caption(key));
const tab = (key: string) => table(caption(key));
const heading = (command: string, key: string) => `\\${command}{Title}\\label{${key}}`;
const panel = (key: string) =>
  raw`\begin{subfigure}{.3\linewidth}${IMAGE}${caption(key)}\end{subfigure}`;
const document = (body: readonly string[], preamble = "", name = "article") =>
  [
    `\\documentclass{${name}}`,
    raw`\usepackage{graphicx,amsmath,longtable}` + preamble,
    raw`\begin{document}`,
    ...body,
    raw`\end{document}`,
  ].join("\n\n");

type Paper = [name: string, body: readonly string[], expected: string, preamble?: string];

it.each([
  [
    raw`\usepackage[section]{algorithm}\usepackage{algorithmic}`,
    "algorithm",
    raw`\begin{algorithmic}\STATE Stop.\end{algorithmic}`,
  ],
  [raw`\usepackage[algosection,ruled]{algorithm2e}`, "algocf", raw`Stop.\;`],
])(
  "numbers captions independently of the algorithm renderer with %s",
  (preamble, counter, lines) => {
    const algorithm = (key: string) => raw`\begin{algorithm}${caption(key)}${lines}\end{algorithm}`;
    const { views, references, edit, paper } = open(
      document(
        [
          raw`\section{One}`,
          algorithm("a"),
          raw`\begin{algorithm}Plain\end{algorithm}`,
          algorithm("b"),
          raw`\setcounter{${counter}}{8}`,
          algorithm("c"),
          raw`\section{Two}`,
          algorithm("d"),
        ],
        preamble,
      ),
    );
    const headings = () => views().flatMap((b) => b.algorithm?.heading ?? []);
    expect(references()).toEqual(["a=1.1", "b=1.2", "c=1.9", "d=2.1"]);
    expect(headings()).toEqual([
      "Algorithm 1.1",
      "Algorithm",
      "Algorithm 1.2",
      "Algorithm 1.9",
      "Algorithm 2.1",
    ]);
    expect(edit(caption("a"), "")).toBe(true);
    expect(references()).toEqual(["b=1.1", "c=1.9", "d=2.1"]);
    expect(paper.history(false)).toBe(true);
    expect(references()).toEqual(["a=1.1", "b=1.2", "c=1.9", "d=2.1"]);
  },
);

// Every number below is what LaTeX writes for the same source, apart from each `?`.
const SECTIONS = [
  heading("section", "s"),
  fig("f"),
  tab("t"),
  raw`\appendix`,
  heading("section", "a"),
  fig("g"),
  tab("u"),
  heading("section", "b"),
  fig("h"),
];
const CHAPTERS = [
  raw`\frontmatter`,
  fig("z"),
  raw`\mainmatter`,
  heading("chapter", "c"),
  fig("f"),
  fig("g"),
  heading("chapter", "d"),
  fig("h"),
  tab("t"),
  raw`\backmatter`,
  raw`\chapter{Title}`,
  fig("i"),
];
describe("how a class numbers its figures and tables", () => {
  const classes: readonly Paper[] = [
    ["article", SECTIONS, "s=1 f=1 t=1 a=A g=2 u=2 b=B h=3"],
    ["IEEEtran", SECTIONS, "s=I f=1 t=I a=A g=2 u=II b=A h=3"],
    ["revtex4-2", SECTIONS, "s=I f=1 t=I a=A g=2 u=II b=B h=3"],
    ["elsarticle", SECTIONS, "s=1 f=1 t=1 a=AppendixA g=A.2 u=A.2 b=AppendixB h=B.3"],
    ["mnras", SECTIONS, "s=1 f=1 t=1 a=A g=A1 u=A1 b=B h=B1"],
    ["report", [fig("z"), ...CHAPTERS.slice(3, 9)], "z=1 c=1 f=1.1 g=1.2 d=2 h=2.1 t=2.1"],
    ["book", CHAPTERS, "z=1 c=1 f=1.1 g=1.2 d=2 h=2.1 t=2.1 i=2.2"],
    ["scrbook", CHAPTERS, "z=1 c=1 f=1.1 g=1.2 d=2 h=2.1 t=2.1 i=2.1"],
    ["memoir", CHAPTERS, "z=1 c=1 f=1.1 g=1.2 d=2 h=2.1 t=2.1 i=1"],
    ["amsbook", CHAPTERS, "z=1 c=1 f=1 g=2 d=2 h=1 t=1 i=1"],
  ];
  it.each(classes)("%s", (name, body, expected) => {
    expect(
      open(document(body, "", name))
        .references()
        .join(" "),
    ).toBe(expected);
  });
});

describe("what a document changes", () => {
  const papers: readonly Paper[] = [
    [
      "counters within a section, and formats of its own",
      [
        heading("section", "s"),
        fig("a"),
        tab("b"),
        heading("section", "t"),
        fig("c"),
        raw`\setcounter{figure}{6}\addtocounter{table}{2}`,
        fig("d"),
        tab("e"),
        raw`\counterwithout{figure}{section}`,
        fig("f"),
        raw`\renewcommand{\thefigure}{\Alph{figure}}\setcounter{figure}{2}`,
        fig("g"),
      ],
      "s=1 a=1.1 b=S1 t=2 c=2.1 d=2.7 e=S4 f=8 g=C",
      raw`\numberwithin{figure}{section}\renewcommand{\thetable}{S\arabic{table}}`,
    ],
    [
      "a count and a prefix set before the document begins",
      [fig("a"), fig("b")],
      "a=F-4 b=F-5",
      raw`\setcounter{figure}{3}\makeatletter\renewcommand{\p@figure}{F-}\makeatother`,
    ],
    [
      "a caption option",
      [heading("section", "s"), fig("a"), heading("section", "t"), fig("b"), tab("c")],
      "s=1 a=1.1 t=2 b=2.1 c=1",
      raw`\usepackage[figurewithin=section]{caption}`,
    ],
    [
      "a command and an environment of its own",
      [raw`\begin{plot}${IMAGE}\mycap{One}{a}\end{plot}`, raw`\plotof{b}`, fig("c")],
      "a=1 b=2 c=3",
      raw`\newcommand{\mycap}[2]{\caption{#1}\label{#2}}
\newenvironment{plot}{\begin{figure}[h]}{\end{figure}}
\newcommand{\plotof}[1]{\begin{figure}[h]X\mycap{#1}{#1}\end{figure}}`,
    ],
  ];
  it.each(papers)("%s", (_name, body, expected, preamble) => {
    expect(open(document(body, preamble)).references().join(" ")).toBe(expected);
  });
});

describe("only a caption takes a number", () => {
  const papers: readonly Paper[] = [
    [
      "algorithm2e can share the figure sequence",
      [fig("a"), raw`\begin{algorithm}\caption{Stop}\label{b}Stop.\;\end{algorithm}`, fig("c")],
      "a=1 b=2 c=3",
      raw`\usepackage[figure]{algorithm2e}`,
    ],
    [
      "a float without one, a starred one and several",
      [
        heading("section", "s"),
        figure(IMAGE, raw`\label{a}`),
        figure(IMAGE, raw`\caption*{b}\label{b}`),
        fig("c"),
        figure(IMAGE, caption("d"), IMAGE, caption("e")),
      ],
      "s=1 a=? b=? c=1 d=2 e=3",
      raw`\usepackage{caption}`,
    ],
    [
      "a label before it, or outside its group, names the section",
      [
        heading("section", "s"),
        fig("a"),
        figure(raw`\label{b}`, IMAGE, raw`\caption{b}`),
        figure(raw`{\small\caption{c}}\label{c}`),
        figure(raw`\begin{center}\caption{d\label{d}}\end{center}\label{e}`),
      ],
      "s=1 a=1 b=1 c=1 d=4 e=1",
    ],
    [
      "a long table, which takes one in any case",
      [
        raw`\begin{longtable}{l}x\end{longtable}`,
        raw`\begin{longtable}{l}\caption{a}\label{a}\endfirsthead\caption[]{a}\endhead x\end{longtable}`,
        tab("b"),
      ],
      "a=2 b=3",
    ],
    [
      "a caption of the other kind",
      [
        figure(
          raw`\begin{minipage}{.4\linewidth}\captionof{table}{a}\label{a}\end{minipage}`,
          raw`\begin{minipage}{.4\linewidth}\captionsetup{type=table}${caption("b")}\end{minipage}`,
          caption("c"),
        ),
        tab("d"),
        raw`\begin{center}\captionof{figure}{e}\label{e}\end{center}`,
      ],
      "a=1 b=2 c=1 d=3 e=2",
      raw`\usepackage{caption}`,
    ],
    [
      "panels before and after it, and a float that continues",
      [
        figure(panel("a"), panel("b"), caption("c")),
        figure(raw`\ContinuedFloat`, panel("d"), caption("e")),
        figure(caption("f"), panel("g")),
        figure(panel("h")),
        fig("i"),
      ],
      "a=1a b=1b c=1 d=1c e=1 f=2 g=2a h=3a i=4",
      raw`\usepackage{subcaption}`,
    ],
  ];
  it.each(papers)("%s", (_name, body, expected, preamble) => {
    expect(open(document(body, preamble)).references().join(" ")).toBe(expected);
  });
});

// LaTeX gives these numbers, in ways Visual does not follow. A reference still finds its label.
describe("gives no number rather than a wrong one", () => {
  const papers: readonly Paper[] = [
    [
      "after a caption LaTeX may not run, until the counter is set",
      [
        fig("a"),
        raw`\mystery{\captionof{figure}{x}}`,
        fig("b"),
        raw`\setcounter{figure}{6}`,
        fig("c"),
      ],
      "a=1 b=? c=7",
    ],
    [
      "for panels that a command prints",
      [figure(raw`\subfloat[x\label{a}]{X}\subfloat[x]{X\label{b}}`, caption("c")), fig("d")],
      "a=? b=? c=1 d=2",
      raw`\usepackage{subfig}`,
    ],
    [
      "where two ways through a condition differ",
      [raw`\ifnum\day>9 ${fig("a")}\else\fi`, fig("b"), tab("c")],
      "a=1 b=? c=1",
    ],
  ];
  it.each(papers)("%s", (_name, body, expected, preamble) => {
    const { references, session } = open(document(body, preamble));
    expect(references().join(" ")).toBe(expected);
    expect(session.labels().length).toBe(expected.split(" ").length);
  });
});

describe("an algorithm counter the author declares", () => {
  const algorithm = (key: string) => raw`\begin{algorithm}${caption(key)}\end{algorithm}`;
  const statement = (key: string) => raw`\begin{algorithm}\label{${key}}Stop.\end{algorithm}`;
  const sections = (one: (key: string) => string) => [
    heading("section", "s"),
    one("a"),
    one("b"),
    heading("section", "t"),
    one("c"),
  ];
  const papers: readonly Paper[] = [
    [
      "as a theorem within sections",
      sections(statement),
      "s=1 a=1.1 b=1.2 t=2 c=2.1",
      raw`\usepackage{amsthm}\newtheorem{algorithm}{Algorithm}[section]`,
    ],
    [
      "as a theorem within a counter Visual does not follow there",
      sections(statement),
      "s=1 t=2",
      raw`\usepackage{amsthm}\newtheorem{algorithm}{Algorithm}[subsection]`,
    ],
    [
      "as a theorem without a number, whose labels name the section",
      sections(statement),
      "s=1 a=1 b=1 t=2 c=2",
      raw`\usepackage{amsthm}\newtheorem*{algorithm}{Algorithm}`,
    ],
    [
      "as a counter that restarts in every section",
      sections((key) => raw`\begin{steps}\label{${key}}Stop.\end{steps}`),
      "s=1 a=1.1 b=1.2 t=2 c=2.1",
      raw`\newcounter{algorithm}[section]\renewcommand{\thealgorithm}{\thesection.\arabic{algorithm}}
\newenvironment{steps}{\refstepcounter{algorithm}}{}`,
    ],
    [
      "as a float within sections",
      sections(algorithm),
      "s=1 a=1.1 b=1.2 t=2 c=2.1",
      raw`\usepackage{float}\newfloat{algorithm}{tbp}{loa}[section]`,
    ],
    [
      "as a caption type that restarts in each section",
      sections(algorithm),
      "s=1 a=1.1 b=1.2 t=2 c=2.1",
      raw`\usepackage{caption}\DeclareCaptionType[within=section]{algorithm}[Algorithm]`,
    ],
    [
      "or leaves to a package Visual does not read",
      [raw`\setcounter{algorithm}{2}`, algorithm("a")],
      "a=A3",
      raw`\renewcommand{\thealgorithm}{A\arabic{algorithm}}`,
    ],
  ];
  it.each(papers)("%s", (_name, body, expected, preamble) => {
    expect(open(document(body, preamble)).references().join(" ")).toBe(expected);
  });
});

describe("a restated float, which opens without a group of its own", () => {
  const restated = (env: string, body: string) =>
    raw`\begin{restatable}{${env}}{key}${body}\end{restatable}`;
  const papers: readonly Paper[] = [
    ["algorithm without a theorem of that name", [restated("algorithm", "x")], "a=1 b=2 c=1"],
    ["figure with a caption", [restated("figure", raw`\caption{x}`)], "a=1 b=? c=?"],
    ["long table", [restated("longtable", "x")], "a=1 b=2 c=?"],
    [
      "inside a group that is not its float",
      [raw`{\renewcommand{\thetable}{Z}${restated("figure", "x")}\captionof{table}{x}\label{x}}`],
      "a=1 x=Z b=2 c=2",
    ],
    [
      "before a caption it does not hold",
      [
        raw`{\renewcommand{\thetable}{Z}${restated("figure", "x")}\begin{plate}\caption{x}\end{plate}}`,
      ],
      "a=1 b=? c=?",
    ],
  ];
  it.each(papers)("%s", (_name, body, expected) => {
    const source = document([fig("a"), ...body, fig("b"), tab("c")], raw`\usepackage{thm-restate}`);
    expect(open(source).references().join(" ")).toBe(expected);
  });
});

describe("the branches of a condition leave different captions", () => {
  const either = (one: string, two = "") =>
    raw`\ifnum\day>40${one}` + (two && raw`\else${two}`) + raw`\fi`;
  const type = (name: string) => raw`\captionsetup{type=${name}}`;
  const algorithm = raw`\begin{algorithm}${caption("g")}\end{algorithm}`;
  const packages = raw`\usepackage{caption,subcaption,algorithm}`;
  const continued = raw`\ContinuedFloat`;
  const papers: readonly Paper[] = [
    [
      "one continues the last number",
      [fig("a"), figure(either(continued), caption("x")), fig("b"), tab("t")],
      "a=1 x=? b=? t=1",
    ],
    [
      "the other continues it",
      [fig("a"), figure(either("x", continued), caption("x")), fig("b"), tab("t")],
      "a=1 x=? b=? t=1",
    ],
    [
      "both continue it",
      [fig("a"), figure(either(continued, continued), caption("x")), fig("b")],
      "a=1 x=1 b=2",
    ],
    [
      "the panels may continue too, until the counter is set",
      [
        figure(panel("p"), caption("a")),
        figure(either(continued), panel("q"), caption("x")),
        raw`\setcounter{figure}{3}`,
        figure(panel("r"), caption("b")),
      ],
      "p=1a a=1 q=? x=? r=4a b=4",
    ],
    [
      "what may restart with the float is not known either",
      [
        raw`\begin{equation}x\label{e}\end{equation}`,
        fig("a"),
        raw`\begin{equation}x\label{f}\end{equation}`,
        figure(either(continued), caption("x")),
        raw`\begin{equation}x\label{g}\end{equation}`,
      ],
      "e=1 a=1 f=1 x=? g=?",
      packages + raw`\makeatletter\@addtoreset{equation}{figure}\makeatother`,
    ],
    [
      "each names a kind, in either order",
      [
        figure(either(type("table"), type("figure")), raw`\caption{x}`),
        algorithm,
        raw`\setcounter{figure}{4}\setcounter{table}{4}`,
        figure(either(type("figure"), type("table")), raw`\caption{x}`),
        fig("b"),
        tab("t"),
      ],
      "g=1 b=? t=?",
    ],
    [
      "only one names a kind",
      [figure(either(type("algorithm")), raw`\caption{x}`), fig("b"), tab("t"), algorithm],
      "b=? t=1 g=?",
    ],
    [
      "both name one kind",
      [figure(either(type("table"), type("table")), caption("x")), fig("b"), tab("t")],
      "x=1 b=1 t=2",
    ],
    [
      "no caption takes the number in doubt",
      [figure(either(type("table")), raw`\caption*{x}`), fig("b"), tab("t")],
      "b=1 t=1",
    ],
    [
      "a box inside leaves open whether a panel after it continues",
      [
        figure(
          raw`\begin{minipage}{1cm}${either(type("table"))}\caption{x}\end{minipage}`,
          raw`\setcounter{figure}{4}`,
          panel("p"),
        ),
      ],
      "p=?",
    ],
    [
      "one prints a caption of another kind",
      [
        figure(either(raw`\begin{center}\captionof{table}{x}\end{center}`), caption("x")),
        fig("b"),
        tab("t"),
      ],
      "x=1 b=2 t=?",
    ],
  ];
  it.each(papers)("%s", (_name, body, expected, preamble = packages) => {
    expect(open(document(body, preamble)).references().join(" ")).toBe(expected);
  });
});

it("a starred caption takes no number, whatever it stands in", () => {
  const body = [raw`\begin{plate}\caption*{x}\end{plate}`, fig("a"), tab("b")];
  const { references } = open(document(body, raw`\usepackage{caption}`));
  expect(references()).toEqual(["a=1", "b=1"]);
});

describe("captions of other floats", () => {
  const scheme = raw`\begin{scheme}\begin{center}{\small\caption{x}}${IMAGE}\end{center}\end{scheme}`;
  const papers: readonly (readonly [string, readonly string[], string, string, string])[] = [
    [
      "newfloat",
      [scheme],
      "a=1 b=2 c=1",
      "article",
      raw`\usepackage{float}\newfloat{scheme}{tbp}{los}`,
    ],
    [
      "starred",
      [raw`\begin{scheme*}\caption{x}\end{scheme*}`],
      "a=1 b=2 c=1",
      "article",
      raw`\usepackage{float}\newfloat{scheme}{tbp}{los}`,
    ],
    [
      "DeclareCaptionType",
      [scheme],
      "a=1 b=2 c=1",
      "article",
      raw`\usepackage{caption}\DeclareCaptionType[fileext=los]{scheme}[Scheme][List]`,
    ],
    [
      "DeclareFloatingEnvironment",
      [scheme],
      "a=1 b=2 c=1",
      "article",
      raw`\usepackage{newfloat}\DeclareFloatingEnvironment{scheme}`,
    ],
    [
      "captionof changes the type until the enclosing group ends",
      [raw`\begin{scheme}\captionof{table}{One}\label{t}${caption("u")}\end{scheme}`],
      "a=1 t=1 u=2 b=2 c=3",
      "article",
      raw`\usepackage{caption,newfloat}\DeclareFloatingEnvironment{scheme}`,
    ],
    [
      "a declaration inside an unused macro does not define the float",
      [scheme],
      "a=1 b=? c=?",
      "article",
      raw`\usepackage{float}\newcommand{\unused}{\newfloat{scheme}{tbp}{los}}`,
    ],
    ["achemso", [scheme], "a=1 b=2 c=1", "achemso", ""],
    [
      "a teaser, which is a figure",
      [raw`\begin{teaserfigure}${caption("x")}\end{teaserfigure}`],
      "a=1 x=2 b=3 c=1",
      "acmart",
      "",
    ],
    [
      "a teaser after panels without a caption",
      [figure(panel("p")), raw`\begin{teaserfigure}${caption("x")}\end{teaserfigure}`],
      "a=1 p=2a x=3 b=4 c=1",
      "acmart",
      raw`\usepackage{subcaption}`,
    ],
    ["an environment Visual does not know", [scheme], "a=1 b=? c=?", "article", ""],
    [
      "an unknown one after a known one",
      [scheme, raw`\begin{plate}\caption{x}\end{plate}`],
      "a=1 b=? c=?",
      "achemso",
      "",
    ],
  ];
  it.each(papers)("%s", (_name, body, expected, name, preamble) => {
    const source = document([fig("a"), ...body, fig("b"), tab("c")], preamble, name);
    expect(open(source).references().join(" ")).toBe(expected);
  });
});

it("shows a duplicate label as unresolved, whatever repeats it", () => {
  const { paper } = open(document([fig("a"), tab("a"), raw`See \ref{a} and \ref{b}.`, fig("b")]));
  expect(JSON.stringify(paper.block(2).tree)).toMatch(/"text":"\?".*"text":"2"/u);
});

describe("while editing", () => {
  const source = document(
    [
      heading("section", "s"),
      raw`See \ref{a}, \ref{b}, \ref{c} and \ref{d}.`,
      fig("a"),
      heading("section", "t"),
      fig("b"),
      raw`\begin{figure}[h]${IMAGE}\caption*{Plain}\end{figure}`,
      tab("c"),
      "Middle.",
      fig("d"),
    ],
    raw`\usepackage{caption}\numberwithin{figure}{section}
\newcommand{\mycap}[1]{\captionof{figure}{#1}}\newcommand{\named}[1]{\mycap{#1}}
\newcommand{\plotof}[1]{\begin{figure}[h]X\caption{#1}\label{#1}\end{figure}}`,
  );
  const numbers = "s=1 a=1.1 t=2 b=2.1 c=1 d=2.2";

  it("prints the number its references give", () => {
    const { references, prefixes } = open(source);
    expect(references().join(" ")).toBe(numbers);
    expect(prefixes()).toEqual(["Figure 1.1: ", "Figure 2.1: ", "Table 1: ", "Figure 2.2: "]);
  });

  type Edit = readonly [name: string, from: string, to: string, expected: string];
  const inPlace: readonly Edit[] = [
    [
      "moves a label before its caption",
      raw`\caption{b}\label{b}`,
      raw`\label{b}\caption{b}`,
      "s=1 a=1.1 t=2 b=? c=1 d=2.2",
    ],
    ["repeats a label", raw`\label{d}`, raw`\label{a}`, "s=1 a=1.1 t=2 b=2.1 c=1 a=2.2"],
    [
      "makes a section unnumbered",
      raw`\section{Title}\label{t}`,
      raw`\section*{Title}\label{t}`,
      "s=1 a=1.1 t=1 b=1.2 c=1 d=1.3",
    ],
    [
      "sets the counter",
      "Middle.",
      raw`Middle \setcounter{figure}{6}.`,
      "s=1 a=1.1 t=2 b=2.1 c=1 d=2.7",
    ],
    [
      "adds a second caption",
      raw`\caption{b}\label{b}`,
      raw`\caption{b}\label{b}\caption{x}`,
      "s=1 a=1.1 t=2 b=2.1 c=1 d=2.3",
    ],
    [
      "adds a caption in the text",
      "Middle.",
      raw`Middle \captionof{figure}{x}\label{x}.`,
      "s=1 a=1.1 t=2 b=2.1 c=1 x=2.2 d=2.3",
    ],
    [
      "adds a caption from a command",
      "Middle.",
      raw`Middle \mycap{x}.`,
      "s=1 a=1.1 t=2 b=2.1 c=1 d=2.3",
    ],
    [
      "adds a float from a command",
      "Middle.",
      raw`\plotof{x}`,
      "s=1 a=1.1 t=2 b=2.1 c=1 x=2.2 d=2.3",
    ],
    [
      "adds a caption from a plain command",
      "Middle.",
      raw`Middle \named{x}.`,
      "s=1 a=1.1 t=2 b=2.1 c=1 d=2.3",
    ],
    [
      "adds a caption Visual cannot follow",
      "Middle.",
      raw`\mystery{\captionof{figure}{x}}`,
      "s=1 a=1.1 t=2 b=2.1 c=1 d=?",
    ],
    ["deletes a float", fig("b"), "", "s=1 a=1.1 t=2 c=1 d=2.1"],
    ["removes a caption", raw`\caption{b}\label{b}`, "", "s=1 a=1.1 t=2 c=1 d=2.1"],
    ["stars one", raw`\caption{b}`, raw`\caption*{b}`, "s=1 a=1.1 t=2 b=? c=1 d=2.1"],
    [
      "numbers a starred one",
      raw`\caption*{Plain}`,
      raw`\caption{Plain}`,
      "s=1 a=1.1 t=2 b=2.1 c=1 d=2.3",
    ],
  ];
  it.each(inPlace)("%s, then undoes and redoes it", (_name, from, to, expected) => {
    const { edit, paper, references, source: written, views } = open(source);
    const before = views();
    const matches = () => {
      const fresh = open(written());
      expect(views()).toEqual(fresh.views());
      expect(references()).toEqual(fresh.references());
    };
    expect(edit(from, to)).toBe(true);
    expect(references().join(" ")).toBe(expected);
    matches();
    expect(paper.history(false)).toBe(true);
    expect(written()).toBe(source);
    expect(views()).toEqual(before);
    expect(references().join(" ")).toBe(numbers);
    expect(paper.history(true)).toBe(true);
    matches();
  });

  it("reads the same numbers from a document compiled in the worker", () => {
    const { references, views } = open(source, structuredClone(compileScientex(source)));
    expect(references().join(" ")).toBe(numbers);
    expect(views()).toEqual(open(source).views());
  });
});
