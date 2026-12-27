import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { article, project, save, walk } from "./latexVisualDocument.testkit";

const setup = String.raw`\usepackage{tabularx,xcolor}
\newcommand{\jump}[1]{\hyperlink{item#1}{\textcolor{blue}{\textbf{[#1]}}}}
\newcommand{\banner}[2]{{\color{red}#1}\par\vspace{2pt}{\bfseries #2\par}}
\newcommand{\noteBox}[2]{\noindent\colorbox{white}{\textcolor{blue}{\bfseries #1}\par#2}\par}
\newcolumntype{L}[1]{>{\raggedright\arraybackslash}p{#1}}
\newcommand{\record}[3]{\textcolor{red}{\bfseries #1}&\textbf{#2}&#3\\}
\newenvironment{records}{\begingroup\rowcolors{2}{gray}{white}\tabularx{\linewidth}{L{9mm}L{20mm}X}\rowcolor{black}\color{white}\bfseries Key&\color{white}\bfseries Item&\color{white}\bfseries Notes\\}{\endtabularx\endgroup}
`;
const body = String.raw`\color{black}
\banner{A}{Start here}
\noteBox{Definitions}{A formula $x$ and a link \jump{1}.}
\begin{records}
\record{1}{Alpha}{A value $x_1$.}
\record{2}{Beta}{A value $x_2$.}
\end{records}
`;
const inClass = (name: string, source: string) => source.replace("{article}", "{" + name + "}");

/** Edits the first text holding `from`, or the second cell of a plain table. */
const replaceField = (from: string, to: string) => (content: JSONContent) => {
  const nodes = walk(content);
  const field = nodes.find((n) => n.text?.includes(from));
  if (field) field.text = field.text!.replace(from, to);
  else nodes.find((n) => n.attrs?.kind === "table")!.attrs!.rows[0][1] = to;
};

