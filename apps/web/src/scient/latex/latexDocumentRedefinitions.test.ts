import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { article as document, project, saveRewrite } from "./latexVisualDocument.testkit";
import { latexDocumentOwnNames } from "./latexDocumentOwnCommands";
import { algorithmBlockPairs, algorithmKeywords } from "./latexAlgorithm";
import { LATEX_FRONT_MATTER_FIELD_NAMES } from "./latexFrontMatterFields";
import { LATEX_LITERAL_BLOCK_ENVIRONMENTS } from "./latexLiteral";
import { latexDocumentNames, latexRunPlace } from "./latexDocumentRedefinitions";
import { assembleVisualProject } from "./latexProjectVisual";
import { titleEntries, typeInTitleField } from "./latexTitleBlock.testkit";
import { LATEX_INLINE_MARKS } from "./latexTextFormatting";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";

const kinds = (source: string) =>
  projectLatexVisualDocument(source).blocks.map((block) => block.node.type);
const replaceText = (content: JSONContent, from: string, to: string): JSONContent =>
  JSON.parse(JSON.stringify(content).replace(from, to)) as JSONContent;

/** Text Visual draws for a word outside its source: text nodes, and fields that dropped the call. */
function drawnWords(source: string, call: string): string[] {
  const found: string[] = [];
  const visit = (node: JSONContent) => {
    if (node.type === "text" && node.text) found.push(node.text);
    for (const [key, value] of Object.entries(node.attrs ?? {}))
      if (typeof value === "string" && !["raw", "lockedSource", "source"].includes(key))
        if (!value.includes(call)) found.push(value);
    for (const child of node.content ?? []) visit(child);
  };
  for (const block of projectLatexVisualDocument(source).blocks)
    if (block.node.type !== "latexRawBlock") visit(block.node);
  return found;
}

it("preserves titles when both branches forward to the original heading", () => {
  const preamble = String.raw`\ifx\previewmode\undefined
\else
\newenvironment{sheet}{\begingroup}{\endgroup}
\newcommand{\advancepage}{\end{sheet}\begin{sheet}}
\let\savedtitle\subsection
\renewcommand{\subsection}{\@ifstar{\savedtitle*}{\advancepage\savedtitle}}
\fi
`;
  const source = document("\\subsection{First}", preamble);
  const projection = projectLatexVisualDocument(source);
  expect(projection.blocks[0]?.node.type).toBe("heading");
  const nested = document("\\begin{landscape}\n\\subsection{First}\n\\end{landscape}", preamble);
  expect(kinds(nested)).not.toContain("latexRawBlock");
  const changed = replaceText(projection.content, "First", "Next");
  expect(applyLatexVisualDocumentChange(source, projection, changed, {})?.source).toBe(
    source.replace("First", "Next"),
  );
  for (const unsafe of [
    preamble.replace("\\savedtitle\\subsection", "\\savedtitle\\section"),
    preamble.replace("\\savedtitle*", "\\savedtitle"),
    preamble.replace("\\end{sheet}", "\\stepcounter{section}"),
    preamble + "\\let\\savedtitle\\section\n",
  ])
    expect(kinds(document("\\subsection{First}", unsafe))).toEqual(["latexRawBlock"]);
});

it("keeps prose before an unresolved chapter editable and protects the following text", () => {
  const source = "Before.\n\n\\input{other}\n\nAfter.";
  const projection = projectLatexVisualDocument(source);
  expect(kinds(source)).toEqual(["paragraph", "latexRawBlock", "latexRawBlock"]);
  const changed = saveRewrite(source, projection, replaceText, "Before.", "Earlier.");
  expect(changed?.source).toBe(source.replace("Before.", "Earlier."));
  expect(kinds(document("After.", "\\input{settings}\n"))).toEqual(["latexRawBlock"]);
});

