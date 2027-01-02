import { createScientexSession, type InkNode } from "@scientfactory/scientex";
import { latexEnvironmentDeclarations } from "@scientfactory/scientex/latexEnvironmentDeclarations";
import { describe, expect, it } from "vite-plus/test";

// Each source is reduced from a construction that kept statements closed in arXiv papers.
const paper = (preamble: string, body: string, documentClass = "article") =>
  `\\documentclass{${documentClass}}\n\\usepackage{amsthm,amsmath}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}`;

function open(source: string) {
  const session = createScientexSession(source);
  expect(session.source()).toBe(source);
  const blocks = Array.from({ length: session.paper.length }, (_, i) => session.paper.block(i));
  return { session, blocks, statements: blocks.filter((block) => block.statement) };
}

/** The symbols and runs of a page, in reading order. */
function leaves(node: InkNode | null): Extract<InkNode, { kind: "run" | "symbol" }>[] {
  if (!node) return [];
  switch (node.kind) {
    case "run":
    case "symbol":
      return [node];
    case "row":
      return node.items.flatMap(leaves);
    case "grid":
      return node.rows.flat().flatMap(leaves);
    case "frac":
      return [...leaves(node.top), ...leaves(node.bottom)];
    case "root":
      return leaves(node.body);
    case "script":
      return [node.base, node.sub, node.sup].flatMap((part) => leaves(part ?? null));
    case "block":
      return leaves(node.block.tree);
  }
}
const printed = (node: InkNode | null) =>
  leaves(node)
    .map((leaf) => leaf.text)
    .join("")
    .replace(/\s+/gu, " ")
    .trim();
function rows(node: InkNode | null): Extract<InkNode, { kind: "row" }>[] {
  return node?.kind === "row" ? [node, ...node.items.flatMap(rows)] : [];
}

/** Types inside the field that holds `text`, and returns the new source. */
function type(source: string, text: string, added: string) {
  const { session, blocks } = open(source);
  for (const [block, view] of blocks.entries())
    for (const [field, { text: own }] of view.fields.entries()) {
      const at = own.indexOf(text);
      if (at < 0) continue;
      const caret = at + text.length;
      const next = own.slice(0, caret) + added + own.slice(caret);
      expect(
        session.paper.replace(
          session.paper.revision,
          { block, field, caret: caret + added.length },
          next,
        ),
      ).toBe(true);
      const result = session.source();
      expect(session.paper.history(false)).toBe(true);
      expect(session.source()).toBe(source);
      return result;
    }
  throw new Error(`No editable field holds ${text}`);
}

