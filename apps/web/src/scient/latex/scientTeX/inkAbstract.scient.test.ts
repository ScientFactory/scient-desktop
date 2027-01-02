import { createScientexSession, type InkNode } from "@scientfactory/scientex";
import { describe, expect, it } from "vite-plus/test";

// Each source is reduced from an arXiv paper whose abstract showed as a closed box.
const doc = (body: string, preamble = "") =>
  `\\documentclass{article}\n\\usepackage{hyperref}\n${preamble}\\begin{document}\n${body}\n\n\\section{Next}\n\\end{document}\n`;
const abstract = (body: string) => `\\begin{abstract}\n${body}\n\\end{abstract}`;
const within = (environment: string, body: string) =>
  `\\begin{${environment}}\n${body}\n\\end{${environment}}`;

const open = (source: string) => {
  const session = createScientexSession(source);
  const { paper } = session;
  const find = (text: string) => {
    for (let block = 0; block < paper.length; block++) {
      const field = paper.block(block).fields.findIndex((item) => item.text.includes(text));
      if (field >= 0)
        return { block, field, caret: paper.block(block).fields[field]!.text.indexOf(text) };
    }
    return undefined;
  };
  return { session, paper, find };
};

/** Types before `word`, reopens the result, then undoes and redoes it. */
function typesBefore(source: string, word: string) {
  const { session, paper, find } = open(source);
  const point = find(word)!;
  expect(point, word).toBeDefined();
  const { text } = paper.block(point.block).fields[point.field]!;
  const next = text.slice(0, point.caret) + "new " + text.slice(point.caret);
  expect(paper.replace(paper.revision, { ...point, caret: point.caret + 4 }, next)).toBe(true);
  const edited = source.replace(word, () => "new " + word);
  expect(session.source()).toBe(edited);
  const fresh = open(edited);
  expect(fresh.find("new " + word)).toEqual(point);
  expect(fresh.paper.block(point.block)).toEqual(paper.block(point.block));
  expect(paper.history(false)).toBe(true);
  expect(session.source()).toBe(source);
  expect(paper.history(true)).toBe(true);
  expect(session.source()).toBe(edited);
}

const nodes = (node: InkNode | null): InkNode[] =>
  !node
    ? []
    : [
        node,
        ...(node.kind === "row" ? node.items.flatMap(nodes) : []),
        ...(node.kind === "block" ? nodes(node.block.tree) : []),
      ];

it("keeps an abstract open around an address with an underscore", () => {
  const source = doc(abstract("Code is at \\url{https://a.b/c_d} for reuse."));
  const { paper } = open(source);
  const shown = nodes(paper.block(0).tree)
    .map((node) => (node.kind === "run" || node.kind === "symbol" ? node.text : ""))
    .join("");
  expect(shown).toBe("Code is at https://a.b/c_d for reuse.");
  expect(paper.block(0).fields.some(({ text }) => text.includes("_"))).toBe(false);
  typesBefore(source, "for reuse");
});