describe("a name the text may define is the document's own everywhere (Rule T)", () => {
  // The re-check's probes: each made \section a copy of \subsection; the heading after
  // them must not be drawn with the built-in meaning.
  const secret = (body: string, preamble = "") =>
    kinds(document(`${body}\n\n\\section{Secret.}`, preamble)).at(-1);

  it("recognizes indirect definitions for project loads and for drawn commands alike", () => {
    for (const name of ["section", "input"]) {
      const target = `\\${name}`;
      for (const change of [
        `\\cs_set:Npn ${target} #1{}`,
        `\\cs_gset_eq:NN ${target} \\use_none:n`,
        `\\cs_set:cpn {${name}} #1{}`,
        `\\let\\replace\\renewcommand\\replace{${target}}[1]{}`,
        `\\let\\replace=\\def\\let\\again\\replace\\again${target}#1{}`,
        `\\xpatchcmd{${target}}{a}{b}{}{}`,
        `\\apptocmd{${target}}{a}{}{}`,
        `\\robustify${target}`,
        `\\AddToHook{cmd/${name}/before}{}`,
      ]) {
        expect(latexDocumentOwnNames(change).has(name), change).toBe(true);
        expect(latexDocumentNames(change, "").names.has(name), change).toBe(true);
      }
    }
    expect(secret("\\replace{\\section}[1]{}", "\\let\\replace\\renewcommand\n")).not.toBe(
      "heading",
    );
  });

  it("keeps a heading as source after a copy made inside a definition (R1–R6)", () => {
    const demote = "\\newcommand{\\demote}{\\global\\let\\section\\subsection}\n";
    for (const [body, preamble] of [
      [`\\renewcommand{\\sectionmark}[1]{\\demote}\n${demote}\n\\section{A}`, ""],
      ["\\title{A\\later}\n\n\\let\\later\\demote\n\n\\maketitle", demote],
      [
        "\\newcommand{\\badge}{\\begin{tikzpicture}\\node[badge]{A};\\end{tikzpicture}}\n\n\\badge",
        `\\usepackage{tikz}\n${demote}\\tikzset{badge/.style={execute at begin node=\\demote}}\n`,
      ],
      [`${demote}\n\\UseName{demote}`, ""],
      [
        "\\setcounter{section}{\\startnum}",
        "\\newcommand{\\startnum}{1\\global\\let\\section\\subsection}\n",
      ],
      [
        "\\forversion1%\n{\\let\\section\\subsection}",
        "\\newcommand{\\forversion}[2]{\\ifnum#1=1 #2\\fi}\n",
      ],
    ] as const)
      expect(secret(body, preamble), body).toBe("latexRawBlock");
  });

  it("draws the text around a command that only defines literal names (S1)", () => {
    const source = document(
      String.raw`\newcommand{\figcap}[1]{\def\kind{figure}\caption{#1}}

Middle words.

\begin{figure}
\figcap{One}
\end{figure}`,
      "\\newcommand{\\getcounter}[1]{\\csname the#1\\endcsname}\n",
    );
    const projection = projectLatexVisualDocument(source);
    expect(projection.blocks[1]!.node.type).toBe("paragraph");
    expect(
      applyLatexVisualDocumentChange(source, projection, structuredClone(projection.content))?.edit
        .patches,
    ).toEqual([]);
    expect(
      saveRewrite(source, projection, replaceText, "Middle words.", "Middle words, typed.")?.source,
    ).toBe(source.replace("Middle words.", "Middle words, typed."));
  });

  it("knows a name defined in a hook, a style, a mark or a counter value", () => {
    for (const preamble of [
      "\\AtBeginDocument{\\renewcommand{\\emph}[1]{}}\n",
      "\\usepackage{tikz}\n\\tikzset{x/.style={execute at begin node={\\gdef\\emph##1{}}}}\n",
      "\\markboth{\\gdef\\emph#1{}}{}\n",
      "\\setcounter{page}{1\\gdef\\emph#1{}}\n",
    ])
      expect(
        drawnWords(document("A \\emph{Secret} word.", preamble), "\\emph").join(" "),
        preamble,
      ).not.toContain("Secret");
  });

  it("knows every name a built name with a literal part can make", () => {
    const preamble =
      "\\newcommand{\\setformat}[2]{\\expandafter\\def\\csname the#1\\endcsname{#2}}\n";
    expect(
      drawnWords(document("Now \\thesection{} here.", preamble), "\\thesection").join(" "),
    ).not.toMatch(/\d/u);
    expect(kinds(document("\\setformat{section}{X}\n\n\\section{A}", preamble))).toEqual([
      "latexRawBlock",
      "heading",
    ]);
  });

  it("reads a preamble style or class input like a package, including a literal directory", () => {
    for (const load of [
      "\\input{style.sty}",
      "\\input{layout.cls}",
      "\\IfFileExists{styles/base.sty}{\\input{styles/base.sty}}{\\input{base.sty}}",
      "\\newcommand*{\\styles}{../../shared}\n\\input{\\styles/base.sty}",
    ]) {
      const source = document("Some words here.", load + "\n");
      const projection = projectLatexVisualDocument(source);
      expect(kinds(source), load).toEqual(["paragraph"]);
      expect(
        applyLatexVisualDocumentChange(source, projection, structuredClone(projection.content))
          ?.edit.patches,
      ).toEqual([]);
      expect(
        saveRewrite(source, projection, replaceText, "Some words", "Other words")?.source,
      ).toEqual(source.replace("Some words", "Other words"));
    }
  });

  it("still stops at unread text, dynamic paths and carrier inputs", () => {
    for (const preamble of [
      "\\input{settings.tex}",
      "\\input{\\dir/base.sty}",
      "\\newcommand{\\dir}{here}\\let\\dir\\other\\input{\\dir/base.sty}",
      "\\newcommand{\\dir}[1]{here}\\input{\\dir/base.sty}",
      "\\newcommand{\\dir}{\\input{more}}\\input{\\dir/base.sty}",
      "\\def\\readit{\\input{base.sty}}",
      "\\input{base.sty.tex}",
      "\\IfFileExists{styles/base.sty}{\\input{styles/base.sty}}{\\input{fallback.tex}}",
      "\\def\\readit{\\IfFileExists{base.sty}{\\input{base.sty}}{}}",
      "\\renewcommand{\\IfFileExists}[3]{}\\IfFileExists{base.sty}{\\input{base.sty}}{}",
      "\\include{base.sty}",
    ])
      expect(kinds(document("Words.", preamble + "\n")), preamble).toEqual(["latexRawBlock"]);
    expect(kinds(document("\\input{base.sty}\n\nAfter."))).toEqual([
      "latexRawBlock",
      "latexRawBlock",
    ]);
  });

  it("does not stop at an unused \\providecommand that holds an input", () => {
    const preamble = "\\providecommand{\\note}[1]{\\input{#1}}\n";
    expect(kinds(document("Words.", preamble))).toEqual(["paragraph"]);
    expect(kinds(document("Before.\n\n\\note{x}\n\nAfter.", preamble))).toEqual([
      "paragraph",
      "latexRawBlock",
      "latexRawBlock",
    ]);
    for (const change of [
      "\\note{x}\n",
      "\\renewcommand{\\note}[1]{\\input{#1}}\n",
      "\\AtBeginDocument{\\note{x}}\n",
      "\\let\\section\\note\n",
      "\\newcommand{\\go}[1]{\\csname #1\\endcsname}\n",
    ])
      expect(kinds(document("Words.", preamble + change)), change).toEqual(["latexRawBlock"]);
  });

  it("stops drawing at a redefinition whose name has no literal part (Rule U)", () => {
    // Standing in the preamble, it may define any name: the body is source.
    expect(
      kinds(document("Words.", "\\expandafter\\def\\csname\\jobname\\endcsname{X}\n")),
    ).toEqual(["latexRawBlock"]);
    // Standing in the body, drawing stops where it stands.
    expect(
      kinds(document("Before.\n\n\\expandafter\\def\\csname\\jobname\\endcsname{X}\n\nAfter.")),
    ).toEqual(["paragraph", "latexRawBlock", "latexRawBlock"]);
    // A new command that holds one stops drawing at its first body use.
    expect(
      kinds(
        document(
          "Before.\n\n\\defname{x}\n\nAfter.",
          "\\newcommand{\\defname}[1]{\\expandafter\\def\\csname#1\\endcsname{X}}\n",
        ),
      ),
    ).toEqual(["paragraph", "latexRawBlock", "latexRawBlock"]);
    // So does an input the project could not read.
    expect(kinds(document("Words.", "\\input{settings}\n"))).toEqual(["latexRawBlock"]);
  });

  it("keeps prose editable when its displayed literal is the definition in force", () => {
    const source = document(
      "See \\figurename~1.\n\n\\renewcommand{\\figurename}{Supplementary Fig.}\n\nLater \\figurename~2.",
      "\\renewcommand{\\figurename}{Fig.}\n",
    );
    const projection = projectLatexVisualDocument(source);
    expect(projection.blocks[0]!.node.type).toBe("paragraph");
    expect(projection.blocks[0]!.node.content?.[1]!.attrs?.linkText).toBe("Fig.");
    expect(JSON.stringify(projection.blocks.at(-1)!.node)).not.toContain('"linkText":"Fig."');
    expect(
      applyLatexVisualDocumentChange(source, projection, structuredClone(projection.content))?.edit
        .patches,
    ).toEqual([]);
    expect(saveRewrite(source, projection, replaceText, "See ", "Compare ")?.source).toBe(
      source.replace("See ", "Compare "),
    );
  });

  it("rechecks a body title edit using the new positions of later label calls", () => {
    const source = document(
      "\\title{Short}\n\\maketitle\n\nSee \\figurename~1.\n\n\\renewcommand{\\figurename}{Supplementary Fig.}",
      "\\renewcommand{\\figurename}{Fig.}\n",
    );
    const { projection, content } = project(source);
    const title = content.content?.find((node) => node.attrs?.kind === "title");
    expect(titleEntries(title!).find((item) => item.name === "title")?.pieces[0]?.text).toBe(
      "Short",
    );
    typeInTitleField(title!, "title", "Shorter");
    const result = applyLatexVisualDocumentChange(source, projection, content);
    expect(result?.source).toBe(source.replace("Short", "Shorter"));
    expect(result?.edit.patches).toHaveLength(1);
  });

  it("reads a counter format set as a body statement from where it stands", () => {
    const projection = projectLatexVisualDocument(
      document(String.raw`\section{One}

\renewcommand{\thesection}{\Alph{section}}

\section{Two}`),
    );
    expect(projection.blocks.map((block) => block.node.type)).toEqual([
      "heading",
      "latexRichPreview",
      "heading",
    ]);
  });
});

