import { createScientexSession } from "@scientfactory/scientex";
import { expect, it } from "vite-plus/test";

function openTable(body: string) {
  const source = `\\documentclass{article}\n\\begin{document}\n\\begin{table}\n${body}\n\\end{table}\n\\end{document}`;
  const session = createScientexSession(source);
  const { paper } = session;
  const view = paper.block(0);
  const point = (text: string, caret = 0) => {
    const field = paper.block(0).fields.findIndex((f) => f.text === text);
    expect(field, text).toBeGreaterThanOrEqual(0);
    return { block: 0, field, caret };
  };
  return { paper, source, session, view, point };
}

const grid = "\\begin{tabular}{cc}a&b\\end{tabular}";

const second = "\\begin{tabular}{cc}ee&ff\\\\ gg&hh\\end{tabular}";

const numeric = "\\begin{tabular}{lS}drug & 123\\\\ control & 456\\end{tabular}";

it.each([numeric, grid + "\\quad" + numeric, numeric + "\\quad" + grid])(
  "checks the destination column for every way of replacing a number in %s",
  (body) => {
    const { source, session, paper, point } = openTable(body);
    const start = point("123"),
      end = point("123", 3);
    const version = paper.revision;
    expect(paper.replace(version, end, "3.0.1")).toBe(false);
    expect(paper.paste!(version, start, end, { plain: "3.0.1" })).toBe(false);
    expect(paper.paste!(version, start, end, { plain: "x", markup: "3.0.1" })).toBe(false);
    const top = point("drug"),
      bottom = point("456", 3);
    expect(paper.replaceCells!(version, top, bottom, "first\t1.2\nsecond\t3.0.1")).toBe(false);
    expect(session.source()).toBe(source);
    expect(paper.revision).toBe(version);
    expect(paper.replaceCells!(version, top, bottom, "first\t1.2\nsecond\t3.0")).toBe(true);
    expect(session.source()).toContain("first & 1.2\\\\ second & 3.0");
    expect(paper.history(false)).toBe(true);
    expect(session.source()).toBe(source);
    if (body.includes(grid)) {
      expect(paper.replace(paper.revision, point("b"), "3.0.1")).toBe(true);
      expect(session.source()).toBe(source.replace("a&b", "a&3.0.1"));
    }
  },
);

it.each([
  "Scores lie in [0, 1).",
  "Scores: \\textbf{Range} [0, 1).",
  "Scores: \\textit{p} [0, 1).",
  "Scores: \\{a\\} [0, 1).",
  "Smith et al.\\ (2020) report values.",
  "Smith et al.\\\n(2020) report values.",
  "Scores\\quad agree.",
  "Scores\\hspace{1em}agree.",
  "Scores\\label{tab:score} agree.",
])("keeps a table note in one paragraph for %s", (sentence) => {
  const { source, session, paper, view, point } = openTable(grid + sentence);
  expect(view.table?.annotations?.get(1)).toHaveLength(1);
  const field = view.fields.findIndex((f) => /Scores|Smith/u.test(f.text));
  expect(field).toBeGreaterThanOrEqual(0);
  const old = view.fields[field]!.text;
  expect(paper.replace(paper.revision, point(old, 1), "X" + old)).toBe(true);
  expect(session.source()).toBe(source.replace(sentence, "X" + sentence));
  expect(paper.history(false)).toBe(true);
  expect(session.source()).toBe(source);
});

it.each(["quote", "raggedright", "tablenotes", "tabbing", "tikzpicture"])(
  "keeps a complete %s environment separate from both adjacent tables",
  (name) => {
    const environment = `\\begin{${name}}Between\\end{${name}}`;
    const { view, paper, session, source, point } = openTable(grid + environment + second);
    expect(view.table?.annotations?.get(1)).toMatchObject([{ chip: true, text: environment }]);
    expect(paper.replace(paper.revision, point("ee"), "New")).toBe(true);
    expect(session.source()).toBe(source.replace("ee&ff", "New&ff"));
    expect(paper.history(false)).toBe(true);
    expect(session.source()).toBe(source);
  },
);