describe("statement numbers", () => {
  const theorems =
    "\\newtheorem{theorem}{Theorem}[chapter]\n\\newtheorem{exercise}[theorem]{Exercise}";
  const chapters =
    "\\chapter{Groups}\n\n\\begin{theorem}\\label{a}\nFirst.\n\\end{theorem}\n\n\\begin{exercise}\nSecond.\n\\end{exercise}\n\n\\chapter{Rings}\n\n\\begin{theorem}\\label{b}\nThird, after \\ref{a}.\n\\end{theorem}\n\n\\appendix\n\n\\chapter{Tables}\n\n\\begin{theorem}\nFourth.\n\\end{theorem}";

  it("numbers statements by chapter, with shared counters and appendix letters", () => {
    const source = paper(theorems, chapters, "amsbook");
    const { statements } = open(source);
    expect(statements.map((block) => block.statement!.label)).toEqual([
      "Theorem 1.1",
      "Exercise 1.2",
      "Theorem 2.1",
      "Theorem A.1",
    ]);
    expect(printed(statements[2]!.tree)).toBe("Third, after 1.1.");
    expect(type(source, "Second", "ly")).toBe(source.replace("Second.", "Secondly."));
  });

  it("puts the chapter in a section's number only where the class prints it", () => {
    const body =
      "\\chapter{One}\n\n\\section{A}\n\n\\chapter{Two}\n\n\\section{B}\n\n\\begin{theorem}\nText.\n\\end{theorem}";
    const scoped = "\\newtheorem{theorem}{Theorem}[section]";
    const read = (documentClass: string) => {
      const { blocks, statements } = open(paper(scoped, body, documentClass));
      return [
        ...blocks.flatMap((block) => (block.heading?.number ? [block.heading.number] : [])),
        statements[0]!.statement!.label,
      ];
    };
    expect(read("book")).toEqual(["1", "1.1", "2", "2.1", "Theorem 2.1.1"]);
    expect(read("amsbook")).toEqual(["1", "1", "2", "1", "Theorem 1.1"]);
  });

  it("follows appendix letters and \\numberwithin in an article", () => {
    const { statements } = open(
      paper(
        "\\newtheorem{lemma}{Lemma}\n\\numberwithin{lemma}{section}",
        "\\section{A}\n\n\\begin{lemma}\nOne.\n\\end{lemma}\n\n\\appendix\n\n\\section{B}\n\n\\begin{lemma}\nTwo.\n\\end{lemma}",
      ),
    );
    expect(statements.map((block) => block.statement!.label)).toEqual(["Lemma 1.1", "Lemma A.1"]);
  });

  it("prints a number in the format the document gives it", () => {
    const body = "\\begin{theorem}\\label{t}\nText.\n\\end{theorem}\n\nSee \\ref{t}.";
    const label = (format: string) =>
      open(paper(`\\newtheorem{theorem}{Theorem}\n${format}`, body)).statements[0]!.statement!
        .label;
    expect(label("\\renewcommand{\\thetheorem}{\\Alph{theorem}}")).toBe("Theorem A");
    expect(label("\\renewcommand{\\thetheorem}{\\fnsymbol{theorem}}")).toBe("Theorem");
    expect(label("\\renewcommand{\\thetheorem}{\\arabic{theorem}}")).toBe("Theorem 1");
    expect(label("% \\renewcommand{\\thetheorem}{\\Alph{theorem}}")).toBe("Theorem 1");
    // Formats that double at every step would print two to the power of 26 letters.
    const names = Array.from("abcdefghijklmnopqrstuvwxyz");
    const doubling = names.map(
      (name, i) =>
        `\\newcounter{${name}}\\renewcommand{\\the${name}}{${i ? `\\the${names[i - 1]}`.repeat(2) : "x"}}`,
    );
    expect(label(doubling.join("\n") + "\\renewcommand{\\thetheorem}{\\thez}")).toBe("Theorem");
    expect(label("\\renewcommand{\\thetheorem}{\\thetheorem\\thetheorem}")).toBe("Theorem");
  });
});