describe("a built-in reader draws a name only where its meaning is the built-in one", () => {
  it("draws a heading before an override and after an intact restore, never between (C1)", () => {
    const preamble = "\\let\\savedsection\\section\n\\renewcommand{\\section}[1]{Hidden}\n";
    expect(
      kinds(
        document("\\section{Hello}\n\n\\let\\section\\savedsection\n\n\\section{Back}", preamble),
      ),
    ).toEqual(["latexRawBlock", "latexRichPreview", "heading"]);
    // A copy taken again after the override holds the override: no restore.
    expect(
      kinds(
        document(
          "\\let\\savedsection\\section\n\n\\let\\section\\savedsection\n\n\\section{Hello}",
          preamble,
        ),
      ).at(-1),
    ).toBe("latexRawBlock");
    // A figure's caption reads the same way.
    const figure =
      "\\begin{figure}\n\\includegraphics{f}\n\\caption{\\textbf{Hello}}\n\\end{figure}";
    expect(
      kinds(
        document(
          `${figure}\n\n\\let\\textbf\\savedbf`,
          "\\usepackage{graphicx}\n\\let\\savedbf\\textbf\n\\renewcommand{\\textbf}[1]{Hidden}\n",
        ),
      )[0],
    ).toBe("latexRawBlock");
  });

  it("still draws a picture whose helper defines through expandafter and a local length", () => {
    const preamble = String.raw`\usepackage{tikz}
\newcommand{\byterow}[2]{\expandafter\def\expandafter\brlist\expandafter{#1}%
  \foreach \v [count=\k from 0] in \brlist {\node at ({#2*\k},0) {\v};}}
`;
    const body = String.raw`\begin{tikzpicture}
  \def\dx{1.05}
  \byterow{A3,FA}{\dx}
\end{tikzpicture}`;
    expect(kinds(document(body, preamble))).not.toContain("latexRawBlock");
  });

  it("edits a heading outside a group that redefines its command locally", () => {
    const source = document(
      "\\chapter*{Jury}\n\nText.\n\n\\begingroup\n\\def\\chapter*#1{}\n\\chapter*{Hidden}\n\\endgroup",
    );
    const projection = projectLatexVisualDocument(source);
    expect(kinds(source).slice(0, 2)).toEqual(["heading", "paragraph"]);
    expect(drawnWords(source, "\\chapter*{Hidden}").join(" ")).not.toContain("Hidden");
    expect(saveRewrite(source, projection, replaceText, "Jury", "Jury members")?.source).toBe(
      source.replace("{Jury}", "{Jury members}"),
    );
  });

  it("still draws headings through the common saved-copy template", () => {
    expect(
      kinds(
        document(
          "\\section{Hello}",
          "\\let\\oldsection\\section\n\\renewcommand{\\section}{\\clearpage\\oldsection}\n",
        ),
      ),
    ).toEqual(["heading"]);
  });

  it("keeps a redefined date as written and locked (R3)", () => {
    const source = document(
      "\\maketitle",
      "\\renewcommand{\\today}{March 2025}\n\\title{Study}\n\\author{Ada}\n\\date{\\today}\n",
    );
    const title = projectLatexVisualDocument(source).blocks[0]!.node;
    const date = titleEntries(title).find((entry) => entry.name === "date");
    expect(date?.pieces).toEqual([
      { text: "", editable: true },
      { text: "\\today", editable: false },
      { text: "", editable: true },
    ]);
    // No additional editable date field beside the locked declaration.
    expect(title.attrs?.date).toBeNull();
    // A fixed print a hook or patch changes: the set names it where no definition scan does.
    for (const change of ["\\AddToHook{cmd/LaTeX/after}{2e}", "\\apptocmd{\\LaTeX}{2e}{}{}"]) {
      const hooked = projectLatexVisualDocument(
        document("\\maketitle", `${change}\n\\title{About \\LaTeX}\n`),
      ).blocks[0]!.node;
      expect(titleEntries(hooked).find((entry) => entry.name === "title")?.pieces, change).toEqual([
        { text: "About ", editable: true },
        { text: "\\LaTeX", editable: false },
        { text: "", editable: true },
      ]);
    }
  });

  it("drops an earlier reading when a later definition of any form changes the name (R4)", () => {
    for (const later of ["\\csdef{draftnote}#1{}", "\\let\\draftnote\\hidenote"])
      expect(
        drawnWords(
          document(
            "\\draftnote{Hello}",
            `\\usepackage{etoolbox}\n\\newcommand{\\hidenote}[1]{}\n\\newcommand{\\draftnote}[1]{#1}\n${later}\n`,
          ),
          "\\draftnote",
        ).join(" "),
        later,
      ).not.toContain("Hello");
    expect(
      drawnWords(
        document(
          "A \\textcolor{red}{Hello} b.",
          "\\usepackage{xcolor}\n\\usepackage{etoolbox}\n\\renewcommand{\\textcolor}[2]{#2}\n\\csdef{textcolor}#1#2{Hidden}\n",
        ),
        "\\textcolor",
      ).join(" "),
    ).not.toContain("Hello");
  });

  it("never draws an overridden environment with its built-in layout (R5)", () => {
    for (const [preamble, body] of <[string, string][]>[
      ["\\RenewDocumentEnvironment{quote}{+b}{Hidden}{}\n", "\\begin{quote}\nHello\n\\end{quote}"],
      [
        "\\let\\itemize\\enumerate\n\\let\\enditemize\\endenumerate\n",
        "\\begin{itemize}\n\\item Hello\n\\end{itemize}",
      ],
      [
        "\\renewenvironment{itemize}{\\begin{enumerate}}{\\end{enumerate}}\n",
        "\\begin{itemize}\n\\item Hello\n\\end{itemize}",
      ],
    ])
      expect(kinds(document(body, preamble)), preamble).toEqual(["latexRawBlock"]);
  });

  it("keeps an algorithm comment the document redefines as source (R6)", () => {
    const source = document(
      "\\begin{algorithmic}\n\\State Run\\Comment{Hello}\n\\end{algorithmic}",
      "\\usepackage{algpseudocode}\n\\def\\Comment#1{}\n",
    );
    expect(drawnWords(source, "\\Comment").join(" ")).not.toContain("Hello");
  });

  it("lists no contents entry whose command the document redefines (R7)", () => {
    const projection = projectLatexVisualDocument(
      document(
        "\\tableofcontents\n\\addcontentsline{toc}{section}{Hello}",
        "\\renewcommand{\\addcontentsline}[3]{}\n",
      ),
    );
    expect(JSON.stringify(projection.blocks[0]!.node.attrs?.tocEntries ?? [])).not.toContain(
      "Hello",
    );
  });

  it("covers every name a reader knows, commands and environments alike", () => {
    // Names from the readers' own tables, and the structure every paper uses.
    const commands = new Set([
      ...Object.keys(LATEX_INLINE_MARKS).filter((name) => /^[A-Za-z]+$/u.test(name)),
      ...Object.keys(algorithmKeywords),
      ...Object.entries(algorithmBlockPairs).flat(),
      ...LATEX_FRONT_MATTER_FIELD_NAMES,
      ..."part chapter section subsection subsubsection paragraph caption footnote item title author date thanks textcolor colorbox href url label includegraphics today maketitle".split(
        " ",
      ),
    ]);
    const environments = new Set([
      ...LATEX_LITERAL_BLOCK_ENVIRONMENTS,
      ..."itemize enumerate description quote quotation verse center flushleft flushright figure table abstract minipage algorithmic theorem proof".split(
        " ",
      ),
    ]);
    const packages =
      "\\usepackage{graphicx}\n\\usepackage{xcolor}\n\\usepackage{hyperref}\n\\usepackage{algpseudocode}\n\\usepackage{amsthm}\n\\newtheorem{theorem}{Theorem}\n";
    for (const name of commands)
      for (const body of [
        `A \\${name}{Probe} b.`,
        `\\${name}{Probe}`,
        `\\begin{figure}\n\\caption{\\${name}{Probe}}\n\\end{figure}`,
        `\\begin{itemize}\n\\item \\${name}{Probe}\n\\end{itemize}`,
        `\\begin{algorithmic}\n\\State \\${name}{Probe}\n\\end{algorithmic}`,
      ])
        expect(
          drawnWords(document(body, `${packages}\\def\\${name}#1{}\n`), `\\${name}`).join(" "),
          body,
        ).not.toContain("Probe");
    for (const name of environments)
      expect(
        drawnWords(
          document(
            `\\begin{${name}}\nProbe\n\\end{${name}}`,
            `${packages}\\RenewDocumentEnvironment{${name}}{+b}{}{}\n`,
          ),
          `\\begin{${name}}`,
        ).join(" "),
        name,
      ).not.toContain("Probe");
  });
});