it.each([" % both arms\n", "{}", "\\label{group}", "\\rule{0pt}{2ex}", " suffix"])(
  "keeps the column span and the following column with %s after a header",
  (tail) => {
    const { view, paper, session, source, point } = openTable(
      `\\begin{tabular}{lccc} & \\multicolumn{2}{r}{Treatment}${tail}&Control \\\\ & Low & High & None \\end{tabular}`,
    );
    expect(view.table?.cells[0]).toMatchObject([
      { column: 0 },
      { column: 1, colSpan: 2, alignment: "right" },
      { column: 3 },
    ]);
    if (tail.includes("%")) {
      expect(paper.replace(paper.revision, point("Treatment"), "Arms")).toBe(true);
      expect(session.source()).toBe(source.replace("Treatment", "Arms"));
      expect(paper.history(false)).toBe(true);
    }
    expect(paper.replace(paper.revision, point("Control"), "Placebo")).toBe(true);
    expect(session.source()).toBe(source.replace("Control", "Placebo"));
  },
);

it.each(["", "\\rowcolor{gray}", "\\rowcolor[rgb]{.5,.5,.5}[1pt]"])(
  "preserves leading stars and brackets during rectangular paste after %s",
  (color) => {
    const { source, paper, session, point } = openTable(second.replace("gg", color + "gg"));
    expect(
      paper.replaceCells!(paper.revision, point("ee"), point("hh", 2), "A\tB\n[1] x\t*y"),
    ).toBe(true);
    expect(session.source()).toBe(source.replace("ee&ff", "A&B").replace("gg&hh", "{[1] x}&*y"));
    expect(paper.block(0).fields.map((f) => f.text)).toEqual(["A", "B", "[1] x", "*y"]);
    expect(paper.history(false)).toBe(true);
    expect(session.source()).toBe(source);
  },
);

it("does not add redundant guards to an existing optional row break or an ordinary cell", () => {
  const { source, paper, session, point } = openTable(second.replace("\\\\", "\\\\[3pt]"));
  for (const word of ["gg", "hh"]) {
    expect(paper.replace(paper.revision, point(word, 2), "[2]")).toBe(true);
    expect(session.source()).toBe(source.replace(word, "[2]"));
    expect(paper.history(false)).toBe(true);
  }
});

it.each([
  ["row break", "\\\\", "[1] x"],
  ["row break before a star", "\\\\", "*x"],
  ["starred row break", "\\\\*", "[1] x"],
  ["row break before a comment", "\\\\ % keep\n", "*"],
  ["named row break", "\\tabularnewline", "[1] x"],
  ["booktabs rule", "\\\\ \\midrule", "[1] x"],
  ["rule spacing", "\\\\ \\addlinespace", "[1] x"],
  ["colored row", "\\\\ \\rowcolor{gray}", "[1] x"],
  ["color with one overhang", "\\\\ \\rowcolor[rgb]{.5,.5,.5}[1pt]", "[1] x"],
  ["note after a line break", "", "[1] x"],
  ["star in a note", "", "*"],
])(
  "keeps text after a %s literal across typing, paste and selection replacement",
  (_, prefix, text) => {
    const body = prefix ? second.replace("\\\\ gg", prefix + " Original") : grid + "\\\\ Original";
    const { source, paper, session, point } = openTable(body);
    const start = point("Original");
    const end = point("Original", "Original".length);
    for (const [kind, apply] of [
      ["selection", () => paper.replaceSelection!(paper.revision, start, end, text)],
      ["typing", () => paper.replace(paper.revision, { ...start, caret: text.length }, text)],
      ["plain paste", () => paper.paste!(paper.revision, start, end, { plain: text })],
      ["rich paste", () => paper.paste!(paper.revision, start, end, { plain: text, markup: text })],
    ] as const) {
      expect(apply(), kind).toBe(true);
      const saved = session.source();
      expect(
        [source.replace("Original", `{${text}}`), source.replace("Original", `{}${text}`)],
        kind,
      ).toContain(saved);
      const reopened = createScientexSession(saved).paper.block(0);
      expect(reopened, kind).toEqual(paper.block(0));
      expect(reopened.fields[start.field]?.text, kind).toBe(text);
      expect(paper.history(false)).toBe(true);
      expect(session.source()).toBe(source);
    }
  },
);