describe("literal layout macros", () => {
  it("reads each declared field and keeps source outside an edited one byte-identical", () => {
    const source = article(body, setup).replaceAll("\n", "\r\n");
    const nodes = walk(project(source).content);
    expect(nodes.filter((n) => n.type === "latexRawBlock")).toHaveLength(0);
    expect(nodes.filter((n) => n.attrs?.layout?.role).map((n) => n.attrs?.layout.role)).toEqual([
      "heading",
      "callout",
      "grid",
    ]);
    expect(nodes.find((n) => n.attrs?.layout?.role === "grid")?.attrs?.layout.header).toEqual([
      "Key",
      "Item",
      "Notes",
    ]);
    expect(nodes.filter((n) => n.type === "latexInlineMath")).toHaveLength(3);
    expect(nodes.find((n) => n.attrs?.name === "proseMacro")?.attrs?.raw).toBe("\\jump{1}");
    let before = source;
    for (const key of ["Beta", "Definitions", "Start here", "x_2"]) {
      const replacement = key === "x_2" ? "x_3" : key + " changed";
      const next = save(before, (content) => {
        const field = walk(content).find((n) => n.text === key || n.attrs?.tex === key)!;
        if (field.text) field.text = replacement;
        else field.attrs!.tex = replacement;
      });
      expect(next).toBe(before.replace(key, replacement));
      before = next!;
    }
  });

  it.each([
    {
      name: "a reading-list title beside its link target",
      source: article(
        String.raw`\paper{7}{J. Doe}{2026}{https://example.org/a-b}{A title with $x$}`,
        setup +
          String.raw`\newcommand{\paper}[5]{\par\hypertarget{item#1}{}\noindent\begin{minipage}[t]{8mm}\bfseries #1\end{minipage}\begin{minipage}[t]{\dimexpr\linewidth-9mm\relax}\RaggedRight\textbf{#2}\enspace{\small #3}\par\href{#4}{#5}\end{minipage}\par\vspace{4pt}}
`,
      ),
      from: "A title",
      to: "New title",
    },
    {
      name: "a grouped table with a local stretch and custom columns",
      source: article(
        String.raw`\begingroup\renewcommand{\arraystretch}{1.25}
\begin{tabularx}{\linewidth}{@{}L{30mm}X@{}}
Left & Right\\
\end{tabularx}\endgroup`,
        setup,
      ),
      from: "Right",
      to: "Edited",
    },
    {
      name: "the calling argument of a forwarded layout",
      source: article(
        "\\outercard{First}{Second}",
        setup +
          String.raw`\newcommand{\outercard}[2]{\middlecard{#1}{#2}}
\newcommand{\middlecard}[2]{\banner{#1}{#2}}
`,
      ),
      from: "Second",
      to: "Updated",
    },
    {
      name: "a paragraph of a panel composed from nested styles",
      source: article(
        "\\card{One}{Two}{Three}",
        setup +
          String.raw`\newcommand{\strongword}[1]{\textbf{#1}}
\newcommand{\card}[3]{\colorbox{blue}{\begin{minipage}{\linewidth}\textcolor{white}{\strongword{#1}}\par\textit{\textsf{#2}}\par#3\end{minipage}}}
`,
      ),
      from: "Three",
      to: "New",
    },
    {
      name: "a paragraph beside grouped styles, one of them not displayable",
      source: article(
        "Before \\attention{important} and \\tinyword{small} after.",
        String.raw`\newcommand{\attention}[1]{{\bfseries\color{blue}#1}}
\newcommand{\tinyword}[1]{{\tiny #1}}
`,
      ),
      from: " after.",
      to: " later.",
    },
    {
      name: "a letterhead that holds a line break",
      source: inClass(
        "letter",
        article(
          "\\begin{letterhead}\nHere is the message.\n\nSigned,\\\\ Name\n\\end{letterhead}",
          "\\usepackage{uvaletter}\n",
        ),
      ),
      from: "Here is the message.",
      to: "New message.",
    },
    {
      name: "a line beside a protected note holding a source comment",
      source: article(String.raw`\noindent
\textbf{Author}\footnote{% keep this
 Thanks to collaborators.} \\
{\footnotesize University of Example} \\
{\footnotesize Research Institute}`),
      from: "University",
      to: "College",
    },
    {
      name: "a nested abstract before later local declarations",
      source: article(
        String.raw`\begin{multicols}{3}
\begin{abstract}
Original words.
\end{abstract}

\section{Background}
\mystery{Private}

\newcommand{\figurewidth}{0.45\columnwidth}

More words.
\end{multicols}`,
        "\\usepackage{multicol}\n",
      ),
      from: "Original",
      to: "Revised",
    },
  ])("edits only $name", ({ source, from, to }) => {
    expect(save(source, replaceField(from, to))).toBe(source.replace(from, to));
  });

  it.each([
    [
      "one transaction spanning two macro fields",
      (content: JSONContent) => {
        for (const node of walk(content)) {
          if (node.text === "Start here" || node.text === "Beta") node.text += " changed";
        }
      },
    ],
    [
      "fields moved to another argument",
      (content: JSONContent) => {
        walk(content)
          .find((n) => n.attrs?.layout?.role === "grid")!
          .content!.reverse();
      },
    ],
  ])("refuses %s", (_name, change) => {
    expect(save(article(body, setup), change)).toBeNull();
  });

  const chain = (definition: string) =>
    article("\\chain{A}{B}", setup + "\\newcommand{\\chain}[2]{" + definition + "}\n");
  const banner = String.raw`\newcommand{\banner}[2]{{\bannerface{#1}\par}{#2\par}}`;
  const face = String.raw`\newcommand{\bannerface}[1]{\textbf{#1}}`;
  const helped = (definitions: string, before = "") =>
    article(before + "\\banner{Title}{Subtitle}", definitions + "\n" + banner + "\n");
  it.each([
    [
      "heading",
      "consecutive inline arguments",
      article("\\pair{A}{B}", "\\newcommand{\\pair}[2]{{#1}{#2}}\n"),
    ],
    ["grid", "reordered row arguments", article(body, setup.replace("&\\textbf{#2}&#3", "&#3&#2"))],
    ["grid", "a repeated row argument", article(body, setup.replace("&#3", "&#2"))],
    [
      "grid",
      "an unknown row command",
      article(body, setup.replace("\\textbf{#2}", "\\unknown{#2}")),
    ],
    ["grid", "a redefined row", article(body, setup + "\\renewcommand{\\record}[3]{#1#2#3}\n")],
    ["heading", "a cyclic path", chain("\\chain{#1}{#2}")],
    ["heading", "a path that swaps its arguments", chain("\\banner{#2}{#1}")],
    ["heading", "a path that repeats an argument", chain("\\banner{#1}{#1}")],
    ["heading", "a path that adds to an argument", chain("\\banner{#1}{#2!}")],
    ["heading", "a shadowed path", chain("\\banner{#1}{#2}}\\renewcommand{\\banner}[2]{#2#1")],
    [
      "macroLayout",
      "a helper the body redefines before the call",
      helped(face, "\\renewcommand{\\bannerface}[1]{Hidden}\n\n"),
    ],
    [
      "macroLayout",
      "two helpers that call each other",
      helped(
        "\\newcommand{\\bannerface}[1]{\\otherface{#1}}\n\\newcommand{\\otherface}[1]{\\bannerface{#1}}",
      ),
    ],
    [
      "macroLayout",
      "a helper with an optional default",
      helped("\\newcommand{\\bannerface}[1][default]{\\textbf{#1}}"),
    ],
    [
      "macroLayout",
      "a helper whose built-in command was redefined",
      helped(face + "\n\\renewcommand{\\textbf}[1]{#1}"),
    ],
    ["panel", "a poster block outside a poster class", article("\\block{Example}{Body}")],
    [
      "panel",
      "a redefined poster block",
      inClass("tikzposter", article("\\block{Example}{Body}", "\\newcommand{\\block}[2]{#2}")),
    ],
    [
      "panel",
      "a poster box missing an argument",
      inClass("modernposter", article("\\doubleposterbox{One}{Two}{Three}")),
    ],
    ["panel", "a slide outside its class", article("\\normalpage{Title}{Content}")],
    [
      "panel",
      "a placed text missing its body",
      inClass("ffslides", article("\\ctext[c]{1}{2}{3}")),
    ],
    [
      "panel",
      "a redefined slide item",
      inClass("ffslides", article("\\qi{Uncertain}", "\\renewcommand{\\qi}[1]{#1}")),
    ],
  ])("draws no %s for %s", (refused, _name, source) => {
    for (const node of walk(project(source).content))
      expect([node.attrs?.layout?.kind, node.attrs?.layout?.role]).not.toContain(refused);
  });
});