describe("a definition contained in a group stays in it", () => {
  const chapters = "\\chapter{One}\n\nText.\n\n\\chapter{Two}\n\nMore.";
  const headings = (source: string) =>
    projectLatexVisualDocument(source)
      .blocks.filter((block) => block.node.type === "heading")
      .map((block) => block.source);

  it("draws every chapter around a bibliography group that redefines it (the thesis idiom)", () => {
    const source = document(
      `${chapters}\n\n\\begingroup\n\\def\\chapter*#1{}\n\n\\chapter*{Inside}\n\n\\bibliography{refs}\n\\endgroup\n\n\\chapter{After}`,
    );
    expect(headings(source)).toEqual(["\\chapter{One}", "\\chapter{Two}", "\\chapter{After}"]);
    expect(drawnWords(source, "\\chapter*{Inside}").join(" ")).not.toContain("Inside");
  });

  it("keeps a global definition in a group the document's own everywhere", () => {
    for (const definition of ["\\gdef\\chapter#1{}", "\\global\\def\\chapter#1{}"])
      expect(
        headings(
          document(`${chapters}\n\n\\begingroup\n${definition}\n\\endgroup\n\n\\chapter{After}`),
        ),
        definition,
      ).toEqual([]);
  });

  it("draws later sections after a grouped redefinition", () => {
    expect(
      headings(document("{\\renewcommand{\\section}[1]{X}\\section{Hidden}}\n\n\\section{Later}")),
    ).toEqual(["\\section{Later}"]);
  });

  it("keeps a definition in a brace group that is an argument the document's own everywhere", () => {
    expect(
      headings(document("\\mbox{\\renewcommand{\\section}[1]{X}}\n\n\\section{Later}")),
    ).toEqual([]);
    // A group whose delimiters do not pair, or that can carry a meaning out, contains nothing.
    expect(
      headings(
        document("{\\renewcommand{\\section}[1]{X}\\aftergroup\\relax}\n\n\\section{Later}"),
      ),
    ).toEqual([]);
  });

  it("affects the uses in a file read inside the group", () => {
    const file = (contents: string) => ({ contents, revision: "r", truncated: false });
    const files = new Map([
      [
        "main.tex",
        file(
          document("\\begingroup\n\\def\\section#1{}\n\\input{part}\n\\endgroup\n\n\\section{Out}"),
        ),
      ],
      ["part.tex", file("\\section{In}\n\nWords.\n")],
    ]);
    expect(headings(assembleVisualProject("main.tex", files).source)).toEqual(["\\section{Out}"]);
  });
});