describe("an abstract inside a wrapper Visual cannot read", () => {
  const front =
    "\\begin{center}\n{\\Large\\bf Title} \\\\[7mm]\n\\vfill A. Author\n\\end{center}\n";
  const body = abstract("We study $x_1$ in \\emph{paired} models \\cite{a}.");

  it("keeps a title-page table and its abstract in reading order and separate during edits", () => {
    const table = "\\begin{tabular}{cc}One & Two \\\\ Three & Four\\end{tabular}";
    for (const parts of [
      [table, body],
      [body, table],
    ]) {
      const source = doc(within("titlepage", parts.join("\n")));
      const { paper, find, session } = open(source);
      const one = find("One")!;
      const models = find("models")!;
      expect(one).toBeDefined();
      expect(models).toBeDefined();
      expect(one.block).toBe(models.block);
      expect(one.field < models.field).toBe(parts[0] === table);
      typesBefore(source, "One");
      typesBefore(source, "models");
      const first = one.field < models.field ? one : models;
      const last = first === one ? models : one;
      expect(paper.replaceSelection!(paper.revision, first, last, "X")).toBe(false);
      expect(session.source()).toBe(source);
    }
    const hidden = open(doc(within("titlepage", "\\iffalse\n" + table + "\n\\fi\n" + body)));
    expect(hidden.find("One")).toBeUndefined();
    expect(hidden.find("models")).toBeDefined();
  });

  it("respects enclosing scopes opened in an earlier paragraph", () => {
    const wrapped = within("titlepage", body);
    for (const source of [
      "\\iffalse\n\n" + wrapped + "\n\n\\fi",
      "\\iffalse\n\n" + body + "\n\n\\fi",
      "\\setbox0=\\vbox{\n\n" + wrapped + "\n\n}",
      "\\renewenvironment{abstract}{\\iffalse}{\\fi}\n\n" + wrapped,
      // `\\lrbox … \\endlrbox` is the environment written as commands.
      "\\lrbox0\n\n" + wrapped + "\n\n\\endlrbox",
      "\\newenvironment{hide}{\\setbox0\\vbox\\bgroup}{\\egroup}\n\n\\hide\n\n" +
        wrapped +
        "\n\n\\endhide",
      "\\small Text\\hide\n\n\\renewcommand{\\hide}{\\iffalse}\n\n\\hide\n\n" +
        wrapped +
        "\n\n\\fi",
    ])
      expect(open(doc(source)).find("models"), source).toBeUndefined();
    typesBefore(doc("\\iffalse\n\nUnused.\n\n\\fi\n\n" + wrapped), "models");
  });

  it("reads definitions in order, for each of several abstracts", () => {
    const wrapped = (word: string) => within("titlepage", `\\vfill\n${abstract(`We ${word}.`)}`);
    const source = doc(
      [
        wrapped("start"),
        "\\excludecomment{abstract}",
        wrapped("hide"),
        "\\includecomment{abstract}",
        wrapped("return"),
        "\\renewenvironment{abstract}{\\iffalse}{\\fi}",
        wrapped("stop"),
      ].join("\n\n"),
      "\\usepackage{comment}\n",
    );
    const { find } = open(source);
    expect(["start", "hide", "return", "stop"].map((word) => !!find(`We ${word}`))).toEqual([
      true,
      false,
      true,
      false,
    ]);
    typesBefore(source, "start");
    typesBefore(source, "return");
  });

  it("reads the text again when what stands before the abstract changes", () => {
    const wrapped = within("titlepage", `\\vfill\n${body}`);
    const shown = (before: string, after = "") =>
      !!open(doc(`${before}\n\n${wrapped}\n\n${after}`)).find("models");
    expect(shown("Text.")).toBe(true);
    expect(shown("\\lrbox0")).toBe(true);
    expect(shown("\\lrbox0", "\\endlrbox")).toBe(false);
    expect(shown("\\iffalse", "\\fi")).toBe(false);
    expect(shown("Text.")).toBe(true);
  });

  it.each([
    ["a title page", within("titlepage", `${front}\\vskip 1cm\n${body}\n\\vfill Report 7`)],
    [
      "a centered title page",
      within("titlepage", within("center", `Author \\\\ \\vfill\n${body}`)),
    ],
    ["justified text", within("justify", body)],
    ["a full-width opening", `\\twocolumn[{\n\\vspace{9pt}\n${body}\n}]`],
    [
      "a page after a finished condition",
      within("titlepage", `\\ifx\\a\\b Draft\\else Final\\fi\n\\vfill\n${body}`),
    ],
    ["a group after text", within("titlepage", `Department of Physics {\\small\n${body}\n}`)],
    ["a group after spacing", within("titlepage", `\\vskip 1cm plus 1fil {\\small\n${body}\n}`)],
    ["an implicit group", within("titlepage", `\\noindent\\bgroup\\small\n${body}\n\\egroup`)],
    ["a quotation", within("titlepage", within("quotation", `\\vfill\n${body}`))],
    ["a quote", within("titlepage", within("quote", `\\vfill\n${body}`))],
    ["a landscape page", within("landscape", `\\vfill\n${body}`)],
    ["a minipage", within("titlepage", `\\begin{minipage}[t]{9cm}\n${body}\n\\end{minipage}`)],
    ["a paragraph box", within("titlepage", `\\vfill\\noindent\\parbox[t]{9cm}{\n${body}\n}`)],
    [
      "a spaced opening",
      within(
        "titlepage",
        `\\vfill\n${body.replace("\\begin", "\\begin ").replace("\\end", "\\end ")}`,
      ),
    ],
  ])("opens it in %s", (_, wrapper) => {
    for (const source of [doc(wrapper), doc(wrapper).replaceAll("\n", "\r\n")]) {
      typesBefore(source, "models");
      typesBefore(source, "paired");
    }
  });

  it.each([
    [
      "commands that close what they open",
      "\\newcommand{\\lab}[2][X]{\\ifx#1X\\else{\\bf #1}\\fi #2}\n\\def\\where#1{{\\it #1}}\n",
      within("titlepage", `\\lab{Physics}\\where{Here}\n\\vfill\n${body}`),
    ],
    [
      "its own wrapper",
      "\\newenvironment{front}{\\begin{center}\\small}{\\end{center}}\n",
      within("titlepage", within("front", `\\vfill\n${body}`)),
    ],
    [
      "its own plain abstract",
      "\\renewenvironment{abstract}{\\begin{quote}\\small}{\\end{quote}}\n",
      within("titlepage", `\\vfill\n${body}`),
    ],
    [
      "settings for the page",
      "\\AtBeginEnvironment{titlepage}{\\setlength{\\parindent}{0pt}}\n",
      within("titlepage", `\\setcounter{page}{1}\n${body}`),
    ],
  ])("opens it beside %s", (_, preamble, wrapper) => {
    typesBefore(doc(wrapper, preamble), "models");
  });

  it("marks what it cannot show and never edits or deletes it", () => {
    const source = doc(within("titlepage", `${front}${body}\n\\vfill Report 7`));
    const { session, paper, find } = open(source);
    const index = find("We study")!.block;
    const shown = nodes(paper.block(index).tree).flatMap((node) =>
      node.kind === "block"
        ? [node.block.protectedBlock?.label ?? node.block.statement?.label]
        : [],
    );
    expect(shown).toEqual(["Source block (titlepage)", "Abstract", "Source block (titlepage)"]);
    expect(
      paper
        .block(index)
        .fields.map(({ text }) => text)
        .join("|"),
    ).not.toMatch(/Title|Author|Report/u);
    const next = find("Next")!;
    paper.replaceSelection!(paper.revision, find("models")!, { ...next, caret: 4 }, "");
    expect(session.source()).toBe(source);
  });

  it("edits a title and an abstract that share a block", () => {
    const source = doc(
      `\\copyrightclause{Text.\n  More}\n\\title{Sharp Bounds}\n${body}\n\\maketitle`,
    );
    typesBefore(source, "models");
  });

  it.each([
    ["a skipped branch", "", within("titlepage", `\\iffalse\n${body}\n\\fi`)],
    ["a comment", "", within("titlepage", `Text \\vfill\n%${body.replaceAll("\n", "\n%")}`)],
    ["literal text", "", within("titlepage", within("verbatim", body))],
    ["a command argument", "", within("titlepage", `\\vfill\\later{${body}}`)],
    ["an optional argument", "", within("titlepage", `\\vfill\\later[${body}]`)],
    ["an unknown environment", "", within("titlepage", `\\vfill\n${within("later", body)}`)],
    [
      "an environment the paper redefines",
      "\\renewenvironment{center}{\\setbox0=\\vbox\\bgroup}{\\egroup}\n",
      within("titlepage", `\\vfill\n${within("center", body)}`),
    ],
    ["a saved box", "", within("titlepage", `\\vfill\\setbox0\\vbox\\bgroup\n${body}\n\\egroup`)],
    ["a sized box", "", within("titlepage", `\\setbox0\\hbox to 12.5 truecm{\n${body}\n}`)],
    ["a box for later", "", within("titlepage", `\\vfill\\lrbox0\n${body}\n\\endlrbox`)],
    ["a box a command reads", "", within("titlepage", `\\vfill\\later\\parbox{9cm}{\n${body}\n}`)],
    [
      "a command that starts a skipped branch",
      "\\def\\hide{\\iffalse}\n",
      within("titlepage", `\\vfill\\hide\n${body}\n\\fi`),
    ],
    [
      "a copy of a skipped branch",
      "\\let\\hide\\iffalse\n",
      within("titlepage", `\\vfill\\hide\n${body}\n\\fi`),
    ],
    [
      "a command that hides through another",
      "\\newcommand{\\hide}{\\start}\n\\newcommand{\\start}{\\setbox0\\vbox\\bgroup}\n",
      within("titlepage", `\\vfill\\hide\n${body}\n\\egroup`),
    ],
    [
      "a delimited argument",
      "\\def\\hide#1\\endhide{}\n",
      within("titlepage", `\\vfill\\hide\n${body}\n\\endhide`),
    ],
    [
      "an environment's argument",
      "\\newenvironment{hide}[1]{}{}\n",
      within("titlepage", `\\vfill\n\\begin{hide}{${body}}x\\end{hide}`),
    ],
    [
      "an environment that runs a hiding command",
      "\\newcommand{\\start}{\\iffalse}\n\\newenvironment{hide}{\\start}{\\fi}\n",
      within("titlepage", `\\vfill\n${within("hide", body)}`),
    ],
    [
      "an excluded abstract",
      "\\usepackage{comment}\n\\excludecomment{abstract}\n",
      within("titlepage", `\\vfill\n${body}`),
    ],
    [
      "an abstract excluded in place",
      "",
      within("titlepage", `\\excludecomment{abstract}\n${body}`),
    ],
    [
      "an abstract redefined into a box",
      "\\renewenvironment{abstract}{\\setbox0\\vbox\\bgroup}{\\egroup}\n",
      within("titlepage", `\\vfill\n${body}`),
    ],
    [
      "an abstract that starts hidden",
      "\\AtBeginEnvironment{abstract}{\\iffalse}\n",
      within("titlepage", `\\vfill\n${body}`),
    ],
    [
      "environments that open each other",
      "\\newenvironment{one}{\\begin{two}}{\\end{two}}\n\\newenvironment{two}{\\begin{one}}{\\end{one}}\n",
      within("titlepage", `\\vfill\n${within("one", body)}`),
    ],
    [
      "an environment that opens itself",
      "\\renewenvironment{center}{\\begin{center}}{\\end{center}}\n",
      within("titlepage", `\\vfill\n${within("center", body)}`),
    ],
    ["a caption", "", within("figure", `\\caption{${body}}`)],
    ["a definition", "", within("titlepage", `\\vfill\\def\\later{\n${body}\n}`)],
    ["a group after a comment", "", within("titlepage", `\\vfill\\later\n% kept\n{${body}}`)],
    ["two abstracts", "", within("titlepage", `\\vfill\n${body}\n${body}`)],
  ])("keeps it closed in %s", (_, preamble, wrapper) => {
    expect(open(doc(wrapper, preamble)).find("We study")).toBeUndefined();
  });
});

