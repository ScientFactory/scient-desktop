import { createScientexSession, type InkNode } from "@scientfactory/scientex";
import { describe, expect, it } from "vite-plus/test";

// Each source is reduced from a list that arXiv papers showed as one closed box.
const doc = (body: string, setup = "") =>
  `\\documentclass{article}\n\\usepackage{enumitem,hyperref}\n\\newcommand{\\Fig}[1]{Figure~\\ref{#1}}\n${setup}\\begin{document}\n${body}\n\\end{document}\n`;
const list = (environment: string, ...lines: string[]) =>
  `\\begin{${environment}}\n${lines.join("\n")}\n\\end{${environment}}`;
const itemize = (...lines: string[]) => list("itemize", ...lines);
const enumerate = (...lines: string[]) => list("enumerate", ...lines);

function open(body: string, source = doc(body)) {
  const session = createScientexSession(source);
  expect(session.source()).toBe(source);
  const { paper } = session;
  const view = paper.block(0);
  const field = (text: string) => {
    const index = paper.block(0).fields.findIndex((item) => item.text === text);
    expect(index, text).toBeGreaterThanOrEqual(0);
    return index;
  };
  return { source, session, paper, view, field };
}

/** Types over the field that holds `before`, and undoes it. */
function retype(body: string, before: string, after: string) {
  const { source, session, paper, field } = open(body);
  const point = { block: 0, field: field(before), caret: after.length };
  expect(paper.replace(paper.revision, point, after)).toBe(true);
  expect(session.source()).toBe(source.replace(before, () => after));
  expect(paper.history(false)).toBe(true);
  expect(session.source()).toBe(source);
}

function symbols(node: InkNode | null): string[] {
  if (!node) return [];
  if (node.kind === "symbol") return [node.text];
  if (node.kind === "row") return node.items.flatMap(symbols);
  if (node.kind === "grid") return node.rows.flat().flatMap(symbols);
  return node.kind === "block" ? symbols(node.block.tree) : [];
}
function nestedMarkers(node: InkNode | null): string[][] {
  if (node?.kind === "row") return node.items.flatMap(nestedMarkers);
  if (node?.kind !== "block") return [];
  const own = node.block.listMarkers?.labels;
  return [...(own ? [[...own]] : []), ...nestedMarkers(node.block.tree)];
}

describe("item labels stay separate from prose", () => {
  it.each([
    ["list", enumerate("\\item First [tail]", "\\item Last")],
    [
      "table note",
      "\\begin{table}\n\\begin{tabular}{c}a\\end{tabular}\n\\begin{tablenotes}\n\\item First [tail]\n\\end{tablenotes}\n\\end{table}",
    ],
  ])("keeps literal brackets at the start of a %s", (_, body) => {
    const { source, session, paper, field } = open(body);
    const point = (caret: number) => ({ block: 0, field: field("First [tail]"), caret });
    const start = point(0),
      end = point("First [tail]".length);
    const verify = (text: string) => {
      const reopened = createScientexSession(session.source()).paper.block(0);
      expect(reopened).toEqual(paper.block(0));
      expect(reopened.fields.some((f) => f.text === text)).toBe(true);
      expect(session.source()).not.toContain("\\item [");
      expect(paper.history(false)).toBe(true);
      expect(session.source()).toBe(source);
    };
    expect(paper.paste!(paper.revision, start, end, { plain: "[q] z" })).toBe(true);
    verify("[q] z");
    expect(paper.paste!(paper.revision, start, end, { plain: "[q] z", markup: "[q] z" })).toBe(
      true,
    );
    verify("[q] z");
    expect(paper.replaceSelection!(paper.revision, start, point(6), "")).toBe(true);
    verify("[tail]");
    expect(paper.replace(paper.revision, point(1), "[")).toBe(true);
    verify("[");
  });
  it("leaves an existing explicit marker alone", () => {
    retype(enumerate("\\item[L] First"), "First", "[q] z");
  });
});

