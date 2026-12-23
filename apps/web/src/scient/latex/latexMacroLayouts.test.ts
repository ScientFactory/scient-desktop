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

describe("literal layout macros", () => {
  it("reads headings, notes, inline labels and tabularx rows from their declarations", () => {
    const { content } = project(article(body, setup));
    const nodes = walk(content);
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
  });
  it("keeps source outside each edited field byte-identical, including row macros and the preamble", () => {
    const source = article(body, setup).replaceAll("\n", "\r\n");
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
  it("keeps a reading-list title editable and its link target intact", () => {
    const source = article(
      String.raw`\paper{7}{J. Doe}{2026}{https://example.org/a-b}{A title with $x$}`,
      setup +
        String.raw`\newcommand{\paper}[5]{\par\hypertarget{item#1}{}\noindent\begin{minipage}[t]{8mm}\bfseries #1\end{minipage}\begin{minipage}[t]{\dimexpr\linewidth-9mm\relax}\RaggedRight\textbf{#2}\enspace{\small #3}\par\href{#4}{#5}\end{minipage}\par\vspace{4pt}}
`,
    );
    const next = save(source, (content) => {
      const title = walk(content).find((n) => n.text?.startsWith("A title"))!;
      title.text = title.text!.replace("A title", "New title");
    });
    expect(next).toBe(source.replace("A title", "New title"));
  });
  it("retains the cross-container guard when one transaction spans different macro fields", () => {
    const source = article(body, setup);
    expect(
      save(source, (content) => {
        for (const node of walk(content)) {
          if (node.text === "Start here" || node.text === "Beta") node.text += " changed";
        }
      }),
    ).toBeNull();
  });
  it("does not turn consecutive inline arguments into a heading", () => {
    const { content } = project(article("\\pair{A}{B}", "\\newcommand{\\pair}[2]{{#1}{#2}}\n"));
    expect(walk(content).some((n) => n.attrs?.layout?.role === "heading")).toBe(false);
  });
  it("refuses field reordering instead of moving text between arguments", () => {
    const source = article(body, setup);
    expect(
      save(source, (content) => {
        const grid = walk(content).find((n) => n.attrs?.layout?.role === "grid")!;
        grid.content!.reverse();
      }),
    ).toBeNull();
  });
  it("leaves unrecognized rows and reordered or repeated arguments in source", () => {
    for (const other of [
      setup.replace("&\\textbf{#2}&#3", "&#3&#2"),
      setup.replace("&#3", "&#2"),
      setup.replace("\\textbf{#2}", "\\unknown{#2}"),
      setup + "\\renewcommand{\\record}[3]{#1#2#3}\n",
    ]) {
      const { content } = project(article(body, other));
      expect(walk(content).some((n) => n.attrs?.layout?.role === "grid")).toBe(false);
    }
  });
  it("keeps the local array stretch and custom column types on a grouped table", () => {
    const source = article(
      String.raw`\begingroup\renewcommand{\arraystretch}{1.25}
\begin{tabularx}{\linewidth}{@{}L{30mm}X@{}}
Left & Right\\
\end{tabularx}\endgroup`,
      setup,
    );
    const next = save(source, (content) => {
      const table = walk(content).find((n) => n.attrs?.kind === "table")!;
      table.attrs!.rows[0][1] = "Edited";
    });
    expect(next).toBe(source.replace("Right", "Edited"));
  });
});

it("edits the calling arguments of forwarded layouts without expanding authored macros", () => {
  const preamble =
    setup +
    String.raw`\newcommand{\outercard}[2]{\middlecard{#1}{#2}}
\newcommand{\middlecard}[2]{\banner{#1}{#2}}
`;
  const source = article("\\outercard{First}{Second}", preamble);
  const next = save(source, (c) => {
    walk(c).find((n) => n.text === "Second")!.text = "Updated";
  });
  expect(next).toBe(source.replace("Second", "Updated"));
});
it("rejects cyclic, shadowed and computed forwarding paths", () => {
  for (const def of [
    "\\chain{#1}{#2}",
    "\\banner{#2}{#1}",
    "\\banner{#1}{#1}",
    "\\banner{#1}{#2!}",
    "\\banner{#1}{#2}}\\renewcommand{\\banner}[2]{#2#1",
  ]) {
    const source = article("\\chain{A}{B}", setup + "\\newcommand{\\chain}[2]{" + def + "}\n");
    expect(walk(project(source).content).some((n) => n.attrs?.layout?.role === "heading")).toBe(
      false,
    );
  }
});

it("composes nested styles and paragraphs in one source-owned colored panel", () => {
  const source = article(
    "\\card{One}{Two}{Three}",
    setup +
      String.raw`\newcommand{\strongword}[1]{\textbf{#1}}
\newcommand{\card}[3]{\colorbox{blue}{\begin{minipage}{\linewidth}\textcolor{white}{\strongword{#1}}\par\textit{\textsf{#2}}\par#3\end{minipage}}}
`,
  );
  const fields = walk(project(source).content).filter(
    (n) => n.attrs?.layout?.kind === "macroField",
  );
  expect(fields[0]?.attrs?.layout).toMatchObject({ weight: 700, color: "white" });
  expect(fields[1]?.attrs?.layout).toMatchObject({
    fontStyle: "italic",
    fontFamily: "var(--font-sans, sans-serif)",
  });
  expect(
    save(source, (c) => {
      walk(c).find((n) => n.text === "Three")!.text = "New";
    }),
  ).toBe(source.replace("Three", "New"));
});

it("isolates grouped styles it cannot display without swallowing the paragraph", () => {
  const pre = String.raw`\newcommand{\attention}[1]{{\bfseries\color{blue}#1}}
\newcommand{\tinyword}[1]{{\tiny #1}}
`;
  const source = article("Before \\attention{important} and \\tinyword{small} after.", pre);
  const { projection, content } = project(source);
  expect(projection.rawBlocks).toBe(0);
  const calls = walk(content).filter((n) => n.type === "latexInlineCommand");
  expect(calls[0]?.attrs?.linkText).toBe("\\textcolor{blue}{\\textbf{important}}");
  expect(calls[1]?.attrs?.raw).toBe("\\tinyword{small}");
  expect(
    save(source, (c) => {
      walk(c).find((n) => n.text === " after.")!.text = " later.";
    }),
  ).toBe(source.replace(" after.", " later."));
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

describe("poster panels and letterhead", () => {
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
  ])("edits only an argument in %s and preserves the exact layout on reopen", (name, body) => {
    const source = article(body).replace("{article}", "{" + name + "}");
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
  it("leaves unproved and malformed panels protected", () => {
    for (const source of [
      article("\\block{Example}{Body}"),
      article("\\block{Example}{Body}", "\\newcommand{\\block}[2]{#2}").replace(
        "{article}",
        "{tikzposter}",
      ),
      article("\\doubleposterbox{One}{Two}{Three}").replace("{article}", "{modernposter}"),
    ]) {
      expect(walk(project(source).content).some((n) => n.attrs?.layout?.role === "panel")).toBe(
        false,
      );
    }
  });
  it("allows line breaks in a letterhead while keeping the wrapper", () => {
    const source = article(
      "\\begin{letterhead}\nHere is the message.\n\nSigned,\\\\ Name\n\\end{letterhead}",
      "\\usepackage{uvaletter}\n",
    ).replace("{article}", "{letter}");
    expect(
      save(source, (c) => {
        walk(c).find((n) => n.text === "Here is the message.")!.text = "New message.";
      }),
    ).toBe(source.replace("Here is the message.", "New message."));
  });
});

describe("ordered class arguments", () => {
  it.each([
    ["ffslides", "\\normalpage[.12][.89]{Title}{\\qi[1.]{Change $x$}}"],
    ["ffslides", "\\blankpage\n\\ctext[c]{.1}{.2}{.3}{Change $x$}"],
    ["ffslides", "\\btext[l][style={a,b}]{.1}{.2}{.3}{Change $x$}"],
    [
      "dinbrief",
      "\\begin{letter}{Recipient\\\\Address}\n\\opening{Hello}\n\\Einrueckung{Change $x$}\n\\closing{Regards\\\\Sender}\n\\end{letter}",
    ],
  ])("edits only the body of %s, keeping nested metadata", (name, body) => {
    const source = article(body).replace("{article}", "{" + name + "}");
    const next = save(source, (c) => {
      walk(c).find((n) => n.text === "Change ")!.text = "Edited ";
    });
    expect(next).toBe(source.replace("Change", "Edited"));
    const math = save(next!, (c) => {
      walk(c).find((n) => n.type === "latexInlineMath")!.attrs!.tex = "y";
    });
    expect(math).toBe(next!.replace("$x$", "$y$"));
  });
  it("does not infer placement slots from a name alone", () => {
    for (const source of [
      article("\\normalpage{Title}{Content}"),
      article("\\ctext[c]{1}{2}{3}").replace("{article}", "{ffslides}"),
      article("\\qi{Uncertain}", "\\renewcommand{\\qi}[1]{#1}").replace("{article}", "{ffslides}"),
    ])
      expect(walk(project(source).content).some((n) => n.attrs?.layout?.role === "panel")).toBe(
        false,
      );
  });
});

describe("nested body round trips", () => {
  it("edits around a protected note containing a source comment and leaves it byte exact", () => {
    const source = article(String.raw`\noindent
\textbf{Author}\footnote{% keep this
 Thanks to collaborators.} \\
{\footnotesize University of Example} \\
{\footnotesize Research Institute}`);
    expect(
      save(source, (content) => {
        const field = walk(content).find((n) => n.text?.includes("University"))!;
        field.text = field.text!.replace("University", "College");
      }),
    ).toBe(source.replace("University", "College"));
  });
  it("keeps later local declarations protected while editing a nested abstract", () => {
    const source = article(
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
    );
    expect(
      save(source, (content) => {
        const field = walk(content).find((n) => n.text?.includes("Original"))!;
        field.text = field.text!.replace("Original", "Revised");
      }),
    ).toBe(source.replace("Original", "Revised"));
  });
});