it("does not extend a multirow into a sibling grid or allow deletion of the whole float from a cell", () => {
  const { source, view, session, point, paper } = openTable(
    grid.replace("a&b", "\\multirow{2}{*}{a}&b") + second,
  );
  expect(view.table?.cells[0]?.[0]?.rowSpan).toBe(1);
  expect(view.table?.cells[1]).toHaveLength(2);
  expect(paper.transform!(paper.revision, point("ee"), 0, "deleteTable")).toBe(false);
  expect(session.source()).toBe(source);
});

it("checks protected cells in the target grid only", () => {
  const locked = second.replace("ee&ff", "ee&\\verb|ff|");
  const { source, paper, point, session } = openTable(second.replace("ee", "first") + locked);
  expect(paper.transform!(paper.revision, point("ee"), 0, "deleteRow")).toBe(false);
  expect(session.source()).toBe(source);
  expect(paper.transform!(paper.revision, point("first"), 0, "deleteRow")).toBe(true);
  expect(session.source()).toBe(source.replace("first&ff\\\\", ""));
});
it.each([
  ["alignRight", "ee", "{cc}ee", "{rc}ee", "ee"],
  ["deleteRow", "gg", "gg&hh", "", "ee"],
  ["deleteColumn", "ff", "{cc}ee&ff\\\\ gg&hh", "{c}ee\\\\ gg", "ee"],
  ["addRow", "ee", "ee&ff\\\\", "ee&ff\\\\\n & \\\\", ""],
] as const)(
  "applies %s and restores the caret in the selected subtable",
  (action, where, prior, result, focused) => {
    const subtable = (name: string, body: string) =>
      `\\begin{subtable}{.4\\linewidth}\\caption{${name}}${body}\\end{subtable}`;
    const { paper, session, source, point } = openTable(
      subtable("Left", grid) + subtable("Right", second),
    );
    let focus = -1;
    paper.subscribe((p) => {
      focus = p.field;
    });
    const at = point(where);
    expect(paper.transform!(paper.revision, at, 0, action)).toBe(true);
    const changed = source.replace(prior, result);
    expect(session.source()).toBe(changed);
    expect(focus).toBeGreaterThan(point("Right").field);
    expect(paper.block(0).fields[focus]?.text).toBe(focused);
    expect(paper.history(false)).toBe(true);
    expect(focus).toBe(at.field);
    expect(session.source()).toBe(source);
    expect(paper.history(true)).toBe(true);
    expect(session.source()).toBe(changed);
  },
);

it.each([
  ["cc", "cc\\\\"],
  ["ee", "ee\\\\"],
] as const)("keeps intentional empty rows when deleting %s", (text, removed) => {
  const table = (rows: string) => `\\begin{tabular}{c}${rows}\\end{tabular}`;
  const { source, session, paper, point } = openTable(
    table("aa\\\\ \\\\ cc\\\\") + table("ee\\\\ gg"),
  );
  expect(paper.transform!(paper.revision, point(text), 0, "deleteRow")).toBe(true);
  expect(session.source()).toBe(source.replace(removed, ""));
  expect(paper.history(false)).toBe(true);
  expect(session.source()).toBe(source);
});

it("merges and splits inside the selected grid, even beside a single-row grid", () => {
  const { source, session, paper, point } = openTable(grid + second);
  expect(paper.actions!(point("a"))).not.toContain("deleteRow");
  expect(paper.transform!(paper.revision, point("ee"), 0, "mergeRight")).toBe(true);
  expect(session.source()).toContain(grid + "\\begin{tabular}{cc}\\multicolumn{2}");
  expect(paper.block(0).table?.cells[1]?.[0]?.colSpan).toBe(2);
  const target = paper.block(0).fields.findIndex((field) => field.text.startsWith("ee"));
  expect(
    paper.transform!(paper.revision, { block: 0, field: target, caret: 0 }, 0, "unmerge"),
  ).toBe(true);
  expect(paper.block(0).table?.cells[1]).toHaveLength(2);
  expect(paper.history(false) && paper.history(false)).toBe(true);
  expect(session.source()).toBe(source);
});