describe("one part the page cannot read", () => {
  it("recognizes the original list opener followed by spacing only", () => {
    const list = itemize("\\item First", "\\item Last");
    const saved = "\\let\\saved\\itemize\n";
    const start = "\\renewcommand{\\itemize}{\\saved\\setlength{\\itemsep}{1pt}";
    const source = doc(list, saved + start + "\\setlength{\\parsep}{0pt}}\n");
    const { paper, session, field, view } = open(list, source);
    expect(view.list).toBe("bullet");
    expect(
      paper.replace(paper.revision, { block: 0, field: field("First"), caret: 3 }, "New"),
    ).toBe(true);
    expect(session.source()).toBe(source.replace("First", "New"));
    for (const setup of [
      saved + start + "Extra}",
      saved + start + "}\\def\\saved{Other}",
      "\\let\\saved\\enumerate\n" + start + "}",
      "\\def\\setlength#1#2{Extra}" + saved + start + "}",
    ]) {
      expect(open(list, doc(list, setup + "\n")).view.protectedBlock, setup).toBeDefined();
    }
  });
  it("verifies each forwarded opener inside a slide or minipage", () => {
    const saved = "\\let\\saved\\itemize\n";
    const items = itemize("\\item First", "\\item Last");
    for (const [env, heading] of [
      ["frame", "{Intro}"],
      ["minipage", "{.5\\linewidth}Intro"],
    ] as const) {
      const body = list(env, heading, items);
      for (const [tail, shown] of [
        ["\\setlength{\\itemsep}{1pt}", true],
        [" Extra", false],
      ] as const) {
        const setup = saved + "\\renewcommand{\\itemize}{\\saved" + tail + "}\n";
        const source = doc(body, setup).replace(
          "{article}",
          env === "frame" ? "{beamer}" : "{article}",
        );
        const { view, session, paper, field } = open(body, source);
        expect(view.fields.map((f) => f.text.trim())).toContain("Intro");
        expect(view.fields.some((f) => f.text === "Last")).toBe(shown);
        if (shown) {
          expect(
            paper.replace(paper.revision, { block: 0, field: field("Last"), caret: 3 }, "End"),
          ).toBe(true);
          expect(session.source()).toBe(source.replace("Last", "End"));
          expect(paper.history(false)).toBe(true);
        }
        expect(session.source()).toBe(source);
      }
    }
  });
  it.each(["quote", "theorem", "proof"])("uses the same list proof inside a %s", (env) => {
    const setup = "\\newtheorem{theorem}{Theorem}\n";
    const body = list(env, "Intro", itemize("\\item First 100% sure", "\\item Last"), "After");
    for (const [definitions, before, allowed] of [
      ["", "", true],
      [
        "\\let\\saved\\itemize\\renewcommand{\\itemize}{\\saved\\setlength{\\itemsep}{1pt}}",
        "",
        true,
      ],
      ["\\let\\saved\\itemize\\renewcommand{\\itemize}{\\saved Other}", "", false],
      ["\\renewcommand{\\item}{Other}", "", false],
      ["", "\\catcode37=12 ", false],
      ["\\newcommand{\\change}{\\catcode37=12 }", "\\change", false],
      ["", "\\input{missing}", true],
    ] as const) {
      const source = doc(before + "\n\n" + body, setup + definitions + "\n");
      const session = createScientexSession(source);
      const { paper } = session;
      const block = paper.length - 1;
      const view = paper.block(block);
      const field = view.fields.findIndex((f) => f.text.trim() === "Last");
      expect(field >= 0, source).toBe(allowed);
      if (allowed) {
        expect(paper.replace(paper.revision, { block, field, caret: 3 }, "End")).toBe(true);
        expect(session.source()).toBe(source.replace("Last", "End"));
        expect(paper.history(false)).toBe(true);
      }
      expect(session.source()).toBe(source);
    }
  });
  it("does not treat a later stored definition as an earlier list opener", () => {
    const list = itemize("\\item First", "\\item Last");
    const change = "\\newcommand{\\change}{\\def\\item{Other}}";
    expect(open(list + "\n\n" + change).view.list).toBe("bullet");
    const { paper } = createScientexSession(doc(change + "\n\\change\n\n" + list));
    expect(paper.block(paper.length - 1).protectedBlock).toBeDefined();
  });
  it("keeps unrelated changes local but does not assume list syntax after a redefinition", () => {
    const body = enumerate("\\item First", "\\item Last");
    for (const before of [
      "\\renewcommand{\\item}{Different}",
      "\\renewenvironment{enumerate}{}{}",
      "\\input{missing}\\renewcommand{\\item}{Different}",
      "\\input{missing}\\renewenvironment{enumerate}{}{}",
      "\\input{missing}\\catcode`\\|=11",
      "\\catcode\\$=12",
    ]) {
      const { paper } = createScientexSession(doc(before + "\n\n" + body));
      expect(paper.block(paper.length - 1).protectedBlock, before).toBeDefined();
    }
    const source = doc("\\let\\thefootnote\\relax\\footnote{}\n\n" + body);
    const session = createScientexSession(source);
    const { paper } = session;
    const block = paper.length - 1;
    const field = paper.block(block).fields.findIndex((item) => item.text === "Last");
    expect(paper.replace(paper.revision, { block, field, caret: 3 }, "End")).toBe(true);
    expect(session.source()).toBe(source.replace("Last", "End"));
    expect(createScientexSession(session.source()).paper.block(block)).toEqual(paper.block(block));
  });
  it.each([
    ["\\input{missing}\n", ""],
    ["", "\\input{missing}"],
    ["", "\\begin{figure}\\input{diagram}\\end{figure}"],
    ["", "\\catcode`\\|=12"],
  ])("edits a list after %s %s without guessing its numbers", (preamble, before) => {
    const body = enumerate("\\item First", "\\item Last");
    const source = doc(before + "\n\n" + body, preamble);
    const session = createScientexSession(source);
    const { paper } = session;
    const block = paper.length - 1;
    const view = paper.block(block);
    expect(view.listMarkers?.labels).toEqual(["", ""]);
    const at = { block, field: view.fields.findIndex((f) => f.text === "Last"), caret: 3 };
    expect(paper.actions!(at)).not.toContain("paragraph");
    expect(paper.replace(paper.revision, at, "End")).toBe(true);
    expect(session.source()).toBe(source.replace("Last", "End"));
    expect(paper.block(block).listMarkers?.labels).toEqual(["", ""]);
    expect(createScientexSession(session.source()).paper.block(block)).toEqual(paper.block(block));
    expect(paper.history(false)).toBe(true);
    expect(session.source()).toBe(source);
  });
  const sw = "\\newcommand{\\sw}{\\catcode37=12}";
  const gsw = "\\newcommand{\\sw}{\\global\\catcode37=12}";
  const load = "\\newcommand{\\load}{\\input{missing}}";
  const outer = (name: string) => `\\newcommand{\\outer}{\\${name}}`;
  const algo = (begin: string) => `\\newenvironment{algo}{${begin}}{}`;
  // `%` prints once its category is 12, so a list read as before would drop ` sure`.
  it.each([
    // A syntax change closes a later list wherever it runs from.
    ["a macro", sw, "\\sw", "closed"],
    ["a macro defined in the body", "", `${sw}\n\n\\sw`, "closed"],
    ["a macro calling another", sw + outer("sw"), "\\outer", "closed"],
    ["a macro beside an unread input", sw + load, "\\load\n\n\\sw", "closed"],
    ["a macro after an input in the preamble", sw + "\\input{missing}", "\\sw", "closed"],
    ["a macro with both effects", "\\newcommand{\\sw}{\\input{x}\\catcode37=12}", "\\sw", "closed"],
    ["a macro in a branch", sw, "\\ifx\\a\\b\\sw\\fi", "closed"],
    ["a macro defined in a branch", `\\ifx\\a\\b${sw}\\fi`, "\\sw", "closed"],
    ["a macro by its built name", sw, "\\csname sw\\endcsname", "closed"],
    ["a macro used in the preamble", sw + "\\sw", "", "closed"],
    ["a redefined macro", sw + "\\renewcommand{\\sw}{x}", "\\sw", "closed"],
    // A group holds it, unless something in it or in the macro escapes the group.
    ["a closed group", "", "Text {\\catcode37=12 x}", "numbered"],
    ["a closed group before an input", "", "Text {\\catcode37=12 x}\n\n\\input{x}", "blank"],
    ["a macro in a closed group", sw, "Text {\\sw x}", "numbered"],
    ["both effects in a closed group", sw + load, "Text {\\sw\\load x}", "blank"],
    ["an environment", sw + algo("\\sw"), "\\begin{algo}x\\end{algo}", "blank"],
    ["a global change in a group", gsw, "Text {\\sw x}", "closed"],
    ["a nested global change in a group", gsw + outer("sw"), "Text {\\outer x}", "closed"],
    [
      "a global change in an environment",
      gsw + algo("\\sw"),
      "\\begin{algo}x\\end{algo}",
      "closed",
    ],
    ["a macro run after its group", sw, "Text {\\aftergroup\\sw x}", "closed"],
    ["a macro used again outside", sw, "Text {\\sw x}\n\n\\sw", "closed"],
    // Unread text leaves the items readable but not their numbers.
    ["an input macro", load, "\\load", "blank"],
    ["an input macro defined in the body", "", `${load}\n\n\\load`, "blank"],
    ["an input macro calling another", load + outer("load"), "\\outer", "blank"],
    ["an input macro in a group", load, "Text {\\load}", "blank"],
    ["ordinary punctuation", "\\newcommand{\\sw}{\\catcode`\\|=12}", "\\sw", "blank"],
    // What does not run changes nothing.
    ["unused macros", sw + load, "Text", "numbered"],
    ["an unused macro and an input", sw, "\\input{missing}", "blank"],
    ["an unused macro and a preamble input", sw + "\\input{missing}", "", "blank"],
    ["a closed preamble group", "\\begingroup\\catcode37=12\\endgroup\\input{x}", "", "blank"],
    ["a name in a comment", sw, "Text % \\sw", "numbered"],
  ])("follows %s to the lists it reaches", (_, setup, before, expected) => {
    const body = enumerate("\\item First", "\\item 50% sure", "", "\\item Last");
    const { paper } = createScientexSession(doc(`${before}\n\n${body}`, `${setup}\n`));
    const { list, listMarkers, protectedBlock } = paper.block(paper.length - 1);
    const seen = protectedBlock ? "closed" : listMarkers?.labels.join("") === "" ? "blank" : list;
    expect(seen).toBe(expected === "numbered" ? "ordered" : expected);
  });
  it("keeps a list before the macro that changes syntax", () => {
    const body = enumerate("\\item First", "\\item Last");
    for (const after of ["\\sw", "\\load\n\n\\sw"])
      expect(open(`${body}\n\n${after}`, doc(`${body}\n\n${after}`, sw + load)).view.list).toBe(
        "ordered",
      );
    const between = createScientexSession(doc(`\\load\n\n${body}\n\n\\sw`, sw + load)).paper;
    expect(between.block(1).listMarkers?.labels).toEqual(["", ""]);
  });
  it.each([
    ["a macro in an item", "\\item {\\sw 50% sure}"],
    ["a change in an item", "\\item A \\catcode37=12 is 50% sure"],
    ["a change before a nested list", `\\item A\n\\catcode37=12\n\n${itemize("\\item 50% sure")}`],
  ])("closes a list that holds %s", (_, item) => {
    const body = enumerate(item, "\\item Last");
    for (const setup of [sw, `${sw}\\input{missing}`])
      expect(open(body, doc(body, `${setup}\n`)).view.protectedBlock, setup).toBeDefined();
  });
  it.each([
    ["a command", "\\item \\foo{x}", "\\foo{x}"],
    ["a command inside text", "\\item Some \\foo{x} text", "⬚"],
    ["a float", "\\item See\n\\begin{figure}\\includegraphics{a}\\end{figure}", "Figure"],
  ])("keeps the other items open beside %s", (_, item, shown) => {
    const body = itemize("\\item First", item, "\\item Last");
    const { view } = open(body);
    expect(view.protectedBlock).toBeUndefined();
    expect(view.list).toBe("bullet");
    expect(view.tree).toMatchObject({ kind: "row", items: { length: 3 } });
    // The command is marked, and named when it is the whole item.
    expect(symbols(view.tree).join("\n")).toContain(shown);
    retype(body, "First", "Changed");
    retype(body, "Last", "Changed");
  });

  it("edits link text and address segments while preserving their target and punctuation", () => {
    const body = itemize("\\item see \\url{https://a.b/c_d} now", "\\item \\hyperref[sec:a]{PM1}");
    const { view } = open(body);
    expect(view.protectedBlock).toBeUndefined();
    expect(symbols(view.tree)).toContain("_");
    expect(view.fields.map(({ text }) => text)).toEqual([
      "see ",
      "https://a.b/c",
      "d",
      " now",
      "", // outside the link at the start of the next item
      "PM1",
      "",
    ]);
    retype(body, "https://a.b/c", "https://a.b/other");
    retype(body, "PM1", "New label");
    retype(body, " now", " later");
  });

  it("keeps trailing comments out of the fields", () => {
    const body = itemize("\\item dipole % note\n more", "\\item Next");
    expect(
      open(body)
        .view.fields.map((field) => field.text)
        .join("|"),
    ).not.toContain("note");
    retype(body, " more", " less");
  });

  it("opens a child block and a display between text", () => {
    for (const [body, before, after] of [
      [itemize("\\item Text\n\\begin{quote}Said\\end{quote}", "\\item B"), "Said", "Told"],
      [itemize("\\item Text\n\\begin{tabular}{cc}aa&bb\\end{tabular}"), "bb", "cc"],
      [enumerate("\\item{ text \\begin{equation}\nx=1\n\\end{equation} more}"), " more", " less"],
    ] as const) {
      expect(open(body).view.protectedBlock).toBeUndefined();
      retype(body, before, after);
    }
  });

  it("maps fields exactly after CRLF line endings", () => {
    const body = itemize("\\item One", "\\item \\foo{x}", "\\item Two");
    const source = doc(body).replaceAll("\n", "\r\n");
    const { session, paper, field } = open(body, source);
    expect(
      paper.replace(paper.revision, { block: 0, field: field("Two"), caret: 5 }, "Three"),
    ).toBe(true);
    expect(session.source()).toBe(source.replace("Two", "Three"));
  });

  it("leaves a list closed when its setup is not understood", () => {
    for (const body of [
      "\\begin{enumerate}[series=x]\n\\item A\n\\end{enumerate}",
      "\\begin{itemize}\n\\def\\item{x}\n\\item A\n\\end{itemize}",
    ])
      expect(open(body).view.protectedBlock, body).toBeDefined();
  });
});