describe("questions other readers ask of the set", () => {
  it("tells whether calling a document name may change a counter or a definition", () => {
    const names = latexDocumentNames(
      "\\newcommand{\\X}{\\stepcounter{enumi}}\n\\newcommand{\\XX}{\\X\\X}\n\\newcommand{\\Y}{\\textbf{y}}\n\\newcommand{\\Z}{\\def\\w{1}}\n",
      "",
    );
    expect(["X", "XX", "Y", "Z"].map((name) => names.changesState(name))).toEqual([
      true,
      true,
      false,
      true,
    ]);
  });

  it("tells where TeX runs a place: at the top, in a group, or not certainly there", () => {
    const text =
      "\\def\\a{1}\\begingroup\\def\\b{2}\\endgroup\\mbox{\\def\\c{3}}\\ifx\\a\\b\\def\\d{4}\\fi";
    const place = latexRunPlace(text);
    expect(
      ["\\def\\a", "\\def\\b", "\\def\\c", "\\def\\d"].map((at) => place(text.indexOf(at))),
    ).toEqual(["standing", "local", "stored", "stored"]);
  });
});

describe("an assignment changes its own name, not the rest of the body", () => {
  const after = "\\section{Introduction}\n\nText.";

  it("draws the body after a footnote-symbol restore (arXiv 2612.17347)", () => {
    const preamble = String.raw`\makeatletter
\let\orig@fnsymbol\@fnsymbol
\def\@fnsymbol#1{\ifcase#1\or\relax\else\orig@fnsymbol{#1}\fi}
\makeatother
`;
    const restore = "\\makeatletter\n\\let\\@fnsymbol\\orig@fnsymbol\n\\makeatother";
    expect(kinds(document(`\\maketitle\n\n${restore}\n\n${after}`, preamble)).slice(-2)).toEqual([
      "heading",
      "paragraph",
    ]);
  });

  it("keeps the rest as source after a change to an internal a drawn command is made of", () => {
    for (const change of [
      "\\makeatletter\n\\def\\@fnsymbol#1{}\n\\makeatother",
      "\\makeatletter\n\\let\\@makecaption\\relax\n\\makeatother",
    ])
      expect(kinds(document(`${change}\n\n${after}`)).slice(-2), change).toEqual([
        "latexRawBlock",
        "latexRawBlock",
      ]);
  });

  it("draws the body after a private helper or a copy of one", () => {
    for (const change of [
      "\\makeatletter\n\\def\\@vgap{\\vspace{2pt}}\n\\makeatother",
      "\\makeatletter\n\\let\\my@space\\orig@space\n\\makeatother",
      "\\def\\gap{\\vspace{2pt}}",
    ])
      expect(kinds(document(`${change}\n\n${after}`)).slice(-2), change).toEqual([
        "heading",
        "paragraph",
      ]);
    // Its call is the copy's own: kept as written where it stands, and nothing after it.
    const copy = "\\makeatletter\n\\let\\my@space\\orig@space\n\\makeatother";
    expect(kinds(document(`${copy}\n\nA \\my@space{} B.\n\n${after}`)).slice(-3)).toEqual([
      "latexRawBlock",
      "heading",
      "paragraph",
    ]);
  });

  it("reads a declared robust command by its definition, and a declared reader name as source", () => {
    const declared =
      "\\usepackage{xspace}\n\\DeclareRobustCommand{\\method}{{\\sffamily Ours}\\xspace}\n";
    expect(
      kinds(
        document(
          "\\begin{table}\n\\centering\n\\begin{tabular}{ll}\n\\method{} & 1 \\\\\n\\end{tabular}\n\\caption{\\method{} wins.}\n\\end{table}",
          declared,
        ),
      ),
    ).toEqual(["latexRichPreview"]);
    expect(kinds(document("We use \\foo{} here.", "\\DeclareRobustCommand{\\foo}{Bar}\n"))).toEqual(
      ["paragraph"],
    );
    expect(
      kinds(document("\\section{Secret.}", "\\DeclareRobustCommand{\\section}[1]{#1}\n")),
    ).toEqual(["latexRawBlock"]);
  });
});