describe("keywords and terms inside an abstract", () => {
  it("keeps prose editable when a description term is an unresolved equation reference", () => {
    const source = doc(
      within("description", "\\item[\\eqref{pending}] first\n\\item[Next] second"),
    );
    const view = open(source).paper.block(0);
    expect(view.description?.items).toHaveLength(2);
    expect(view.fields.some((field) => field.text.includes("pending"))).toBe(false);
    typesBefore(source, "first");
    typesBefore(source, "second");
  });

  it("keeps a braced closing bracket in the term and an unlabelled item in its own row", () => {
    const body = within("description", "\\item[Score {]}] first\n\\item second\n\\item[End] third");
    const source = doc(body);
    const view = open(source).paper.block(0);
    expect(view.description?.items).toHaveLength(3);
    expect(view.fields.map((f) => f.text.trim()).filter(Boolean)).toEqual([
      "Score",
      "]",
      "first",
      "second",
      "End",
      "third",
    ]);
    for (const word of ["Score", "first", "second", "third"]) {
      typesBefore(source, word);
      typesBefore(doc(abstract(body)), word);
    }
  });

  const classed = (name: string, body: string) =>
    doc(abstract(body)).replace("{article}", `{${name}}`);
  it("ends a classic option at the first unbraced closing bracket", () => {
    const list = within("description", "\\item[A[x]] BODY\n\\item\n% note\n[B] more");
    for (const source of [doc(list), doc(abstract(list))]) {
      const { paper, session } = open(source);
      expect(paper.block(0).fields.map((f) => f.text)).toEqual(["A[x", "] BODY", "B", "more"]);
      expect(paper.replace(paper.revision, { block: 0, field: 0, caret: 3 }, "A]x")).toBe(false);
      expect(session.source()).toBe(source);
      typesBefore(source, "BODY");
      typesBefore(source, "more");
    }
  });
  const shown = (source: string) =>
    nodes(open(source).paper.block(0).tree)
      .map((node) => (node.kind === "run" || node.kind === "symbol" ? node.text : ""))
      .join("");

  it.each([
    ["llncs", "Keywords:"],
    ["svjour3", "Keywords"],
  ])("prints the keywords where %s does", (name, title) => {
    const source = classed(name, "We sort.\n\\keywords{Graphs \\and $k$-cores \\and Trees}");
    expect(shown(source)).toBe(`We sort. ${title}\u2002Graphs · k-cores · Trees`);
    typesBefore(source, "Graphs");
    typesBefore(source, "-cores");
    typesBefore(source, "Trees");
  });

  it("keeps the command between two keywords apart from the next word", () => {
    const source = classed("llncs", "We sort.\n\\keywords{Graphs \\and Trees}");
    const { session, paper, find } = open(source);
    const point = find("Trees")!;
    const { text } = paper.block(point.block).fields[point.field]!;
    paper.replace(paper.revision, { ...point, caret: 0 }, text.trimStart());
    expect(session.source()).not.toMatch(/\\and[A-Za-z]/u);
  });

  it("honours the paper's own keyword command", () => {
    const custom = classed("llncs", "We sort. \\keywords{Graphs}").replace(
      "\\begin{document}",
      "\\renewcommand{\\keywords}[1]{Replaced}\n\\begin{document}",
    );
    expect(shown(custom)).toBe("We sort. Replaced");
  });

  it("leaves keywords a class prints elsewhere, or only on request, as source", () => {
    for (const name of ["revtex4-2", "article"])
      expect(shown(classed(name, "We sort.\n\\keywords{Graphs}"))).toBe("We sort. ⬚");
  });

  it("shows a list of terms with each term in bold", () => {
    const source = doc(
      abstract(
        "We sort.\n\\begin{description}\n\\item[Key words] one, two\n\\item[PACS $n$] 12.3\n\\end{description}",
      ),
    );
    expect(shown(source)).toBe("We sort. Key words\u2002one, twoPACS n\u200212.3");
    const bold = nodes(open(source).paper.block(0).tree).filter(
      (node) => node.kind === "row" && node.presentation === "bold",
    );
    expect(bold).toHaveLength(2);
    typesBefore(source, "Key words");
    typesBefore(source, "one, two");
    typesBefore(source, "12.3");
  });

  it("keeps terms inside a term's own text out of the list around them", () => {
    const inner = within("description", "\\item[Inner] deep\n\\item[Last] end");
    const source = doc(within("description", `\\item[One] text\n${inner}\n\\item[Two] more`));
    const view = open(source).paper.block(0);
    expect(view.description?.items).toHaveLength(2);
    expect(JSON.stringify(view.description)).not.toContain("⬚");
    typesBefore(source, "deep");
    typesBefore(source, "more");
  });

  it("keeps the terms apart from the items of a list around them", () => {
    const inner = within("description", "\\item[Term] meaning");
    const source = doc(abstract(within("itemize", `\\item One ${inner}\n\\item Two`)));
    const list = nodes(open(source).paper.block(0).tree).find(
      (node) => node.kind === "row" && node.presentation === "list",
    );
    expect(list).toMatchObject({ items: { length: 2 } });
    typesBefore(source, "meaning");
    typesBefore(source, "Two");
  });
});