describe("markers", () => {
  it.each([
    [
      "item labels",
      enumerate("\\item[(a)] A", "\\item B", "\\item[\\textbf{x}] C", "\\item D"),
      ["(a)", "1.", "x", "2."],
    ],
    [
      "counter commands",
      enumerate(
        "\\setcounter{enumi}{3}",
        "\\item A",
        "\\item B \\addtocounter{enumi}{2}",
        "\\item C",
      ),
      ["4.", "5.", "8."],
    ],
    [
      "an option label beside layout options",
      "\\begin{enumerate}[label=(\\roman*),itemsep=-2mm,wide]\n\\item A\n\\item B\n\\end{enumerate}",
      ["(i)", "(ii)"],
    ],
    ["an empty label", enumerate("\\item A", "\\item[] B"), ["1.", ""]],
  ])("prints %s", (_, body, labels) => {
    expect(open(body).view.listMarkers?.labels).toEqual(labels);
  });

  it("leaves plain lists to the page", () => {
    expect(open(enumerate("\\item A", "\\item B")).view.listMarkers).toBeUndefined();
  });

  it("withholds subsequent numbers when a group can introduce an item", () => {
    for (const group of [
      "{\\bf \\item Mid}",
      "\\textcolor{blue}{\\item Mid}",
      "\\rev{\\item Mid}",
    ]) {
      const body = enumerate("\\item One", group, "\\item Last");
      const { view } = open(body);
      expect(view.listMarkers?.labels, body).toEqual(["1.", ""]);
      retype(body, "Last", "End");
    }
  });

  it("prints the markers of a nested list, also beside an unknown command", () => {
    const body = enumerate(
      "\\item A \\foo{a}",
      "\\begin{enumerate}\\setcounter{enumii}{2}",
      "\\item Inner",
      "\\item[--] Dash",
      "\\end{enumerate}",
      "\\item B",
    );
    const { view } = open(body);
    expect(view.protectedBlock).toBeUndefined();
    expect(nestedMarkers(view.tree)).toEqual([["(c)", "–"]]);
    retype(body, "Inner", "Changed");
  });
});