describe("numbers LaTeX prints", () => {
  // Every expected number here was read from a PDF or its log, built with Tectonic.
  const text = (source: string) => {
    const { blocks } = open(source);
    return {
      last: printed(blocks.at(-1)!.tree),
      headings: blocks.flatMap((block) => (block.heading ? [block.heading.number ?? ""] : [])),
      labels: blocks.flatMap((block) => (block.statement ? [block.statement.label] : [])),
    };
  };
  const chapterTheorem = "\\newtheorem{theorem}{Theorem}[chapter]";
  const statement = "\\begin{theorem}\\label{t}X\\end{theorem}";
  const equation = (label: string) => `\\begin{equation}\\label{${label}}x\\end{equation}\n\n`;

  it("counts only requested equations when literal keys contain groups", () => {
    // A missing request shifts every later number until the next reset.
    const source = paper(
      "\\usepackage{mathtools}\\mathtoolsset{showonlyrefs}",
      ["f^{[n]}", "free", "middle", "hat{A}", "pair{a,b}", "last"].map(equation).join("") +
        "See \\eqref{f^{[n]}}, \\eqref{middle}, \\eqref{hat{A}} and \\eqref{last}." +
        "\n\nMath $x+\\ref{f^{[n]}}$.\\noeqref{pair{a,b}}",
    );
    const { blocks } = open(source);
    expect(blocks.slice(0, 6).map((block) => block.equationNumber)).toEqual([
      "(1)",
      undefined,
      "(2)",
      "(3)",
      "(4)",
      "(5)",
    ]);
    expect(printed(blocks[6]!.tree)).toBe("See (1), (2), (3) and (5).");
    expect(printed(blocks[7]!.tree)).toBe("Math x+1.");
  });

  it("updates earlier equations and later references on insert and undo", () => {
    const source = paper(
      "\\usepackage{mathtools}\\mathtoolsset{showonlyrefs}",
      equation("f^{[n]}") + equation("b") + "Here is an example. See \\refeq{b}.",
    );
    const { session } = open(source);
    const p = session.paper;
    const read = () => [
      p.block(0).equationNumber,
      p.block(1).equationNumber,
      printed(p.block(2).tree),
    ];
    const before = [undefined, "(1)", "Here is an example. See 1."];
    expect(read()).toEqual(before);
    for (const key of ["a}{b", "a{", "a}\\\\input{x}", "a^^41", "#1"]) {
      expect(
        p.command!(p.revision, { block: 2, field: 0, caret: 4 }, 4, {
          kind: "insertReference",
          command: "eqref",
          key,
        }),
      ).toBe(false);
    }
    expect(session.source()).toBe(source);
    expect(
      p.command!(p.revision, { block: 2, field: 0, caret: 4 }, 4, {
        kind: "insertReference",
        command: "eqref",
        key: "f^{[n]}",
      }),
    ).toBe(true);
    expect(session.source()).toBe(source.replace("Here", "Here\\eqref{f^{[n]}}"));
    expect(read()).toEqual(["(1)", "(2)", "Here(1) is an example. See 2."]);
    expect(p.history(false)).toBe(true);
    expect(read()).toEqual(before);
    expect(session.source()).toBe(source);
  });

  it("hides unreferenced manual tags unless explicitly requested, preserving their labels", () => {
    const body =
      ["a", "b"]
        .map((key) => `\\begin{equation}x\\tag{${key}}\\label{${key}}\\end{equation}`)
        .join("\n\n") + "\n\nSee \\ref{a}, \\refeq{b}.";
    for (const manual of [false, true]) {
      const { blocks } = open(
        paper(`\\usepackage{mathtools}\\mathtoolsset{showonlyrefs,showmanualtags=${manual}}`, body),
      );
      expect(blocks[0]!.equationNumber).toBe(manual ? "(a)" : undefined);
      expect(blocks[1]!.equationNumber).toBe("(b)");
      expect(printed(blocks[2]!.tree)).toBe("See a, b.");
    }
  });

  it("leaves front matter chapters out of the count", () => {
    const body = `\\frontmatter\n\n\\chapter{Preface}\\label{p}\n\n\\mainmatter\n\n\\chapter{One}\\label{o}\n\n${statement}\n\nSee \\ref{p}, \\ref{o}, \\ref{t}.`;
    expect(text(paper(chapterTheorem, body, "book"))).toMatchObject({
      last: "See ?, 1, 1.1.",
      labels: ["Theorem 1.1"],
    });
    expect(text(paper(chapterTheorem, body, "amsbook")).last).toBe("See 1, 2, 2.1.");
  });

  it("follows a chapter counter set or formatted by the document", () => {
    const body = `\\chapter{One}\\label{c}\n\n\\section{S}\\label{s}\n\n${statement}\n\nSee \\ref{c}, \\ref{s}, \\ref{t}.`;
    expect(text(paper(chapterTheorem, `\\setcounter{chapter}{2}\n\n${body}`, "book"))).toEqual({
      last: "See 3, 3.1, 3.1.",
      headings: ["3", "3.1"],
      labels: ["Theorem 3.1"],
    });
    expect(
      text(
        paper(`${chapterTheorem}\n\\renewcommand{\\thechapter}{\\Roman{chapter}}`, body, "book"),
      ),
    ).toEqual({ last: "See I, I.1, I.1.", headings: ["I", "I.1"], labels: ["Theorem I.1"] });
  });

  it("shows no number when the count cannot be read", () => {
    const body = `\\setcounter{chapter}{\\value{page}}\n\n\\chapter{One}\\label{c}\n\n\\section{S}\\label{s}\n\n${statement}\n\nSee \\ref{c}, \\ref{s}, \\ref{t}.`;
    expect(text(paper(chapterTheorem, body, "book"))).toMatchObject({
      last: "See ?, ?, ?.",
      labels: ["Theorem"],
    });
  });

  it("restarts section statements in each amsbook chapter", () => {
    const chapter = "\\section{S}\n\n\\begin{theorem}X\\end{theorem}\n\n";
    const result = text(
      paper(
        "\\newtheorem{theorem}{Theorem}[section]",
        `\\chapter{One}\n\n${chapter}${equation("a")}\\chapter{Two}\n\n${chapter}${equation("b")}See \\ref{a}, \\ref{b}.`,
        "amsbook",
      ),
    );
    expect(result).toEqual({
      last: "See 1, 2.",
      headings: ["1", "1", "2", "1"],
      labels: ["Theorem 1.1", "Theorem 1.1"],
    });
  });

  it("prefixes equations as the class or document does", () => {
    const body =
      "\\chapter{One}\n\n\\begin{equation}\\label{a}x\\end{equation}\n\n\\chapter{Two}\n\n\\begin{equation}\\label{b}x\\end{equation}\n\nSee \\eqref{a}, \\eqref{b}.";
    expect(text(paper("", body, "book")).last).toBe("See (1.1), (2.1).");
    const plain = "\\renewcommand{\\theequation}{\\arabic{equation}}";
    expect(text(paper(plain, body, "book")).last).toBe("See (1), (1).");
    const sections =
      "\\section{A}\n\n\\section{B}\n\n\\begin{equation}\\label{a}x\\end{equation}\n\nSee \\eqref{a}.";
    expect(text(paper("\\numberwithin{equation}{section}", sections)).last).toBe("See (2.1).");
    expect(text(paper("\\AtBeginDocument{\\numberwithin{equation}{section}}", sections)).last).toBe(
      "See (2.1).",
    );
    // A second parent restarts the counter too. It does not replace the first.
    const resets =
      "\\chapter{One}\n\n\\section{A}\n\n\\chapter{Two}\n\n\\section{B}\\label{b}\n\nSee \\ref{b}.";
    expect(text(paper("\\counterwithin*{section}{part}", resets, "book")).last).toBe("See 2.1.");
    const appendix = `\\section{A}\\label{s}\n\n\\subsection{B}\\label{b}\n\n${equation("e")}\\appendix\n\n\\section{C}\\label{c}\n\n\\subsection{D}\\label{d}\n\n${equation("f")}See \\ref{s}, \\ref{b}, \\ref{e}, \\ref{c}, \\ref{d}, \\ref{f}.`;
    expect(text(paper("", appendix, "revtex4-2")).last).toBe("See I, I A, 1, A, A 1, A1.");
    expect(text(paper("", appendix, "elsarticle")).last).toBe(
      "See 1, 1.1, 1, Appendix A, Appendix A.1, A.1.",
    );
  });

  it("does not spread a format written inside a group", () => {
    const body =
      "{\\renewcommand{\\theequation}{X}\\begin{equation}\\label{a}x\\end{equation}}\n\n\\begin{equation}\\label{b}x\\end{equation}\n\nSee \\eqref{b}.";
    expect(text(paper("", body)).last).toBe("See (2).");
    // Visual leaves the first one open rather than printing (1) for LaTeX's (X).
    expect(text(paper("", body.replace("\\eqref{b}", "\\eqref{a}"))).last).not.toContain("(1)");
  });

  it("names every level as cleveref does", () => {
    const names =
      "\\usepackage{cleveref}\n\\crefname{section}{Sec.}{Secs.}\n\\Crefname{equation}{Formula}{Formulas}";
    const body =
      "\\section{A}\\label{a}\n\n\\subsection{B}\\label{b}\n\n\\subsubsection{C}\\label{c}\n\n\\begin{equation}\\label{e}x\\end{equation}\n\n\\appendix\n\n\\section{Z}\\label{z}\n\n\\subsection{Y}\\label{y}\n\n\\cref{a}; \\cref{b}; \\cref{c}; \\cref{e}; \\Cref{e}; \\cref{z}; \\cref{y}; \\autoref{y}";
    expect(text(paper(names, body)).last).toBe(
      "Sec. 1; Sec. 1.1; Sec. 1.1.1; formula (1); Formula (1); appendix A; appendix A.1; subsection A.1",
    );
  });

  const shorthand = "\\newcommand{\\be}{\\begin{equation}}\n\\newcommand{\\ee}{\\end{equation}}";

  it("uses the JHEP equation counter only when loaded, respecting a paper's override", () => {
    const body = [
      "\\section{One}",
      "\\begin{equation}x\\label{x}\\end{equation}",
      "\\section{Two}",
      "\\begin{equation}y\\label{y}\\end{equation}",
      "See \\eqref{x}, \\eqref{y}.",
    ].join("\n\n");
    const refs = (setup: string) => text(paper(setup, body)).last;
    const load = "\\usepackage{jheppub}";
    expect(refs(load)).toBe("See (1.1), (2.1).");
    expect(refs("% " + load)).toBe("See (1), (2).");
    expect(refs("\\newcommand{\\unused}{" + load + "}")).toBe("See (1), (2).");
    expect(refs(load + "\n\\renewcommand{\\theequation}{\\Alph{section}.\\arabic{equation}}")).toBe(
      "See (A.1), (B.1).",
    );
  });

  it("counts a display written with the author's own delimiters", () => {
    const { blocks } = open(
      paper(
        shorthand,
        "Text \\be\\label{a} x=1 \\ee more.\n\n\\begin{equation}\\label{b}y\\end{equation}\n\nSee \\eqref{a}, \\eqref{b}.",
      ),
    );
    expect(rows(blocks[0]!.tree).flatMap((row) => row.equationNumber ?? [])).toEqual(["(1)"]);
    expect(blocks[1]!.equationNumber).toBe("(2)");
    expect(printed(blocks[2]!.tree)).toBe("See (1), (2).");
    // A paragraph can end inside the author's delimiters.
    const split = `\\section{A}\n\n\\be\n\\begin{array}{c}x\\end{array}\n\\label{a}\n\\ee\n\n${equation("b")}See \\ref{a}, \\ref{b}.`;
    expect(text(paper(shorthand, split)).last).toBe("See 1, 2.");
  });

  it("counts each row of the wider displays inside a statement", () => {
    const body =
      "\\begin{theorem}\nHi \\begin{alignat}{2}a&=b\\label{a}\\\\c&=d\\end{alignat} and \\begin{flalign}a&=b\\nonumber\\\\c&=d\\label{c}\\end{flalign}\n\\end{theorem}\n\n\\begin{equation}\\label{b}y\\end{equation}\n\nSee \\eqref{a}, \\eqref{c}, \\eqref{b}.";
    expect(text(paper("\\newtheorem{theorem}{Theorem}", body)).last).toBe("See (1), (3), (4).");
    // A loose label names the section. Lists and proofs hold numbered things of their own.
    const inner = `\\section{A \\label{t}}\n\nLoose.\\label{two words}\n\n\\begin{itemize}\n\\item ${equation("a").trim()}\n\\end{itemize}\n\n\\begin{proof}\n\\begin{theorem}\\label{n}X\\end{theorem}\n\\end{proof}\n\n${equation("b")}See \\ref{t}, \\ref{two words}, \\ref{a}, \\ref{n}, \\ref{b}.`;
    expect(text(paper("\\newtheorem{theorem}{Theorem}", inner)).last).toBe("See 1, 1, 1, 1, 2.");
  });

  it("reads the author's own name for an unnumbered row", () => {
    const body =
      "\\begin{eqnarray}a&=&b\\nn\\\\c&=&d\\label{a}\\end{eqnarray}\n\n\\begin{equation}\\label{b}y\\end{equation}\n\nSee \\eqref{a}, \\eqref{b}.";
    expect(text(paper("\\newcommand{\\nn}{\\nonumber}", body)).last).toBe("See (1), (2).");
    expect(text(paper("\\def\\nn{\\nonumber\\\\}", body.replace("\\nn\\\\", "\\nn "))).last).toBe(
      "See (1), (2).",
    );
    // LaTeX gives a label on an unnumbered row to the next row that has a number.
    const carried = body.replace("\\nn", "\\label{a}\\nonumber").replace("d\\label{a}", "d");
    expect(text(paper("", carried)).last).toBe("See (1), (2).");
    const shown = `${equation("a")}${equation("b")}By \\eqref{b}.\n\nSee \\ref{b}.`;
    const only = "\\usepackage{mathtools}\n\\mathtoolsset{showonlyrefs}";
    expect(text(paper(only, shown)).last).toBe("See 1.");
  });

  it("ignores headings in a definition, skipped text, verbatim example and starred section", () => {
    const body = [
      "\\newcommand{\\unused}{\\section{Hidden}\\begin{equation}h\\end{equation}}",
      "\\iffalse",
      "\\section{Draft}",
      "\\begin{equation}x\\end{equation}",
      "\\fi",
      "\\begin{verbatim}\n\\section{Example}\n\\end{verbatim}",
      "\\section*{Preface}",
      "\\section{Visible}\\label{s}",
      equation("e").trim(),
      "See \\ref{s}, \\ref{e}.",
    ].join("\n\n");
    expect(text(paper("", body)).last).toBe("See 1, 1.");
  });

  it("counts a heading it can only show as source", () => {
    const body =
      '\\section{One}\n\n\\section{Schr\\"o\\-din\\-ger \\unknown{x}}\\label{s}\n\n\\section{Three}\\label{t}\n\nSee \\ref{s}, \\ref{t}.';
    expect(text(paper("", body)).last).toBe("See 2, 3.");
  });

  it("follows a counter given a second name", () => {
    const names =
      "\\usepackage{aliascnt}\n\\newtheorem{theorem}{Theorem}[section]\n\\newaliascnt{lemma}{theorem}\n\\newtheorem{lemma}[lemma]{Lemma}\n\\aliascntresetthe{lemma}";
    const body =
      "\\section{A}\n\n\\begin{theorem}X\\end{theorem}\n\n\\begin{lemma}Y\\end{lemma}\n\n\\begin{theorem}Z\\end{theorem}";
    expect(text(paper(names, body)).labels).toEqual(["Theorem 1.1", "Lemma 1.2", "Theorem 1.3"]);
  });

  it("stops numbering after a display it cannot count", () => {
    const hidden = "\\newcommand{\\law}[1]{\\begin{equation}#1\\end{equation}}";
    const { blocks } = open(
      paper(
        hidden,
        "\\begin{equation}\\label{a}x\\end{equation}\n\nText \\law{x} more.\n\n\\begin{equation}\\label{b}y\\end{equation}\n\nSee \\eqref{a}, \\eqref{b}.",
      ),
    );
    expect(blocks.flatMap((block) => block.equationNumber ?? [])).toEqual(["(1)"]);
    expect(printed(blocks.at(-1)!.tree)).toBe("See (1), (?).");
  });
});