it.each([
  ["\\begin{minipage}{5cm}", "\\end{minipage}"],
  ["\\begin{tcolorbox}", "\\end{tcolorbox}"],
  ["\\begin{multicols}{2}", "\\end{multicols}"],
  ["\\fbox{\\parbox{5cm}{", "}}"],
])("does not splice away cell or row boundaries in %s", (start, end) => {
  const source = `\\documentclass{article}\n\\begin{document}\n${start}${grid.replace("a&b", "a&b\\\\c&d")}${end}\n\\end{document}`;
  const session = createScientexSession(source);
  const { paper } = session;
  const fields = paper.block(0).fields.map((field) => field.text);
  expect(fields).toEqual(["a", "b", "c", "d"]);
  const point = (field: number, caret: number) => ({ block: 0, field, caret });
  for (const from of [0, 1]) {
    expect(paper.replaceSelection!(paper.revision, point(from, 0), point(from + 1, 1), "")).toBe(
      false,
    );
    expect(session.source()).toBe(source);
  }
  expect(paper.replaceSelection!(paper.revision, point(2, 0), point(2, 1), "Third")).toBe(true);
  expect(session.source()).toBe(source.replace("c&d", "Third&d"));
  expect(paper.history(false)).toBe(true);
  expect(session.source()).toBe(source);
});

it.each([
  ["\\color{red}\\begin{center}", "\\end{center}"],
  ["\\resizebox{\\linewidth}{!}{\\begin{threeparttable}", "\\end{threeparttable}}"],
  ["\\begin{adjustbox}{width=\\linewidth}", "\\end{adjustbox}\\vspace{1pt}"],
  ["\\begin{small}\\begin{sc}", "\\end{sc}\\end{small}"],
])("keeps notes and cells editable through %s", (before, after) => {
  const body =
    before +
    "\\caption{Top}" +
    grid +
    "\\begin{tablenotes}\\item[$^{a}$] Value\\end{tablenotes}" +
    after;
  const { paper, source, session, point, view } = openTable(body);
  expect(view.table?.annotations?.get(1)).toMatchObject([
    { kind: "row", items: [{ text: "ᵃ " }, expect.anything()] },
  ]);
  for (const text of ["Top", "a", "Value"]) {
    expect(paper.replace(paper.revision, point(text), "Y")).toBe(true);
    expect(session.source()).toBe(
      text === "a" ? source.replace("a&b", "Y&b") : source.replace(text, "Y"),
    );
    expect(paper.history(false)).toBe(true);
    expect(session.source()).toBe(source);
  }
});

it("ends a note at its wrapper, even with further layout or a hidden comment", () => {
  const body =
    "\\tabletypesize{\\small}\\caption{Top}" +
    grid +
    "{\\footnotesize Note here}" +
    "\\begin{minipage}{.8\\linewidth}More text\\end{minipage}\\vspace{2pt}" +
    "\\begin{comment}Hidden\\end{comment}";
  const { view, paper, point, session, source } = openTable(body);
  expect(view.table?.annotations?.get(1)).toHaveLength(2);
  expect(view.fields.map((f) => f.text)).toEqual(["Top", "a", "b", "Note here", "More text"]);
  expect(paper.replace(paper.revision, point("More text"), "Y")).toBe(true);
  expect(session.source()).toBe(source.replace("More text", "Y"));
});