describe("markers by depth", () => {
  const nest = (environment: string, depth: number): string =>
    list(environment, "\\item A", ...(depth > 1 ? [nest(environment, depth - 1)] : []));

  it("prints the standard label of each level", () => {
    expect(nestedMarkers(open(nest("enumerate", 4)).view.tree)).toEqual([["(a)"], ["i."], ["A."]]);
    // The page already draws a dash at the second level of itemize.
    expect(nestedMarkers(open(nest("itemize", 4)).view.tree)).toEqual([["∗"], ["·"]]);
  });

  it("counts itemize and enumerate apart", () => {
    const body = enumerate("\\item A", itemize("\\item B", enumerate("\\item C", "\\item D")));
    expect(nestedMarkers(open(body).view.tree)).toEqual([["∙"], ["(a)", "(b)"]]);
  });

  it("keeps a level's own mark beside an item label", () => {
    const body = itemize("\\item A", itemize("\\item B", "\\item[z] C"));
    expect(nestedMarkers(open(body).view.tree)).toEqual([["–", "z"]]);
    retype(body, "B", "Changed");
  });

  const two = enumerate("\\item A", enumerate("\\item B", "\\item C"));
  it.each([
    ["\\renewcommand{\\labelenumi}{(\\theenumi)}", ["(1)"], ["(a)", "(b)"]],
    ["\\renewcommand\\theenumii{\\roman{enumii}}", undefined, ["(i)", "(ii)"]],
    ["\\def\\labelenumii{\\Alph{enumii}:}", undefined, ["A:", "B:"]],
    // A label that prints the parent's number, and one that may not run.
    ["\\renewcommand{\\labelenumii}{\\theenumi.\\theenumii}", undefined, ["", ""]],
    ["\\AtBeginDocument{\\renewcommand{\\labelenumii}{x}}", undefined, ["", ""]],
    ["\\setlist{nosep,}", undefined, ["(a)", "(b)"]],
    ["\\setlist[enumerate]{label=\\roman*),ref=\\roman*,leftmargin=*}", ["i)"], ["i)", "ii)"]],
    ["\\setlist[enumerate,2]{label=\\Alph*.}", undefined, ["A.", "B."]],
    [
      "\\setlist[enumerate,1]{label=\\Alph*.}\\setlist[enumerate]{label=\\roman*.}",
      ["A."],
      ["i.", "ii."],
    ],
    ["\\setlist[enumerate]{label=\\roman*.}\\setlist[enumerate]{nosep}", undefined, ["(a)", "(b)"]],
    ["\\setlist[enumerate]{label=\\roman*.}\\setlist*[enumerate]{nosep}", ["i."], ["i.", "ii."]],
    ["\\setlist[enumerate]{label*=\\arabic*.}", [""], ["", ""]],
    ["\\setlist[2]{label=\\Alph*.}", undefined, ["", ""]],
    ["\\setlist[itemize]{label=--}% \\setlist[enumerate]{label=x}", undefined, ["(a)", "(b)"]],
    ["\\ifdefined\\x\\setlist[enumerate]{label=\\roman*.}\\fi", [""], ["", ""]],
    ["\\newif\\ifdraft\\ifdraft\\setlist[enumerate]{label=x}\\fi", undefined, ["(a)", "(b)"]],
  ])("follows the preamble: %s", (setup, outer, inner) => {
    const { view } = open(two, doc(two, `${setup}\n`));
    expect(view.protectedBlock).toBeUndefined();
    expect(view.listMarkers?.labels).toEqual(outer);
    expect(nestedMarkers(view.tree)).toEqual([inner]);
  });

  it("follows the preamble's bullets, and leaves an unknown one blank", () => {
    const body = itemize("\\item A");
    const marks = (setup: string) => open(body, doc(body, `${setup}\n`)).view.listMarkers?.labels;
    expect(marks("\\renewcommand{\\labelitemi}{--}")).toEqual(["–"]);
    expect(marks("\\setlist[itemize]{label=$\\circ$}")).toEqual(["◦"]);
    expect(marks("\\renewcommand{\\labelitemi}{\\ding{111}}")).toEqual([""]);
  });

  it("does not guess a number a Beamer theme prints", () => {
    const body = enumerate("\\item A", enumerate("\\setcounter{enumii}{2}", "\\item B"));
    const source = `\\documentclass{beamer}\n\\begin{document}\n${body}\n\\end{document}\n`;
    expect(nestedMarkers(open(body, source).view.tree)).toEqual([[""]]);
  });
});