describe("statement titles", () => {
  const titles = (preamble: string) =>
    Object.fromEntries(
      [...latexEnvironmentDeclarations(paper(preamble, "")).environments].map(
        ([name, { title }]) => [name, title],
      ),
    );

  it("reads the words of a title that is only styled", () => {
    expect(
      titles(
        "\\newtheorem{theorem}{\\bf \\large Theorem}[section]\n\\newtheorem{lemma}{\\hskip\\parindent\\bf Lemma}\n\\newtheorem{prop}{{\\sc Proposition}}\n\\newtheorem{defi}{ \\noindent D{\\footnotesize EFINITION}}\n\\newtheorem{rem}{\\textit{Remark}}",
      ),
    ).toEqual({
      theorem: "Theorem",
      lemma: "Lemma",
      prop: "Proposition",
      defi: "DEFINITION",
      rem: "Remark",
    });
    // Anything that prints more than words still needs TeX.
    expect(
      titles("\\newtheorem*{warning}{\\lightning\\ Warning}\n\\newtheorem*{a}{\\Cref{x}}"),
    ).toEqual({});
  });

  it("finds a name LyX defines after the theorem that uses it", () => {
    expect(
      titles(
        "\\newtheorem{thm}{\\protect\\theoremname}\n\\providecommand{\\theoremname}{Theorem}\n\\newtheorem{lem}{\\protect\\lemmaname}",
      ),
    ).toEqual({ thm: "Theorem" });
  });

  it.each([
    "\\cite{Wong2008}",
    "{\\cite[Theorem 6]{Abramsky2017}}",
    "\\protect{\\cite[Lemma 5.2.5]{Morel}}",
    "{\\protect\\cite[Theorem 7.4]{Jordi}}",
    "\\texorpdfstring{\\cite{Bratteli}}{l}",
  ])("opens a statement titled only by %s", (title) => {
    const source = paper(
      "\\newtheorem{theorem}{Theorem}",
      `\\begin{theorem}[${title}]\\label{t}\nEvery state is balanced.\n\\end{theorem}`,
    );
    const { statements } = open(source);
    expect(statements[0]!.statement!.label).toBe("Theorem 1");
    expect(statements[0]!.fields.map((field) => field.text)).toContain("Every state is balanced.");
    expect(type(source, "balanced", "d")).toBe(source.replace("balanced.", "balancedd."));
  });
});