it.each(["\\begin{tabular}{lcr}", "\\begin{tabularx}{\\linewidth}{L{18mm}Xr}"])(
  "reads and saves nested row commands in %s",
  (opening) => {
    const source = article(
      [
        opening,
        "\\indirectrow{Index}{Same}{Same}",
        "\\indirectrow{Value}{Same}{Same}",
        opening.includes("tabularx") ? "\\end{tabularx}" : "\\end{tabular}",
      ].join("\n"),
      setup + "\\newcommand{\\indirectrow}[3]{\\record{#1}{#2}{#3}}\n",
    );
    const next = save(source, (doc) => {
      const grid = doc.content![0]!;
      expect(grid.attrs?.layout?.role).toBe("grid");
      expect(grid.content).toHaveLength(6);
      expect(grid.content![5]!.attrs?.layout?.alignment).toBe("right");
      walk(grid.content![5]!).find((n) => n.text === "Same")!.text = "New";
    });
    expect(next).toBe(source.replace("{Value}{Same}{Same}", "{Value}{Same}{New}"));
  },
);

it.each([
  [
    "modernposter",
    String.raw`\begin{postercolumn}
\doubleposterbox[0.6]{First}{Repeat}{Second}{Change $x$}
\end{postercolumn}`,
  ],
  [
    "tikzposter",
    String.raw`\begin{columns}
\column{.45}
\block[titlewidthscale=.8]{First}{Repeat}
\column{.55}
\block{Second}{Change $x$}
\end{columns}`,
  ],
  [
    "xebaposter",
    String.raw`\begin{poster}{background=plain}{}{Title}{Authors}{}
\headerbox{Second}{name=box,column=0,row=0}{Change $x$}
\end{poster}`,
  ],
  ["ffslides", "\\normalpage[.12][.89]{Title}{\\qi[1.]{Change $x$}}"],
  ["ffslides", "\\blankpage\n\\ctext[c]{.1}{.2}{.3}{Change $x$}"],
  ["ffslides", "\\btext[l][style={a,b}]{.1}{.2}{.3}{Change $x$}"],
  [
    "dinbrief",
    "\\begin{letter}{Recipient\\\\Address}\n\\opening{Hello}\n\\Einrueckung{Change $x$}\n\\closing{Regards\\\\Sender}\n\\end{letter}",
  ],
])("edits only an argument in %s and keeps its exact layout on reopen", (name, body) => {
  const source = inClass(name, article(body));
  const next = save(source, (c) => {
    const nodes = walk(c);
    expect(nodes.some((n) => n.attrs?.layout?.role === "panel")).toBe(true);
    nodes.find((n) => n.text === "Change ")!.text = "Edited ";
  });
  expect(next).toBe(source.replace("Change ", "Edited "));
  const math = save(next!, (c) => {
    walk(c).find((n) => n.type === "latexInlineMath")!.attrs!.tex = "y";
  });
  expect(math).toBe(next!.replace("$x$", "$y$"));
});