it("keeps adjacent subtables and their captions isolated", () => {
  const panel = (name: string) =>
    "\\begin{subtable}[t]{.47\\linewidth}\\caption{" + name + "}" + grid + "\\end{subtable}";
  const body = panel("Left") + "\\\\~\\quad\\vskip 2pt plus 1pt " + panel("Right");
  const { view, paper, point, session, source } = openTable(body);
  expect(view.table?.cells).toHaveLength(2);
  expect(view.fields.map((f) => f.text)).toEqual(["Left", "a", "b", "Right", "a", "b"]);
  expect(view.table?.annotations?.get(0)).toHaveLength(1);
  expect(view.table?.annotations?.get(1)).toHaveLength(1);
  expect(paper.replaceSelection!(paper.revision, point("Left"), point("Right"), "")).toBe(false);
  expect(paper.replace(paper.revision, point("Right"), "Y")).toBe(true);
  expect(session.source()).toBe(source.replace("Right", "Y"));
  expect(paper.history(false)).toBe(true);
  expect(session.source()).toBe(source);
});

it("opens the printed argument of a formatting macro, never a hidden copy", () => {
  for (const [definition, printed] of [
    ["\\textsf{\\textbf{#1}}", true],
    ["#1\\xspace", true],
    ["\\phantom{#1}", false],
    ["#1#1", false],
  ] as const) {
    const source =
      "\\documentclass{article}\n\\newcommand{\\Rev}[1]{" +
      definition +
      "}\n\\begin{document}\n\\begin{table}\\Rev{\\caption{Title}" +
      grid +
      "}\\end{table}\n\\end{document}";
    const session = createScientexSession(source);
    const { paper } = session;
    const field = paper.block(0).fields.findIndex((f) => f.text === "Title");
    expect(field >= 0, definition).toBe(printed);
    if (printed) {
      expect(paper.replace(paper.revision, { block: 0, field, caret: 0 }, "Result")).toBe(true);
      expect(session.source()).toBe(source.replace("Title", "Result"));
      expect(paper.history(false)).toBe(true);
    }
    expect(session.source()).toBe(source);
  }
});

it("keeps math spacing, labels, and delayed placement outside an edited cell", () => {
  const source =
    "\\documentclass{article}\n\\begin{document}\n\\afterpage{\\clearpage\\begin{landscape}" +
    "\\begin{table}\\def~{\\hphantom{0}}" +
    grid +
    "\\begin{description}\\item[\\textdagger] Value $a\\quad b$\\end{description}" +
    "\\end{table}\\end{landscape}\\clearpage}\n\\end{document}";
  const session = createScientexSession(source);
  const { paper } = session;
  const view = paper.block(0);
  expect(view.table?.annotations?.get(1)).toMatchObject([
    { kind: "row", items: [{ text: "† " }, expect.anything()] },
  ]);
  const field = view.fields.findIndex((f) => f.cell?.column === 1);
  expect(paper.replace(paper.revision, { block: 0, field, caret: 0 }, "New")).toBe(true);
  expect(session.source()).toBe(source.replace("a&b", "a&New"));
});

it.each([
  ["tabular*", "{5cm}"],
  ["tabularx", "{\\linewidth}"],
  ["tabulary", "{6cm}"],
  ["tabular", ""],
])(
  "reads the second %s separately, even when structural edits to the first are unsafe",
  (env, width) => {
    const first = "\\begin{tabular}{c>{\\raggedright}p{2cm}}a&b\\\\c&d\\end{tabular}";
    const body = first + ` Between \\begin{${env}}${width}{cc}e&f\\end{${env}}`;
    const { paper, source, session, view, point } = openTable(body);
    expect(view.table?.cells).toHaveLength(3);
    expect(view.table?.annotations?.has(2)).toBe(true);
    expect(view.fields.filter((f) => f.cell).map((f) => f.text)).toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
      "f",
    ]);
    expect(paper.replace(paper.revision, point("f", 1), "z")).toBe(true);
    expect(session.source()).toBe(source.replace("e&f", "e&z"));
    expect(paper.history(false)).toBe(true);
    expect(session.source()).toBe(source);
  },
);