describe("formulas Visual cannot read", () => {
  const theorem = "\\newtheorem{theorem}{Theorem}";

  it.each([
    ["\\[", "\\]"],
    ["$$", "$$"],
    ["\\begin{equation*}", "\\end{equation*}"],
    ["\\begin{flalign*}", "\\end{flalign*}"],
    ["\\begin{displaymath}", "\\end{displaymath}"],
  ])("protects only the formula between %s and %s", (from, to) => {
    const formula = `${from}\n\\begin{tikzcd} A \\arrow[r, "f"] & B \\end{tikzcd}\n${to}`;
    const source = paper(
      theorem,
      `\\begin{theorem}\nThere is a diagram\n${formula}\nthat commutes.\n\\end{theorem}`,
    );
    const { statements } = open(source);
    const chips = leaves(statements[0]!.tree).filter((leaf) => leaf.kind === "symbol" && leaf.chip);
    expect(chips.map((chip) => chip.text)).toEqual(["\u2b1a Equation"]);
    // No part of the formula may pass for prose.
    expect(statements[0]!.fields.map((field) => field.text.trim()).filter(Boolean)).toEqual([
      "There is a diagram",
      "that commutes.",
    ]);
    expect(type(source, "commutes", "q")).toBe(source.replace("commutes.", "commutesq."));
  });

  it("keeps the numbers of the equations after it", () => {
    const { statements } = open(
      paper(
        theorem,
        "\\begin{proof}\nFirst\n\\begin{equation}\\label{x}\n\\begin{tikzcd} A \\end{tikzcd}\n\\end{equation}\nthen\n\\begin{equation}\na=b\n\\end{equation}\nas in \\eqref{x}.\n\\end{proof}",
      ),
    );
    expect(rows(statements[0]!.tree).flatMap((row) => row.equationNumber ?? [])).toEqual([
      "(1)",
      "(2)",
    ]);
    expect(printed(statements[0]!.tree)).toMatch(/as in \(1\)\.$/u);
  });

  it("does not end a formula at a delimiter in a comment", () => {
    const source = paper(
      theorem,
      "\\begin{theorem}\nBefore\n\\[\n\\begin{tikzcd} A % old \\]\n\\end{tikzcd}\n\\]\nafter.\n\\end{theorem}",
    );
    const { blocks } = open(source);
    const text = blocks.flatMap((block) => block.fields.map((field) => field.text)).join(" ");
    expect(text).not.toContain("tikzcd");
    expect(text).not.toContain("old");
  });

  it("reads an author's own \\be … \\ee and never shows its math as prose", () => {
    const shorthand =
      "\\newcommand{\\be}{\\begin{equation}}\n\\newcommand{\\ee}{\\end{equation}}\n\\def\\bea{\\begin{eqnarray}}\n\\def\\eea{\\end{eqnarray}}";
    const source = paper(
      `${theorem}\n${shorthand}`,
      "\\begin{theorem}\nLet\n\\be\na=b\n\\ee\nand\n\\bea\nc&=&d\n\\eea\nhold.\n\\end{theorem}",
    );
    const { statements } = open(source);
    const fields = statements[0]!.fields.filter((field) => field.text.trim());
    expect(fields.map((field) => [field.text.trim(), field.math])).toEqual([
      ["Let", false],
      ["a=b", true],
      ["and", false],
      ["hold.", false],
    ]);
    expect(type(source, "a=b", "7")).toBe(source.replace("a=b", "a=b7"));
  });

  it("reads the sentences between grouped equations", () => {
    const source = paper(
      theorem,
      "\\begin{theorem}\n\\begin{subequations}\nThe weight satisfies\n\\begin{equation}\na=b\n\\end{equation}\nand also\n\\begin{equation}\nc=d\n\\end{equation}\n\\end{subequations}\nfor all\n\\begin{equation}\ne=f.\n\\end{equation}\n\\end{theorem}",
    );
    const { statements } = open(source);
    expect(rows(statements[0]!.tree).flatMap((row) => row.equationNumber ?? [])).toEqual([
      "(1a)",
      "(1b)",
      "(2)",
    ]);
    expect(type(source, "satisfies", "q")).toBe(source.replace("satisfies", "satisfiesq"));
  });
});