describe("localizing uncertain syntax", () => {
  it("keeps a skipped, unbalanced dedication together and does not draw material after document end", () => {
    const branch = String.raw`\ifdraft%
{\begin{aside}
Dedication
\end{aside}
\fi`;
    const source = document(branch + "\n\nFollowing prose.") + "Invisible appendix";
    const projection = projectLatexVisualDocument(source);
    expect(projection.blocks.map((block) => block.source)).toEqual([branch, "Following prose."]);
    expect(projection.blocks[0]?.editable).toBe(false);
    expect(saveRewrite(source, projection, replaceText, "Following", "Revised")?.source).toBe(
      source.replace("Following", "Revised"),
    );
    for (const extra of ["\\input{unknown}", "\\catcode", "\\ifnested", "\\else", "\\def\\x{y}"]) {
      expect(kinds(source.replace("Dedication", extra))).not.toContain("paragraph");
    }
  });

  it("bounds font declarations only when used as a complete metadata field", () => {
    const setup = "\\newcommand{\\banner}{\\textbf{Handbook}:\\\\\n\\Large{Second edition}}\n\n";
    const body = "\n\nOrdinary prose.";
    expect(kinds(document(setup + "\\title{\\banner}" + body)).at(-1)).toBe("paragraph");
    expect(kinds(document(setup + "\\banner" + body)).at(-1)).toBe("latexRawBlock");
    expect(
      kinds(document(setup.replace("Second", "\\input{unsafe}") + "\\title{\\banner}" + body)).at(
        -1,
      ),
    ).toBe("latexRawBlock");
  });

  it("requires a closed, non-escaping group for local syntax changes", () => {
    const body = "Visible | hidden";
    const local = "\\begingroup\\catcode124=14\\relax\\endgroup\n";
    expect(kinds(document(body, local))).toEqual(["paragraph"]);
    expect(
      kinds(document(body, local.replace("\\catcode", "\\globaldefs=1\\relax\\catcode"))),
    ).toEqual(["latexRawBlock"]);
    expect(kinds(document(body, local.replace("\\catcode", "\\global\\catcode")))).toEqual([
      "latexRawBlock",
    ]);
    expect(kinds(document(body, local.replace("\\endgroup", "")))).toEqual(["latexRawBlock"]);
  });

  it.each(["\\end {document}", "\\endinput"])(
    "respects %s after recovering a skipped group",
    (end) => {
      const branch = "\\iffalse\n{\\begin{aside}\nDedication\n\\end{aside}\n\\fi";
      const source = document(branch + "\n\nVisible.\n" + end + "\n\nHidden.\n\n% \\end{document}");
      const projection = projectLatexVisualDocument(source);
      expect(projection.blocks.map((block) => block.source)).toEqual([branch, "Visible."]);
    },
  );

  it("tracks private helpers and literal starred environments to the first use", () => {
    const pre = String.raw`\makeatletter
\def\sample@open{\catcode124=13}
\newenvironment{sample*}{\sample@open}{}
\makeatother
`;
    const body = String.raw`First paragraph.

\begin{sample*}Special\end{sample*}

Last paragraph.`;
    expect(kinds(document(body, pre))).toEqual(["paragraph", "latexRawBlock", "latexRawBlock"]);
    expect(
      kinds(document("First paragraph.", pre + "\\makeatletter\\sample@open\\makeatother\n")),
    ).toEqual(["latexRawBlock"]);
    expect(
      kinds(
        document("First paragraph.", pre + "\\makeatletter\\let\\temp\\sample@open\\makeatother\n"),
      ),
    ).toEqual(["latexRawBlock"]);
    expect(kinds(document("First paragraph.", pre + "\\catcode124=13\n"))).toEqual([
      "latexRawBlock",
    ]);
  });
});