describe("turning a list into something else", () => {
  const at = (text: string, field: (text: string) => number) => ({
    block: 0,
    field: field(text),
    caret: 0,
  });

  it.each([
    ["a label", enumerate("\\item[(a)] First", "\\item Last")],
    ["a comment", enumerate("% why", "\\item First", "\\item Last")],
    ["a closing comment", enumerate("\\item First", "% why", "\\item Last")],
    ["setup", enumerate("\\setlength{\\itemsep}{0pt}", "\\item First", "\\item Last")],
    ["an item with no text", enumerate("\\item First", "\\item \\foo{x}", "\\item Last")],
    ["a counter", enumerate("\\setcounter{enumi}{3}", "\\item First", "\\item Last")],
    ["an option", "\\begin{enumerate}[wide]\n\\item First\n\\item Last\n\\end{enumerate}"],
  ])("does not offer paragraphs that would lose %s", (_, body) => {
    const { source, session, paper, field } = open(body);
    const point = at("First", field);
    expect(paper.actions!(point)).not.toContain("paragraph");
    expect(paper.transform!(paper.revision, point, 0, "paragraph")).toBe(false);
    expect(session.source()).toBe(source);
  });

  it.each([
    ["a readable list", "Some text"],
    ["a list with an unknown command", "Some \\foo{x} text"],
  ])("writes %s as paragraphs, and undoes it", (_, last) => {
    const body = itemize("\\item First", `\\item ${last}`);
    const { source, session, paper, field } = open(body);
    const point = at("First", field);
    expect(paper.actions!(point)).toContain("paragraph");
    expect(paper.transform!(paper.revision, point, 0, "paragraph")).toBe(true);
    const changed = doc(`First\n\n${last}`);
    expect(session.source()).toBe(changed);
    expect(createScientexSession(changed).paper.block(1).protectedBlock).toBeUndefined();
    expect(paper.history(false)).toBe(true);
    expect(session.source()).toBe(source);
  });

  it("changes the outer environment only, and keeps labels", () => {
    const inner = itemize("\\item Inner");
    const body = itemize("\\item[(a)] First", inner, "\\item Last");
    const { source, session, paper, field } = open(body);
    const point = at("Last", field);
    expect(paper.transform!(paper.revision, point, 0, "orderedList")).toBe(true);
    const changed = doc(enumerate("\\item[(a)] First", inner, "\\item Last"));
    expect(session.source()).toBe(changed);
    const reopened = createScientexSession(changed).paper.block(0);
    expect(reopened.listMarkers?.labels).toEqual(["(a)", "1."]);
    expect(paper.block(0).listMarkers).toEqual(reopened.listMarkers);
    expect(nestedMarkers(paper.block(0).tree)).toEqual(nestedMarkers(reopened.tree));
    expect(paper.history(false)).toBe(true);
    expect(session.source()).toBe(source);
  });

  it("does not renumber a list with counter commands", () => {
    const body = enumerate("\\item First", "\\setcounter{enumi}{3}", "\\item Last");
    const { source, session, paper, field } = open(body);
    const point = at("First", field);
    expect(paper.actions!(point)).not.toContain("bulletList");
    expect(paper.transform!(paper.revision, point, 0, "bulletList")).toBe(false);
    expect(session.source()).toBe(source);
  });
});