describe("references in statements", () => {
  const preamble =
    "\\usepackage{hyperref}\n\\usepackage{cleveref}\n\\newtheorem{theorem}{Theorem}\n\\newtheorem{lem}[theorem]{Lemma}";
  const body = (reference: string) =>
    `\\section{Results}\\label{s}\n\n\\begin{theorem}\\label{t}\nOne.\n\\end{theorem}\n\n\\begin{lem}\\label{l}\nTwo.\n\\end{lem}\n\n\\begin{equation}\\label{e}\na=b\n\\end{equation}\n\n\\begin{proof}\nBy ${reference} we conclude.\n\\end{proof}`;
  const read = (reference: string, setup = preamble) =>
    printed(open(paper(setup, body(reference))).statements.at(-1)!.tree)
      .replace(/^By /u, "")
      .replace(/ we conclude\.$/u, "");

  it("names what cleveref names", () => {
    expect(read("\\cref{t}")).toBe("theorem 1");
    expect(read("\\Cref{l}")).toBe("Lemma 2");
    expect(read("\\cref{e}")).toBe("eq. (1)");
    expect(read("\\Cref{e}")).toBe("Equation (1)");
    expect(read("\\Cref{s,t}")).toBe("Section 1, Theorem 1");
    expect(read("\\cref*{t}")).toBe("theorem 1");
    const capital = preamble.replace("{cleveref}", "[capitalise]{cleveref}");
    expect(read("\\cref{t}", capital)).toBe("Theorem 1");
    expect(read("\\cref{l}", `${preamble}\n\\crefname{lem}{lem.}{lems.}`)).toBe("lem. 2");
  });

  it("names an \\autoref by its counter, as hyperref does", () => {
    expect(read("\\autoref{s}")).toBe("section 1");
    // The lemma shares the theorem's counter.
    expect(read("\\autoref{l}")).toBe("Theorem 2");
    const own = preamble.replace("[theorem]{Lemma}", "{Lemma}");
    expect(read("\\autoref{l}", own)).toBe("1");
    expect(read("\\autoref{l}", `${own}\n\\newcommand{\\lemautorefname}{Lemma}`)).toBe("Lemma 1");
  });

  it("marks an unknown target instead of naming it", () => {
    expect(read("\\Cref{missing}")).toBe("?");
    expect(read("$x \\text{ by \\eqref{missing}}$")).toContain("(?)");
  });

  it("prints a reference inside a formula", () => {
    expect(read("$A \\text{ and \\eqref{e}}$")).toContain("(1)");
    const source = paper(preamble, body("\\[ x \\quad \\eqref{e} \\]"));
    expect(printed(open(source).statements.at(-1)!.tree)).toContain("(1)");
  });

  it("uses the document's own \\cref", () => {
    expect(
      read(
        "\\cref{t}",
        "\\newtheorem{theorem}{Theorem}\n\\newtheorem{lem}{Lemma}\n\\newcommand{\\cref}[1]{[#1]}",
      ),
    ).not.toContain("theorem 1");
  });
});