it("allows local formatting edits without letting the range escape its cell or note", () => {
  const body =
    "\\caption{Top}" +
    grid.replace("a&", "\\textbf{First} cell&") +
    "\\begin{tablenotes}\\item[a] \\emph{One} note\\item[b] Two\\end{tablenotes}";
  const { paper, source, session, point } = openTable(body);
  for (const [start, end] of [
    ["Top", "First"],
    [" cell", "b"],
    ["b", "One"],
    [" note", "Two"],
  ] as const) {
    expect(
      paper.replaceSelection!(paper.revision, point(start, start.length), point(end), "X"),
    ).toBe(false);
    expect(session.source()).toBe(source);
  }
  for (const [start, end, prior] of [
    ["First", " cell", "\\textbf{First} cell"],
    ["One", " note", "\\emph{One} note"],
  ] as const) {
    expect(
      paper.replaceSelection!(paper.revision, point(start), point(end, end.length), "New"),
    ).toBe(true);
    expect(session.source()).toBe(source.replace(prior, "New"));
    expect(paper.history(false)).toBe(true);
    expect(session.source()).toBe(source);
  }
});

it("does not replace a containing block, hidden branch or macro argument with its grid", () => {
  const grid = "\\begin{tabular}{c}Secret\\end{tabular}";
  for (const body of [
    "\\begin{unknown}Before " + grid + " After\\end{unknown}",
    "\\begin{table}\\iffalse " + grid + "\\fi\\end{table}",
    "\\begin{table}\\phantom{" + grid + "}\\end{table}",
    "\\begin{table}\\begin{hidden}" + grid + "\\end{hidden}\\end{table}",
    "\\begin{table}\\caption{" + grid + "}\\end{table}",
    "\\begin{table}\\captionof{table}{" + grid + "}\\end{table}",
    "\\begin{table}\\caption{Title}\\foo[opt]{" + grid + "}\\end{table}",
    "\\begin{table}\\foo*[opt][" + grid + "]\\end{table}",
    "\\begin{table}\\begin{unknown}" + grid + "\\end{unknown}\\end{table}",
    "\\begin{table}" + grid.replace("Secret", "\\iffalse Secret\\fi Shown") + "\\end{table}",
  ]) {
    const src = "\\documentclass{article}\n\\begin{document}\n" + body + "\n\\end{document}";
    const s = createScientexSession(src);
    expect(s.paper.block(0).table, body).toBeUndefined();
    expect(
      s.paper.block(0).fields.some((f) => f.text === "Secret"),
      body,
    ).toBe(false);
    expect(s.source()).toBe(src);
  }
});

it.each([
  "\\endhead",
  "\\midrule\\endfirsthead\r\nRepeat&Labels\\\\\\endhead\r\n\\bottomrule\\endlastfoot",
])("retains editable body cells after a wrapped longtable header (%#)", (marker) => {
  const source = [
    "\\documentclass{beamer}",
    "\\begin{document}",
    "\\begin{frame}",
    "\\begin{longtable}{ll}",
    "A&B\\\\" + marker,
    "\\multirow{2}{*}{North}&12\\\\\\cline{2-2}",
    "&13\\\\",
    "\\end{longtable}",
    "\\end{frame}",
    "\\end{document}",
  ].join("\r\n");
  const session = createScientexSession(source);
  const paper = session.paper;
  const block = paper.block(0);
  const item = block.slide?.items.find((part) => part.kind === "block" && part.block.table);
  const table = item?.kind === "block" ? item.block.table : block.table;
  expect(table?.cells).toHaveLength(3);
  if (marker.includes("endlastfoot")) {
    expect(table?.rules?.[1]).toBe("thin");
    expect(table?.rules?.[3]).toBe("thick");
  }
  expect(table?.cells[1]?.[0]?.rowSpan).toBe(2);
  expect(table?.cells[2]?.map((c) => c.column)).toEqual([1]);
  expect(table?.spacing?.[2]?.partial).toMatchObject([{ first: 1, last: 1 }]);
  expect(block.fields.map((f) => f.text)).toEqual(["A", "B", "North", "12", "13"]);
  const point = { block: 0, field: 4, caret: 2 };
  expect(paper.selection!(0, { ...point, caret: 0 }, point)).toBe("13");
  expect(paper.replace(0, point, "19")).toBe(true);
  expect(session.source()).toBe(source.replace("&13", "&19"));
  expect(paper.history(false)).toBe(true);
  expect(session.source()).toBe(source);
});