describe("splitting and joining", () => {
  it.each([
    ["a word", "One", " two"],
    ["a trailing space", "One ", "two"],
    ["an empty item", "One", ""],
    ["a padded line", "One", "  "],
    ["a formula", "One", "$x$ more"],
    ["styled text", "One ", "\\emph{two}"],
    ["an internal link", "One", "\\hyperref[id]{two}"],
    ["a reference", "One", "\\cite{two}"],
    ["literal brackets", "One", " [two]"],
  ])("splits before %s and rejoins without changing the text", (_, left, right) => {
    const { source, session, paper } = open(itemize(`  \\item ${left}${right}`, "  \\item Last"));
    let point = { block: 0, field: 0, caret: left.length };
    paper.subscribe((next) => {
      point = next;
    });
    expect(paper.transform!(paper.revision, point, point.caret, "split")).toBe(true);
    const split = session.source();
    expect(split).toContain(`${left}\n  \\item `);
    expect(paper.block(0).listMarkers?.labels).toBeUndefined();
    expect(paper.block(0).fields[point.field]?.math).toBe(false);
    expect(point.caret).toBe(0);
    expect(paper.actions!(point)).toContain("joinPrevious");
    expect(paper.transform!(paper.revision, point, 0, "joinPrevious")).toBe(true);
    expect(session.source()).toBe(source);
    expect(paper.history(false)).toBe(true);
    expect(session.source()).toBe(split);
    expect(paper.history(true)).toBe(true);
    expect(session.source()).toBe(source);
  });

  it("keeps the insertion point after an optional label on the next line", () => {
    const { session, paper, field, source } = open(
      enumerate("\\item\n  [custom] \n", "\\item End"),
    );
    expect(paper.block(0).fields.map((run) => run.text)).toEqual(["", "End"]);
    const point = { block: 0, field: field(""), caret: 1 };
    expect(paper.replace(paper.revision, point, "A")).toBe(true);
    expect(session.source()).toBe(source.replace("[custom] ", "[custom] A"));
    expect(paper.block(0).listMarkers?.labels).toEqual(["custom", "1."]);
  });

  it("keeps an empty middle item writable after Enter and Backspace", () => {
    const body = enumerate("\\item First", "\\item ", "\\item Last");
    const { session, source, paper, field } = open(body, doc(body).replaceAll("\n", "\r\n"));
    let point = { block: 0, field: field(""), caret: 0 };
    paper.subscribe((next) => {
      point = next;
    });
    expect(paper.transform!(paper.revision, point, 0, "split")).toBe(true);
    expect(paper.transform!(paper.revision, point, 0, "joinPrevious")).toBe(true);
    expect(session.source()).toBe(source);
    expect(paper.replace(paper.revision, { ...point, caret: 3 }, "שני")).toBe(true);
    expect(session.source()).toBe(source.replace("\\item \r\n", "\\item שני\r\n"));
  });

  it("keeps an item's label on the first half, and its siblings' labels", () => {
    const body = enumerate("\\item[(a)] First words", "\\item[(b)] Last");
    const { source, session, paper, field } = open(body);
    const point = { block: 0, field: field("First words"), caret: 5 };
    expect(paper.transform!(paper.revision, point, 5, "split")).toBe(true);
    expect(session.source()).toMatch(
      /\\item\[\(a\)\] First\s*\n\\item\s+words\n\\item\[\(b\)\] Last/u,
    );
    expect(paper.block(0).listMarkers?.labels).toEqual(["(a)", "1.", "(b)"]);
    expect(createScientexSession(session.source()).paper.block(0).listMarkers?.labels).toEqual([
      "(a)",
      "1.",
      "(b)",
    ]);
    expect(paper.history(false)).toBe(true);
    expect(session.source()).toBe(source);
  });

  it.each([
    ["a label", enumerate("\\item First", "\\item[(b)] Last")],
    ["a comment", enumerate("\\item First", "% why", "\\item Last")],
  ])("does not offer a join that would lose %s", (_, body) => {
    const { source, session, paper, field } = open(body);
    const end = { block: 0, field: field("First"), caret: 5 };
    const start = { block: 0, field: field("Last"), caret: 0 };
    expect(paper.actions!(end)).not.toContain("joinNext");
    expect(paper.actions!(start)).not.toContain("joinPrevious");
    expect(paper.transform!(paper.revision, end, 5, "joinNext")).toBe(false);
    expect(paper.transform!(paper.revision, start, 0, "joinPrevious")).toBe(false);
    expect(session.source()).toBe(source);
  });

  it.each([
    ["a labelled item", enumerate("\\item First", "\\item[(b)] ")],
    ["a list with a comment", enumerate("% why", "\\item ")],
    ["a list with a counter", enumerate("\\setcounter{enumi}{3}", "\\item ")],
  ])("does not leave %s by deleting it", (_, body) => {
    const { source, session, paper } = open(body);
    const point = { block: 0, field: paper.block(0).fields.length - 1, caret: 0 };
    expect(paper.actions!(point)).not.toContain("split");
    expect(paper.transform!(paper.revision, point, 0, "split")).toBe(false);
    expect(session.source()).toBe(source);
  });

  it("splits and rejoins an item beside an unreadable one", () => {
    const body = itemize("\\item First words", "\\item \\foo{x}", "\\item Last");
    const { source, session, paper, field } = open(body);
    const point = { block: 0, field: field("First words"), caret: 5 };
    expect(paper.actions!(point)).toContain("split");
    expect(paper.transform!(paper.revision, point, 5, "split")).toBe(true);
    expect(session.source()).toMatch(/\\item First\s*\n\\item\s+words\n\\item \\foo\{x\}/u);
    expect(paper.block(0).tree).toMatchObject({ items: { length: 4 } });
    const second = { block: 0, field: field("words"), caret: 0 };
    expect(paper.transform!(paper.revision, second, 0, "joinPrevious")).toBe(true);
    expect(paper.block(0).tree).toMatchObject({ items: { length: 3 } });
    expect(paper.history(false)).toBe(true);
    expect(paper.history(false)).toBe(true);
    expect(session.source()).toBe(source);
  });

  it.each([
    ["a footnote", itemize("\\item Text\\footnote{Some note} end"), "Some note"],
    ["bold text", itemize("\\item Text \\textbf{Some note} end"), "Some note"],
    ["a quotation", itemize("\\item Text\n\\begin{quote}Some note\\end{quote}"), "Some note"],
  ])("never writes an item inside %s", (_, body, text) => {
    const { source, session, paper, field } = open(body);
    const point = { block: 0, field: field(text), caret: 4 };
    expect(paper.actions!(point) ?? []).not.toContain("split");
    expect(paper.transform!(paper.revision, point, 4, "split")).toBe(false);
    expect(session.source()).toBe(source);
  });

  it("refuses an edit made against an older revision", () => {
    const body = itemize("\\item First", "\\item \\foo{x}");
    const { source, session, paper, field } = open(body);
    const point = { block: 0, field: field("First"), caret: 2 };
    const stale = paper.revision;
    expect(paper.replace(stale, point, "Firsts")).toBe(true);
    const changed = session.source();
    expect(changed).not.toBe(source);
    expect(paper.transform!(stale, point, 2, "split")).toBe(false);
    expect(session.source()).toBe(changed);
  });
});