it("prints one end mark, where \\qedhere puts it", () => {
  const body = (end: string) =>
    `\\begin{proof}\nThen\n\\begin{align*}\na&=b${end}\n\\end{align*}\n\\end{proof}`;
  const marked = open(paper("", body(" \\qedhere"))).statements[0]!;
  expect(marked.statement!.end).toBe(false);
  expect(printed(marked.tree).match(/\u25a1/gu)).toHaveLength(1);
  const plain = open(paper("", body(""))).statements[0]!;
  expect(plain.statement!.end).toBe(true);
  expect(printed(plain.tree)).not.toContain("\u25a1");
  expect(open(paper("", body(" % \\qedhere"))).statements[0]!.statement!.end).toBe(true);
});

it("keeps small spacing and font commands out of the editable text", () => {
  const source = paper(
    "\\newtheorem{theorem}{Theorem}",
    "\\begin{theorem} \\hfill\n\\rm Condition {\\bf strong} holds \\vskip 10pt\nfor quasi\\-tilings.\n\\end{theorem}",
  );
  const { statements } = open(source);
  expect(printed(statements[0]!.tree)).toBe("Condition strong holds for quasitilings.");
  expect(rows(statements[0]!.tree).some((row) => row.presentation === "bold")).toBe(true);
  expect(type(source, "holds", "q")).toBe(source.replace("holds", "holdsq"));
});
