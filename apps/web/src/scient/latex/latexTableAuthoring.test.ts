import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import {
  applyLatexVisualDocumentChange,
  latexTableInlineContent,
  latexVisualTablePresentation,
  latexVisualTableCellsClipboard,
  latexVisualTableSource,
  projectLatexVisualDocument,
  serializeLatexVisualBlock,
} from "./latexVisualDocument";
import {
  editLatexTable,
  latexTableCaptionSlot,
  latexTableColumnTypes,
  type LatexTableAction,
  latexTableRulePresentation,
} from "./latexTableAuthoring";

// Real-world tables open in Visual; an accepted edit changes only the bytes the
// person changed, and no-change saves are byte-identical.

const r = String.raw;
const document = (body: string, preamble = "", eol = "\n") =>
  [
    "\\documentclass{article}",
    ...(preamble ? [preamble] : []),
    "\\begin{document}",
    "Before the table.",
    "",
    body,
    "",
    "After the table.",
    "\\end{document}",
  ].join(eol);

function nodes(node: JSONContent): JSONContent[] {
  return [node, ...(node.content ?? []).flatMap(nodes)];
}

function tableOf(doc: JSONContent): JSONContent {
  const table = nodes(doc).find((node) => node.attrs?.kind === "table");
  if (!table) throw new Error(`no table: ${JSON.stringify(nodes(doc).map((n) => n.type))}`);
  return table;
}

function open(source: string) {
  const projection = projectLatexVisualDocument(source);
  expect(projection.rawBlocks).toBe(0);
  const table = tableOf(projection.content);
  expect(table.attrs?.editable).toBe(true);
  return { projection, table };
}

/** Applies `action` to the projected document and returns the accepted source, or null. */
function edit(source: string, action: (table: JSONContent, doc: JSONContent) => void) {
  const projection = projectLatexVisualDocument(source);
  const doc = structuredClone(projection.content);
  expect(applyLatexVisualDocumentChange(source, projection, structuredClone(doc))?.source).toBe(
    source,
  );
  action(tableOf(doc), doc);
  const change = applyLatexVisualDocumentChange(source, projection, doc);
  if (change) expect(applyDocumentSourcePatches(source, change.edit.patches)).toBe(change.source);
  return change?.source ?? null;
}

/** What a cell's nested field writes back after appending `suffix` to its last text run. */
function appended(value: string, suffix = "X"): string {
  const content = latexTableInlineContent(value);
  if (!content) throw new Error(`not an inline field: ${value}`);
  const paragraph = structuredClone({ type: "paragraph", content });
  const run = nodes(paragraph).findLast((node) => node.text !== undefined);
  if (run) run.text += suffix;
  else paragraph.content.push({ type: "text", text: suffix });
  return serializeLatexVisualBlock(paragraph)!;
}

function typeInCell(source: string, row: number, column: number) {
  return edit(source, (table) => {
    table.attrs!.rows[row][column] = appended(table.attrs!.rows[row][column]);
  });
}

/** A toolbar operation runs on the table's own source and must reopen in Visual. */
function control(
  source: string,
  action: LatexTableAction,
  bounds = { firstRow: 0, lastRow: 0, firstColumn: 0, lastColumn: 0 },
) {
  const { table } = open(source);
  const raw = String(table.attrs!.raw);
  const result = editLatexTable(raw, bounds, action);
  if ("error" in result) throw new Error(result.error);
  const next = source.replace(raw, result.source);
  open(next);
  return next;
}

describe("row endings and rules", () => {
  const endings = [
    ["a spacing option", r`\\[8pt]`],
    ["a spaced spacing option", r`\\ [2pt]`],
    ["a starred row break", r`\\*`],
    ["a starred break with spacing", r`\\*[1ex]`],
    ["\\tabularnewline", r`\tabularnewline`],
    ["a trailing comment", r`\\ % first row`],
    ["spacing and a comment", r`\\[3pt]% note`],
  ] as const;
  const cases = ["\n", "\r\n"].flatMap((eol) =>
    endings.map(([name, ending]) => {
      const body = ["\\begin{tabular}{ll}", `A & B${ending}`, "C & D\\\\", "\\end{tabular}"].join(
        eol,
      );
      return {
        name: `${name} (${JSON.stringify(eol)})`,
        ending,
        eol,
        source: document(body, "", eol),
      };
    }),
  );
  it.each(cases)("reads $name as part of its row", ({ source, ending }) => {
    expect(open(source).table.attrs?.rows).toEqual([
      ["A", "B"],
      ["C", "D"],
    ]);
    expect(typeInCell(source, 1, 0)).toBe(source.replace("C &", "CX &"));
    expect(typeInCell(source, 0, 1)).toBe(source.replace("B" + ending, "BX" + ending));
  });
  it.each(cases)("adds a row next to $name without moving it", ({ source, ending, eol }) => {
    expect(control(source, { kind: "row", operation: "insert-after" })).toBe(
      source.replace(`A & B${ending}${eol}`, `A & B${ending}${eol} & \\\\${eol}`),
    );
    const second = { firstRow: 1, lastRow: 1, firstColumn: 0, lastColumn: 0 };
    expect(control(source, { kind: "row", operation: "insert-before" }, second)).toBe(
      source.replace(`${eol}C & D`, `${eol} & \\\\${eol}C & D`),
    );
  });

  it("deletes a row with its spacing option and keeps the line structure", () => {
    const body = "\\begin{tabular}{ll}\n  A & B\\\\[8pt]\n  C & D\\\\\n\\end{tabular}";
    const source = document(body);
    expect(control(source, { kind: "row", operation: "delete" })).toBe(
      source.replace("  A & B\\\\[8pt]\n", ""),
    );
    expect(control(source, { kind: "row", operation: "insert-after" })).toBe(
      source.replace("[8pt]\n", "[8pt]\n   & \\\\\n"),
    );
  });

  it("adds a row after a final row that has no row break", () => {
    const source = document("\\begin{tabular}{ll}\nA & B\\\\\nC & D\n\\end{tabular}");
    expect(
      control(
        source,
        { kind: "row", operation: "insert-after" },
        {
          firstRow: 1,
          lastRow: 1,
          firstColumn: 0,
          lastColumn: 0,
        },
      ),
    ).toBe(source.replace("C & D\n", "C & D\\\\\n & \n"));
  });

  it("keeps the row break of a row added after a one-column final row without one", () => {
    const source = document("\\begin{tabular}{l}\na\n\\end{tabular}");
    const added = control(source, { kind: "row", operation: "insert-after" });
    expect(added).toBe(source.replace("a\n", "a\\\\\n\\\\\n"));
    expect(open(added).table.attrs?.rows).toEqual([["a"], [""]]);
  });

  const booktabs = r`\begin{tabular}{lcc}
\toprule[1.5pt]
 & \multicolumn{2}{c}{Dose} \\
\cmidrule(lr){2-3}
Group & Low & High \\
\midrule
Control & 1.0 & 2.0 \\
\addlinespace
	Treated & 1.5 & 2.5 \\
\addlinespace[3pt]
Other & 3 & 4 \\
\specialrule{.1em}{.05em}{.05em}
\bottomrule
\end{tabular}`;
  it("opens booktabs spacing, trimmed partial rules and rule widths", () => {
    const source = document(booktabs, "\\usepackage{booktabs}");
    const { table } = open(source);
    expect(table.attrs?.rows.map((row: string[]) => row[0])).toEqual([
      "",
      "Group",
      "Control",
      "Treated",
      "Other",
    ]);
    const layout = table.attrs?.sourceMeta.tableLayout;
    expect(layout[1][1].top).toBe(true);
    expect(layout[1][0].top).toBe(false);
    expect(typeInCell(source, 3, 0)).toBe(source.replace("\tTreated", "\tTreatedX"));
    expect(typeInCell(source, 4, 2)).toBe(source.replace("Other & 3 & 4", "Other & 3 & 4X"));
  });

  it("opens \\hhline and \\noalign rows", () => {
    const body =
      "\\begin{tabular}{|l|l|}\n\\hhline{|-|-|}\nA & B\\\\\n\\noalign{\\smallskip}\nC & D\\\\\n\\hline\\hline\n\\end{tabular}";
    const source = document(body, "\\usepackage{hhline}");
    expect(open(source).table.attrs?.rows).toEqual([
      ["A", "B"],
      ["C", "D"],
    ]);
    expect(typeInCell(source, 1, 1)).toBe(source.replace("C & D", "C & DX"));
  });

  it("leaves the table byte-identical when a neighbouring paragraph changes", () => {
    const source = document(booktabs, "\\usepackage{booktabs}");
    const changed = edit(source, (_table, doc) => {
      const paragraph = doc.content!.find((node) => node.type === "paragraph")!;
      paragraph.content![0]!.text += " More.";
    });
    expect(changed).toBe(source.replace("Before the table.", "Before the table. More."));
  });
});

describe("cells the field cannot edit", () => {
  const lockedCells = [
    ["an unknown command", r`\cmd{dpkg -l}`],
    ["a nested tabular", r`\begin{tabular}{@{}c@{}}a\\b\end{tabular}`],
    ["\\makecell", r`\makecell{Two\\lines}`],
    ["a comment inside the text", "Beta% note\n  next"],
    ["a box command", r`\vtop{\hbox{\strut MTX}\hbox{\strut Dex}}`],
  ] as const;
  it.each(lockedCells)("opens the table and locks only the cell with %s", (_name, cell) => {
    for (const eol of ["\n", "\r\n"]) {
      const body = [
        "\\begin{tabular}{lll}",
        "\\hline",
        `Name & ${cell} & Value\\\\`,
        "\tOther & Plain & 12\\\\",
        "\\end{tabular}",
      ].join(eol);
      const source = document(body, "\\usepackage{makecell}", eol);
      const { table } = open(source);
      expect(table.attrs?.sourceMeta.lockedCells[0][1]).toBe(cell);
      expect(table.attrs?.cellRanges[0][1]).toBeNull();
      expect(typeInCell(source, 0, 2)).toBe(source.replace("Value", "ValueX"));
      expect(typeInCell(source, 1, 1)).toBe(source.replace("Plain", "PlainX"));
      expect(typeInCell(source, 0, 0)).toBe(source.replace("Name", "NameX"));
      // The locked cell's value is never written back.
      expect(
        edit(source, (node) => {
          node.attrs!.rows[0][1] = "";
        }),
      ).toBeNull();
      // Row controls keep the locked cell's bytes.
      expect(
        control(
          source,
          { kind: "row", operation: "insert-after" },
          {
            firstRow: 1,
            lastRow: 1,
            firstColumn: 0,
            lastColumn: 0,
          },
        ),
      ).toBe(source.replace(`12\\\\${eol}`, `12\\\\${eol}\t &  & \\\\${eol}`));
    }
  });

  it("shows a short row's missing cells empty and locked", () => {
    const body = "\\begin{tabular}{lll}\nA & B & C\\\\\nD\\\\\n\\end{tabular}";
    const source = document(body);
    const { table } = open(source);
    expect(table.attrs?.rows[1]).toEqual(["D", "", ""]);
    expect(table.attrs?.sourceMeta.lockedCells[1]).toEqual([null, "", ""]);
    expect(typeInCell(source, 1, 0)).toBe(source.replace("D\\\\", "DX\\\\"));
  });
});

describe("wrappers around the grid", () => {
  const grid = (indent = "") =>
    [
      `${indent}\\begin{tabular}{lr}`,
      `${indent}\\toprule`,
      `${indent}Site & Size\\\\`,
      `${indent}\\midrule`,
      `${indent}North & 12\\\\`,
      `${indent}\\bottomrule`,
      `${indent}\\end{tabular}`,
    ].join("\n");
  const wrapped = [
    [
      "\\resizebox with declarations in any order",
      `\\begin{table}[htbp]\n\\small\n\\renewcommand{\\arraystretch}{1.2}\n\\centering\n\\setlength{\\tabcolsep}{4pt}\n\\caption{Sites}\\label{tab:sites}\n\\resizebox{\\textwidth}{!}{%\n${grid()}%\n}\n\\end{table}`,
    ],
    [
      "\\scalebox",
      `\\begin{table}\n\\centering\n\\scalebox{0.8}{\n${grid("  ")}\n}\n\\caption{Sites}\n\\end{table}`,
    ],
    [
      "an adjustbox environment",
      `\\begin{table*}[t]\n\\begin{adjustbox}{max width=\\textwidth}\n${grid()}\n\\end{adjustbox}\n\\end{table*}`,
    ],
    [
      "the \\adjustbox command",
      `\\begin{table}\n\\adjustbox{max width=\\linewidth}{${grid()}}\n\\end{table}`,
    ],
    [
      "a sidewaystable with \\begin{center}",
      `\\begin{sidewaystable}\n\\begin{center}\n\\footnotesize\n${grid()}\n\\end{center}\n\\end{sidewaystable}`,
    ],
    [
      "a centered grid with local assignments",
      `\\begin{center}\n  \\tabcolsep=3pt\n  \\renewcommand\\arraystretch{1.5}\n${grid("  ")}\n\\end{center}`,
    ],
    ["a size group", `{\\small\n${grid()}\n}`],
    [
      "threeparttable notes",
      `\\begin{table}\n\\begin{threeparttable}\n\\caption{Sites}\n${grid()}\n\\begin{tablenotes}\n\\small\n\\item[a] Counted twice.\n\\item Rounded.\n\\end{tablenotes}\n\\end{threeparttable}\n\\end{table}`,
    ],
  ] as const;
  const preamble = "\\usepackage{booktabs,graphicx,adjustbox,rotating,threeparttable}";
  it.each(wrapped)("opens %s with editable cells and keeps the wrapper", (_name, body) => {
    for (const eol of ["\n", "\r\n"]) {
      const source = document(body.replaceAll("\n", eol), preamble, eol);
      const { table } = open(source);
      expect(table.attrs?.rows).toEqual([
        ["Site", "Size"],
        ["North", "12"],
      ]);
      expect(typeInCell(source, 1, 1)).toBe(source.replace("12\\\\", "12X\\\\"));
      expect(typeInCell(source, 0, 0)).toBe(source.replace("Site &", "SiteX &"));
      expect(
        control(
          source,
          { kind: "row", operation: "insert-after" },
          {
            firstRow: 1,
            lastRow: 1,
            firstColumn: 0,
            lastColumn: 0,
          },
        ),
      ).toBe(
        source.replace(
          `North & 12\\\\${eol}`,
          `North & 12\\\\${eol}${/^ +North/mu.test(body) ? "  " : ""} & \\\\${eol}`,
        ),
      );
    }
  });

  it("edits a caption inside a wrapper without touching the wrapper", () => {
    const source = document(wrapped[0][1], preamble);
    expect(
      edit(source, (table) => {
        table.attrs!.caption = "All sites";
      }),
    ).toBe(source.replace("\\caption{Sites}", "\\caption{All sites}"));
  });

  it("edits a table whose label has a space and keeps the label as written", () => {
    const source = document(
      "\\begin{table}[htb]\n\\begin{center}\n\\begin{tabular}{l|c}\nMethod & Value\\\\\n\\hline\nMeter & 2.69 % read twice\\\\\n\\end{tabular}\n\\end{center}\n\\caption{Values from two methods.}\n\\label{tab:intro:two methods}\n\\end{table}",
    );
    expect(
      edit(source, (table) => {
        table.attrs!.caption = "Values from three methods.";
      }),
    ).toBe(source.replace("two methods.}", "three methods.}"));
    expect(
      edit(source, (table) => {
        table.attrs!.rows[1][0] = "Multimeter";
      }),
    ).toBe(source.replace("Meter &", "Multimeter &"));
    // The label itself is not mapped: changing it is refused, never written loosely.
    expect(
      edit(source, (table) => {
        table.attrs!.label = "tab:intro:three methods";
      }),
    ).toBeNull();
  });

  it("reads threeparttable notes for display under the table", () => {
    const { table } = open(document(wrapped[7][1], preamble));
    expect(latexVisualTablePresentation(String(table.attrs!.raw)).notes).toEqual([
      { label: "a", text: "Counted twice." },
      { label: "", text: "Rounded." },
    ]);
  });

  it("does not take prose around the grid into the table", () => {
    const source = document(`\\begin{table}\nSee the notes.\n${grid()}\n\\end{table}`, preamble);
    const projection = projectLatexVisualDocument(source);
    const table = nodes(projection.content).find((node) => node.attrs?.kind === "table");
    expect(table?.attrs?.raw ?? "").not.toContain("See the notes.");
  });
});

describe("column specifications", () => {
  const preamble = [
    "\\usepackage{array,siunitx,dcolumn,tabularx}",
    "\\newcolumntype{P}[1]{>{\\centering\\arraybackslash}p{#1}}",
    "\\newcolumntype{Y}{>{\\raggedleft\\arraybackslash}X}",
  ].join("\n");
  const specs = [
    ["siunitx S with options", "lS[table-format=2.1]", ["left", "center"]],
    ["siunitx s", "ls", ["left", "center"]],
    ["a repeated column", "l*{1}{r}", ["left", "right"]],
    ["@ and ! separators", "@{}l!{\\vrule width 1pt}c@{}", ["left", "center"]],
    ["> and < decorations", ">{\\bfseries}l<{\\,\\%}r", ["left", "right"]],
    ["double rules", "||l||c||", ["left", "center"]],
    ["fixed widths", "p{3cm}m{.3\\linewidth}", ["left", "left"]],
    ["array w columns", "w{c}{2cm}W{r}{1in}", ["center", "right"]],
    ["dcolumn D", "lD{.}{.}{2}", ["left", "center"]],
    ["revtex d", "ld", ["left", "center"]],
    ["\\newcolumntype letters", "P{2cm}Y", ["center", "right"]],
  ] as const;
  it.each(specs)("opens %s with aligned, editable cells", (_name, spec, alignments) => {
    for (const eol of ["\n", "\r\n"]) {
      const environment = spec.includes("Y") ? "tabularx}{\\linewidth" : "tabular";
      const body = [
        `\\begin{${environment}}{${spec}}`,
        "Dose & 12.5\\\\",
        "Low  & 3.0\\\\",
        `\\end{${environment.split("}")[0]}}`,
      ].join(eol);
      const source = document(body, preamble, eol);
      const { table } = open(source);
      expect(table.attrs?.columnAlignments).toEqual(alignments);
      expect(typeInCell(source, 1, 1)).toBe(source.replace("3.0", "3.0X"));
      expect(typeInCell(source, 0, 0)).toBe(source.replace("Dose", "DoseX"));
      expect(control(source, { kind: "row", operation: "insert-after" })).toBe(
        source.replace(`12.5\\\\${eol}`, `12.5\\\\${eol} & \\\\${eol}`),
      );
    }
  });

  it("refuses column changes that would rewrite a repeated or defined column", () => {
    for (const spec of ["*{2}{c}", "P{2cm}l"]) {
      const source = document(`\\begin{tabular}{${spec}}\nA & B\\\\\n\\end{tabular}`, preamble);
      const raw = String(open(source).table.attrs!.raw);
      const bounds = { firstRow: 0, lastRow: 0, firstColumn: 0, lastColumn: 0 };
      // A defined letter is one written token: a new column can go beside it.
      if (spec.startsWith("*"))
        expect(
          editLatexTable(raw, bounds, { kind: "column-structure", operation: "insert-after" }),
        ).toHaveProperty("error");
      expect(
        editLatexTable(raw, bounds, {
          kind: "column",
          alignment: "right",
          width: "",
          wrapping: "natural",
        }),
      ).toHaveProperty("error");
    }
  });

  it("adds a column next to an S column with only the new letter and separators", () => {
    const source = document(
      "\\begin{tabular}{lS[table-format=2.1]}\nA & 12.5\\\\\n\\end{tabular}",
      preamble,
    );
    expect(
      control(
        source,
        { kind: "column-structure", operation: "insert-after" },
        {
          firstRow: 0,
          lastRow: 0,
          firstColumn: 1,
          lastColumn: 1,
        },
      ),
    ).toBe(
      source
        .replace("{lS[table-format=2.1]}", "{lS[table-format=2.1]l}")
        .replace("12.5\\\\", "12.5 & \\\\"),
    );
  });
});

describe("spans", () => {
  const preamble = "\\usepackage{multirow,booktabs,array}";
  const spanned = [
    [
      "\\multicolumn with a decorated format",
      "\\begin{tabular}{|l|c|r|}\n\\hline\n\\multicolumn{2}{|>{\\bfseries}c||}{Both} & Right\\\\\n\\hline\nA & B & C\\\\\n\\hline\n\\end{tabular}",
      { row: 0, column: 0, rowSpan: 1, colSpan: 2, alignment: "center" },
      "Both",
    ],
    [
      "\\multicolumn with a paragraph format",
      "\\begin{tabular}{lll}\n\\multicolumn{3}{p{4cm}}{Wide text} \\\\\nA & B & C\\\\\n\\end{tabular}",
      { row: 0, column: 0, rowSpan: 1, colSpan: 3, alignment: "left" },
      "Wide text",
    ],
    [
      "\\multirow with options and a width",
      "\\begin{tabular}{ll}\n\\multirow[t]{2}{3cm}[1pt]{Group} & One\\\\\n & Two\\\\\n\\end{tabular}",
      { row: 0, column: 0, rowSpan: 2, colSpan: 1, alignment: "left" },
      "Group",
    ],
    [
      "\\multirow inside \\multicolumn",
      "\\begin{tabular}{lll}\n\\multicolumn{2}{c}{\\multirow{2}{*}{Block}} & One\\\\\n\\multicolumn{2}{c}{} & Two\\\\\n\\end{tabular}",
      { row: 0, column: 0, rowSpan: 2, colSpan: 2, alignment: "center" },
      "Block",
    ],
    [
      "an upward \\multirow",
      "\\begin{tabular}{ll}\n & One\\\\\n\\multirow{-2}{*}{Group} & Two\\\\\n\\end{tabular}",
      { row: 0, column: 0, rowSpan: 2, colSpan: 1, alignment: "left" },
      "Group",
    ],
    [
      "a colored \\multirow crossed by a partial rule",
      "\\begin{tabular}{lll}\n\\toprule\n\\cellcolor{blue!10}\\multirow{2}{*}{Group} & A & B\\\\\n\\cmidrule(l){2-3}\n & C & D\\\\\n\\bottomrule\n\\end{tabular}",
      { row: 0, column: 0, rowSpan: 2, colSpan: 1, alignment: "left" },
      "Group",
    ],
  ] as const;
  it.each(spanned)("opens %s as a merged, editable cell", (_name, body, geometry, text) => {
    for (const eol of ["\n", "\r\n"]) {
      const source = document(
        body.replaceAll("\n", eol),
        `${preamble}\n\\usepackage[table]{xcolor}`,
        eol,
      );
      const { table } = open(source);
      expect(table.attrs?.sourceMeta.tableLayout[geometry.row][geometry.column]).toMatchObject(
        geometry,
      );
      expect(table.attrs?.rows[geometry.row][geometry.column]).toBe(text);
      expect(typeInCell(source, geometry.row, geometry.column)).toBe(
        source.replace(`{${text}}`, `{${text}X}`),
      );
    }
  });

  it("merges and splits with multirow options kept as written", () => {
    const source = document(
      "\\begin{tabular}{lll}\nA & B & C\\\\\nD & E & F\\\\\n\\end{tabular}",
      preamble,
    );
    const merged = control(
      source,
      { kind: "merge" },
      {
        firstRow: 0,
        lastRow: 1,
        firstColumn: 0,
        lastColumn: 1,
      },
    );
    expect(merged).toContain("\\multicolumn{2}{c}{\\multirow{2}{*}{A B D E}}");
    const withOptions = merged.replace("\\multirow{2}{*}", "\\multirow[t]{2}{*}");
    expect(control(withOptions, { kind: "split" })).toContain("A B D E & & C\\\\\n & & F");
  });
});

describe("long and wide tables", () => {
  const preamble = "\\usepackage{longtable,booktabs,tabularx,tabulary,xltabular,supertabular}";
  const tables = [
    [
      "a longtable with a caption row and a repeated header (U15)",
      "\\begin{longtable}{lr}\n\\caption{All sites}\\\\\nSite & Size\\\\\\endhead\nNorth & 12\\\\\n\\end{longtable}",
    ],
    [
      "a longtable with all four bands",
      "\\begin{longtable}{lr}\n\\caption{All sites}\\label{tab:all}\\\\\n\\toprule\nSite & Size\\\\\n\\midrule\n\\endfirsthead\n\\multicolumn{2}{c}{continued}\\\\\nSite & Size\\\\\n\\midrule\n\\endhead\n\\midrule\n\\multicolumn{2}{r}{next page}\\\\\n\\endfoot\n\\bottomrule\n\\endlastfoot\nNorth & 12\\\\\nSouth & 3\\\\\n\\end{longtable}",
    ],
    [
      "a Pandoc longtable",
      "\\begin{longtable}[]{@{}lr@{}}\n\\toprule\nSite & Size\\tabularnewline\n\\midrule\n\\endhead\nNorth & 12\\tabularnewline\n\\bottomrule\n\\end{longtable}",
    ],
    [
      "tabular*",
      "\\begin{tabular*}{\\textwidth}{@{\\extracolsep{\\fill}}lr}\nSite & Size\\\\\nNorth & 12\\\\\n\\end{tabular*}",
    ],
    [
      "tabularx",
      "\\begin{tabularx}{\\linewidth}{Xr}\nSite & Size\\\\\nNorth & 12\\\\\n\\end{tabularx}",
    ],
    [
      "tabulary",
      "\\begin{tabulary}{\\linewidth}{LR}\nSite & Size\\\\\nNorth & 12\\\\\n\\end{tabulary}",
    ],
    [
      "xltabular",
      "\\begin{xltabular}{\\linewidth}{Xr}\nSite & Size\\\\\n\\endhead\nNorth & 12\\\\\n\\end{xltabular}",
    ],
    [
      "supertabular",
      "\\begin{supertabular}{lr}\nSite & Size\\\\\nNorth & 12\\\\\n\\end{supertabular}",
    ],
  ] as const;
  it.each(tables)("opens %s with editable cells", (_name, body) => {
    for (const eol of ["\n", "\r\n"]) {
      const source = document(body.replaceAll("\n", eol), preamble, eol);
      const { table } = open(source);
      const rows = table.attrs!.rows as string[][];
      const north = rows.findIndex((row) => row[0] === "North");
      expect(rows[north]).toEqual(["North", "12"]);
      expect(typeInCell(source, north, 1)).toBe(source.replace("12\\", "12X\\"));
      expect(typeInCell(source, north, 0)).toBe(source.replace("North", "NorthX"));
    }
  });
});

describe("a longtable caption with a short title", () => {
  it("opens the table with editable cells and keeps the caption", () => {
    for (const eol of ["\n", "\r\n"]) {
      const body = "\\begin{longtable}{l}\n\\caption[Short]{Long}\\\\\nA\\\\\n\\end{longtable}";
      const source = document(body.replaceAll("\n", eol), "\\usepackage{longtable}", eol);
      const { table } = open(source);
      expect(table.attrs!.rows).toEqual([["A"]]);
      expect(typeInCell(source, 0, 0)).toBe(source.replace(`${eol}A\\`, `${eol}AX\\`));
      expect(table.attrs!.caption).toBe("Long");
      expect(
        edit(source, (node) => {
          node.attrs!.caption = "Longer";
        }),
      ).toBe(source.replace("{Long}", "{Longer}"));
    }
  });
});

describe("row and column controls on an imported grid", () => {
  const body = [
    "\\begin{tabular}{l r}",
    "\\hline",
    "  A & 1\\\\[2pt] % first",
    "  B & 2\\\\",
    "\\hline",
    "\\end{tabular}",
  ];
  const at = (row: number, column: number) => ({
    firstRow: row,
    lastRow: row,
    firstColumn: column,
    lastColumn: column,
  });
  it.each(["\n", "\r\n"])("changes only the cells, separators and letters it must (%j)", (eol) => {
    const source = document(body.join(eol), "", eol);
    const grid = (lines: string[]) => document(lines.join(eol), "", eol);
    expect(control(source, { kind: "column-structure", operation: "insert-after" })).toBe(
      grid([
        "\\begin{tabular}{ll r}",
        "\\hline",
        "  A &  & 1\\\\[2pt] % first",
        "  B &  & 2\\\\",
        "\\hline",
        "\\end{tabular}",
      ]),
    );
    expect(control(source, { kind: "column-structure", operation: "delete" }, at(0, 1))).toBe(
      grid([
        "\\begin{tabular}{l }",
        "\\hline",
        "  A\\\\[2pt] % first",
        "  B\\\\",
        "\\hline",
        "\\end{tabular}",
      ]),
    );
    expect(control(source, { kind: "row", operation: "next" })).toBe(
      grid([
        "\\begin{tabular}{l r}",
        "\\hline",
        "  B & 2\\\\",
        "  A & 1\\\\[2pt] % first",
        "\\hline",
        "\\end{tabular}",
      ]),
    );
    expect(control(source, { kind: "row", operation: "delete" }, at(1, 0))).toBe(
      grid([
        "\\begin{tabular}{l r}",
        "\\hline",
        "  A & 1\\\\[2pt] % first",
        "\\hline",
        "\\end{tabular}",
      ]),
    );
  });
});

describe("line endings", () => {
  it("inserts a new table with the file's CRLF line endings", () => {
    const source = document("Middle.", "", "\r\n");
    const projection = projectLatexVisualDocument(source);
    const doc = structuredClone(projection.content);
    const table = projectLatexVisualDocument(latexVisualTableSource(2, 2, "grid")).content
      .content![0]!;
    doc.content!.splice(1, 0, table);
    const change = applyLatexVisualDocumentChange(source, projection, doc);
    expect(change?.source).toContain("\\begin{table}[htbp]\r\n\\centering\r\n");
    expect(change?.source.replace(/\r\n/gu, "")).not.toContain("\n");
    const before = source.slice(0, source.indexOf("Middle."));
    expect(change?.source.startsWith(before)).toBe(true);
    expect(change?.source.endsWith(source.slice(before.length))).toBe(true);
  });

  it("adds a row to a CRLF table with CRLF and to an LF table with LF", () => {
    for (const eol of ["\n", "\r\n"]) {
      const source = document(
        ["\\begin{tabular}{ll}", "A & B\\\\", "\\end{tabular}"].join(eol),
        "",
        eol,
      );
      const next = control(source, { kind: "row", operation: "insert-after" });
      expect(next).toBe(source.replace(`B\\\\${eol}`, `B\\\\${eol} & \\\\${eol}`));
    }
  });
});

describe("column controls on a decorated spec", () => {
  const source = document(
    "\\begin{tabular}{@{}>{\\bfseries}l<{:} r@{}}\nA & 1\\\\\nB & 2\\\\\n\\end{tabular}",
    "\\usepackage{array}",
  );
  const second = { firstRow: 0, lastRow: 0, firstColumn: 1, lastColumn: 1 };
  it("adds a column after a decorated one without taking its decorations", () => {
    expect(control(source, { kind: "column-structure", operation: "insert-after" })).toBe(
      source
        .replace("<{:} r@{}", "<{:}l r@{}")
        .replace("A & 1", "A &  & 1")
        .replace("B & 2", "B &  & 2"),
    );
  });
  it("deletes a column with its own decorations and keeps the outer separators", () => {
    expect(control(source, { kind: "column-structure", operation: "delete" })).toBe(
      source
        .replace("@{}>{\\bfseries}l<{:} r@{}", "@{} r@{}")
        .replace("A & ", "")
        .replace("B & ", ""),
    );
  });
  it("moves a column together with its decorations", () => {
    expect(control(source, { kind: "column-structure", operation: "previous" }, second)).toBe(
      source
        .replace("@{}>{\\bfseries}l<{:} r@{}", "@{}r >{\\bfseries}l<{:}@{}")
        .replace("A & 1", "1 & A")
        .replace("B & 2", "2 & B"),
    );
  });
});

describe("column delete beside a comment", () => {
  it.each(["\n", "\r\n"])("keeps the neighbouring cell's comment (%j)", (eol) => {
    const grid = (lines: string[]) => document(lines.join(eol), "", eol);
    const source = grid(["\\begin{tabular}{lr}", "A % note", " & 1\\\\", "\\end{tabular}"]);
    const second = { firstRow: 0, lastRow: 0, firstColumn: 1, lastColumn: 1 };
    expect(control(source, { kind: "column-structure", operation: "delete" }, second)).toBe(
      grid(["\\begin{tabular}{l}", "A % note", "\\\\", "\\end{tabular}"]),
    );
  });
});

describe("literal code in a cell", () => {
  it("keeps a separator inside \\verb in its cell, locked", () => {
    const source = document(r`\begin{tabular}{lll}\verb|A&B| & C\\\end{tabular}`);
    const { table } = open(source);
    expect(table.attrs?.rows).toEqual([[r`\verb|A&B|`, "C", ""]]);
    expect(table.attrs?.cellRanges[0][0]).toBeNull();
    expect(typeInCell(source, 0, 1)).toBe(source.replace("& C", "& CX"));
  });

  it("keeps a row break inside \\verb in its row", () => {
    const source = document(r`\begin{tabular}{ll}\verb|A\\B| & C\\D & E\\\end{tabular}`);
    const { table } = open(source);
    expect(table.attrs?.rows).toEqual([
      [r`\verb|A\\B|`, "C"],
      ["D", "E"],
    ]);
    expect(typeInCell(source, 1, 0)).toBe(source.replace("D &", "DX &"));
  });

  it("locks a cell holding \\verb even without a separator inside it", () => {
    const source = document(r`\begin{tabular}{ll}\verb|x| & C\\\end{tabular}`);
    expect(open(source).table.attrs?.cellRanges[0][0]).toBeNull();
  });

  it("keeps a table whose \\verb does not close on its line as source", () => {
    const source = document("\\begin{tabular}{ll}\\verb|A&B\n& C\\\\\\end{tabular}");
    const projection = projectLatexVisualDocument(source);
    expect(
      nodes(projection.content).some(
        (node) => node.attrs?.editable === true && node.attrs?.kind === "table",
      ),
    ).toBe(false);
  });

  it("keeps a row with \\verb in place", () => {
    const source = document(r`\begin{tabular}{ll}\verb|A&B| & C\\D & E\\\end{tabular}`);
    refused(source, { kind: "row", operation: "next" });
  });
});

describe("a comment after a row's break", () => {
  it("stays with its row when a row is added after it or the row moves", () => {
    // The review's probe: moving A below C left A's comment on C.
    const source = document("\\begin{tabular}{ll}\nA & B\\\\ % first\nC & D\\\\\n\\end{tabular}");
    expect(control(source, { kind: "row", operation: "insert-after" })).toBe(
      source.replace("% first\n", "% first\n & \\\\\n"),
    );
    expect(control(source, { kind: "row", operation: "next" })).toBe(
      source.replace("A & B\\\\ % first\nC & D\\\\", "C & D\\\\\nA & B\\\\ % first"),
    );
    // Below a last row with no break, the comment would hide the table's end.
    const unended = document("\\begin{tabular}{ll}\nA & B\\\\ % first\nC & D\n\\end{tabular}");
    expect(() => control(unended, { kind: "row", operation: "next" })).toThrow();
  });
});

describe("row break options after a comment", () => {
  it("reads a spacing option on the line after a comment as the row break's", () => {
    const source = document("\\begin{tabular}{ll}A&B\\\\% memo\n[2pt] C&D\\\\\\end{tabular}");
    const { table } = open(source);
    expect(table.attrs?.rows).toEqual([
      ["A", "B"],
      ["C", "D"],
    ]);
    expect(
      edit(source, (node) => {
        node.attrs!.rows[1][0] = "X";
      }),
    ).toBe(source.replace("[2pt] C&", "[2pt] X&"));
  });

  it("does not read an option across a blank line", () => {
    const source = document("\\begin{tabular}{ll}A&B\\\\\n\n[2pt] C&D\\\\\\end{tabular}");
    const projection = projectLatexVisualDocument(source);
    const table = nodes(projection.content).find((node) => node.attrs?.kind === "table");
    expect(table?.attrs?.rows?.[1]?.[0]).not.toBe("C");
  });

  it.each([
    ["longtable", r`\begin{longtable}{ll}`, r`\end{longtable}`],
    ["xltabular", r`\begin{xltabular}{\linewidth}{lX}`, r`\end{xltabular}`],
  ])("keeps a %s caption's spacing option out of the first cell", (_name, begin, end) => {
    const source = document(
      `${begin}\\caption{Title}\\\\[2pt]\nA&B\\\\\\endhead C&D\\\\${end}`,
      "\\usepackage{longtable,xltabular}",
    );
    const result = edit(source, (node) => {
      expect(node.attrs!.rows[0][0]).toBe("A");
      node.attrs!.rows[0][0] = "X";
    });
    expect(result).toBe(source.replace("\nA&B", "\nX&B"));
  });
});
/** A toolbar operation that must be refused, leaving the source as it was. */
function refused(
  source: string,
  action: LatexTableAction,
  bounds = { firstRow: 0, lastRow: 0, firstColumn: 0, lastColumn: 0 },
) {
  const raw = String(tableOf(projectLatexVisualDocument(source).content).attrs!.raw);
  const result = editLatexTable(raw, bounds, action);
  expect(result).toHaveProperty("error");
  return "error" in result ? result.error : "";
}

describe("structural changes TeX would read differently", () => {
  const first = { firstRow: 0, lastRow: 0, firstColumn: 0, lastColumn: 0 };
  const secondRow = { firstRow: 1, lastRow: 1, firstColumn: 0, lastColumn: 0 };
  it.each([
    ["a bracket", r`\begin{tabular}{ll}A & B\\C & [West]\\\end{tabular}`],
    ["a star", r`\begin{tabular}{ll}A & B\\C & *D\\\end{tabular}`],
  ])("refuses to move or delete a column that puts %s after a row break", (_name, body) => {
    const source = document(body);
    refused(source, { kind: "column-structure", operation: "next" }, first);
    refused(source, { kind: "column-structure", operation: "delete" }, first);
  });

  it("refuses to move a row that starts with a bracket after a row break", () => {
    const source = document(r`\begin{tabular}{l}[x]\\A\\\end{tabular}`);
    expect(open(source).table.attrs?.rows).toEqual([["[x]"], ["A"]]);
    refused(source, { kind: "row", operation: "next" }, first);
    refused(source, { kind: "row", operation: "previous" }, secondRow);
  });

  it("moves a column and keeps a comment after a separator in its slot", () => {
    const source = document("\\begin{tabular}{ll}A & % next\n B\\\\C&D\\\\\\end{tabular}");
    expect(control(source, { kind: "column-structure", operation: "next" }, first)).toBe(
      document("\\begin{tabular}{ll}B & % next\n A\\\\D&C\\\\\\end{tabular}"),
    );
  });

  it("refuses to recolor a cell holding literal code or a comment", () => {
    const verb = document(r`\begin{tabular}{ll}\verb|x| & B\\\end{tabular}`);
    refused(verb, { kind: "foreground", scope: "cell", color: "red" }, first);
    refused(verb, { kind: "background", scope: "row", color: "red" }, first);
    const comment = document("\\begin{tabular}{ll}A% note\n & B\\\\\\end{tabular}");
    refused(comment, { kind: "foreground", scope: "cell", color: "red" }, first);
  });

  it("refuses to recolor a cell the caller shows locked", () => {
    const source = document(
      r`\begin{tabular}{ll}\makecell{a\\b} & B\\\end{tabular}`,
      "\\usepackage{makecell}",
    );
    const raw = String(tableOf(projectLatexVisualDocument(source).content).attrs!.raw);
    const locked = (cell: string) => cell.includes("makecell");
    expect(
      editLatexTable(raw, first, { kind: "background", scope: "cell", color: "red" }, { locked }),
    ).toHaveProperty("error");
    expect(
      editLatexTable(
        raw,
        { ...first, firstColumn: 1, lastColumn: 1 },
        { kind: "background", scope: "cell", color: "red" },
        { locked },
      ),
    ).toEqual({ source: raw.replace("& B", "& \\cellcolor{red}B") });
  });

  it("refuses to delete or move a row or column holding a locked cell", () => {
    const verb = document(r`\begin{tabular}{ll}A&\verb|a&b|\\C&D\\\end{tabular}`);
    refused(verb, { kind: "row", operation: "delete" }, first);
    refused(verb, { kind: "row", operation: "next" }, first);
    refused(verb, { kind: "row", operation: "previous" }, secondRow);
    refused(verb, { kind: "column-structure", operation: "next" }, first);
    refused(
      verb,
      { kind: "column-structure", operation: "delete" },
      {
        ...first,
        firstColumn: 1,
        lastColumn: 1,
      },
    );
    expect(control(verb, { kind: "row", operation: "delete" }, secondRow)).toBe(
      document(r`\begin{tabular}{ll}A&\verb|a&b|\\\end{tabular}`),
    );
    const source = document(
      r`\begin{tabular}{ll}A&\makecell{one\\two}\\C&D\\\end{tabular}`,
      "\\usepackage{makecell}",
    );
    const raw = String(tableOf(projectLatexVisualDocument(source).content).attrs!.raw);
    const locked = (cell: string) => cell.includes("makecell");
    for (const action of [
      { kind: "row", operation: "delete" },
      { kind: "column-structure", operation: "next" },
    ] as const)
      expect(editLatexTable(raw, first, action, { locked })).toHaveProperty("error");
  });
});

describe("rules a structural change cannot rewrite", () => {
  const first = { firstRow: 0, lastRow: 0, firstColumn: 0, lastColumn: 0 };
  it("refuses column changes under a per-column \\hhline", () => {
    const source = document(
      r`\begin{tabular}{ll}\hhline{--}A&B\\\end{tabular}`,
      "\\usepackage{hhline}",
    );
    refused(source, { kind: "column-structure", operation: "delete" }, first);
    refused(source, { kind: "column-structure", operation: "insert-after" }, first);
  });

  it("removes a booktabs rule together with its width", () => {
    const source = document(
      "\\begin{tabular}{ll}\n\\toprule[2pt]\nA&B\\\\\n\\end{tabular}",
      "\\usepackage{booktabs}",
    );
    const row = { ...first, lastColumn: 1 };
    expect(control(source, { kind: "rule", edge: "above", enabled: false }, row)).toBe(
      source.replace("\\toprule[2pt]\n", ""),
    );
  });

  it("refuses to change a rule row that holds \\cmidrule", () => {
    const source = document(
      r`\begin{tabular}{ll}\cmidrule(lr){1-1}A&B\\\end{tabular}`,
      "\\usepackage{booktabs}",
    );
    refused(source, { kind: "rule", edge: "above", enabled: false }, first);
  });
});

describe("repeating a longtable header", () => {
  it.each(["\n", "\r\n"])("copies the whole row ending into the repeated band (%j)", (eol) => {
    const table = (head: string) =>
      document(
        [
          "\\begin{longtable}{ll}",
          "A&B\\tabularnewline",
          "\\endfirsthead",
          head,
          "\\endhead",
          "C&D\\\\",
          "\\end{longtable}",
        ].join(eol),
        "\\usepackage{longtable}",
        eol,
      );
    expect(control(table("A&B\\\\"), { kind: "repeat-header", rows: 1 })).toBe(
      table("A&B\\tabularnewline"),
    );
  });
});

describe("adding a repeated header to a longtable", () => {
  it.each(["\n", "\r\n"])("writes the new bands on their own lines (%j)", (eol) => {
    const table = (...lines: string[]) =>
      document(
        ["\\begin{longtable}{ll}", ...lines, "\\end{longtable}"].join(eol),
        "\\usepackage{longtable}",
        eol,
      );
    expect(control(table("A&B\\\\", "C&D\\\\"), { kind: "repeat-header", rows: 1 })).toBe(
      table("A&B\\\\", "\\endfirsthead", "A&B\\\\", "\\endhead", "C&D\\\\"),
    );
    expect(control(table("A&B\\\\ % top", "C&D\\\\"), { kind: "repeat-header", rows: 1 })).toBe(
      table("A&B\\\\ % top", "\\endfirsthead", "A&B\\\\", "\\endhead", "C&D\\\\"),
    );
  });
});

describe("a caption beside a scaled grid", () => {
  const box = r`\resizebox{\linewidth}{!}{\begin{tabular}{ll}A&B\\\end{tabular}}`;
  const graphicx = "\\usepackage{graphicx}";
  it("moves the caption below the whole box", () => {
    const source = document(`\\begin{table}\\caption{Cap}${box}\\end{table}`, graphicx);
    expect(control(source, { kind: "caption-position", position: "below" })).toBe(
      document(`\\begin{table}${box}\n\\caption{Cap}\n\\end{table}`, graphicx),
    );
  });

  it("moves the caption above the whole box with its label", () => {
    const source = document(`\\begin{table}${box}\\caption{Cap}\\label{t}\\end{table}`, graphicx);
    expect(control(source, { kind: "caption-position", position: "above" })).toBe(
      document(`\\begin{table}\n\\caption{Cap}\\label{t}\n${box}\\end{table}`, graphicx),
    );
  });

  it("moves the caption with its label across a comment, or refuses", () => {
    const grid = r`\begin{tabular}{ll}A&B\\\end{tabular}`;
    const source = document(`\\begin{table}\\caption{Cap}% hello\n\\label{t}${grid}\\end{table}`);
    expect(control(source, { kind: "caption-position", position: "below" })).toBe(
      document(`\\begin{table}${grid}\n\\caption{Cap}% hello\n\\label{t}\n\\end{table}`),
    );
    refused(document(`\\begin{table}\\caption{Cap}\\centering\\label{t}${grid}\\end{table}`), {
      kind: "caption-position",
      position: "below",
    });
  });

  it("adds a new caption before the whole box", () => {
    const source = document(`\\begin{table}${box}\\end{table}`, graphicx);
    expect(
      edit(source, (table) => {
        table.attrs!.caption = "New";
      }),
    ).toBe(document(`\\begin{table}\n\\caption{New}\n${box}\\end{table}`, graphicx));
  });

  it("moves a caption around a sized group and a box environment", () => {
    const grouped = `{\\small\\begin{tabular}{ll}A&B\\\\\\end{tabular}}`;
    const source = document(`\\begin{table}\\caption{Cap}${grouped}\\end{table}`);
    expect(control(source, { kind: "caption-position", position: "below" })).toBe(
      document(`\\begin{table}${grouped}\n\\caption{Cap}\n\\end{table}`),
    );
    const adjust = `\\begin{adjustbox}{max width=\\linewidth}\\begin{tabular}{ll}A&B\\\\\\end{tabular}\\end{adjustbox}`;
    const boxed = document(
      `\\begin{table}\\caption{Cap}${adjust}\\end{table}`,
      "\\usepackage{adjustbox}",
    );
    expect(control(boxed, { kind: "caption-position", position: "below" })).toBe(
      document(`\\begin{table}${adjust}\n\\caption{Cap}\n\\end{table}`, "\\usepackage{adjustbox}"),
    );
  });
});

describe("two grids in one wrapper", () => {
  it.each(["table", "center"])("keeps two tabulars in one %s out of a single grid", (wrapper) => {
    const source = document(
      `\\begin{${wrapper}}\\begin{tabular}{ll}A&B\\\\\\end{tabular}\\begin{tabular}{ll}C&D\\\\\\end{tabular}\\end{${wrapper}}`,
    );
    const projection = projectLatexVisualDocument(source);
    for (const table of nodes(projection.content).filter((node) => node.attrs?.kind === "table"))
      expect(String(table.attrs?.rows)).not.toContain("end{tabular}");
    expect(
      edit(source, (doc) => {
        if (doc.attrs?.rows) doc.attrs.rows[0][0] = "X";
      }) ?? source,
    ).not.toContain("end{tabular}X");
  });

  it("keeps a nested tabular inside a real cell", () => {
    const source = document(
      r`\begin{tabular}{ll}\begin{tabular}{@{}c@{}}a\\b\end{tabular}&B\\C&D\\\end{tabular}`,
    );
    expect(open(source).table.attrs?.rows).toEqual([
      [r`\begin{tabular}{@{}c@{}}a\\b\end{tabular}`, "B"],
      ["C", "D"],
    ]);
  });
});

describe("a column that changes what \\\\ means", () => {
  it("keeps a grid with \\\\ in a \\raggedright column as source", () => {
    const source = document(
      r`\begin{tabular}{l>{\raggedright}p{2cm}}A&B\\C\tabularnewline D&E\tabularnewline\end{tabular}`,
      "\\usepackage{array}",
    );
    const projection = projectLatexVisualDocument(source);
    expect(
      nodes(projection.content).some(
        (node) => node.attrs?.kind === "table" && node.attrs?.editable === true,
      ),
    ).toBe(false);
  });

  it("still opens such a grid when every row ends with \\tabularnewline", () => {
    const source = document(
      r`\begin{tabular}{l>{\raggedright}p{2cm}}A&B\tabularnewline D&E\tabularnewline\end{tabular}`,
      "\\usepackage{array}",
    );
    expect(open(source).table.attrs?.rows).toEqual([
      ["A", "B"],
      ["D", "E"],
    ]);
  });
});

describe("printed material beside the grid", () => {
  it.each([
    // The logo is drawn, with the assignment's text after it, in one paragraph.
    ["a logo before an assignment", r`\LaTeX=3pt`, ["paragraph", r`\LaTeX`, "=3pt"]],
    // An unknown register stays source as a whole.
    ["an unknown register", r`\foo=3pt`, ["latexRawBlock", r`\foo=3pt`]],
  ])("shows %s outside the grid", (_name, printed, shown) => {
    const grid = r`\begin{tabular}{ll}A&B\\\end{tabular}`;
    const projection = projectLatexVisualDocument(
      document(`\\begin{center}${printed}${grid}\\end{center}`),
    );
    const tables = nodes(projection.content).filter((node) => node.attrs?.kind === "table");
    expect(tables.map((table) => table.attrs?.raw)).toEqual([grid]);
    const center = nodes(projection.content).find((node) => node.attrs?.environment === "center");
    const [before] = center!.content!;
    expect([
      before!.type,
      ...(before!.type === "paragraph"
        ? before!.content!.map((node) => node.text ?? node.attrs?.raw)
        : [before!.attrs?.raw]),
    ]).toEqual(shown);
  });

  it("keeps a grid with printed \\noalign material as source", () => {
    const body = r`\begin{tabular}{ll}A&B\\\noalign{\hbox{Printed text}}C&D\\\end{tabular}`;
    const projection = projectLatexVisualDocument(document(body));
    expect(
      nodes(projection.content).some(
        (node) => node.attrs?.kind === "table" && node.attrs?.editable === true,
      ),
    ).toBe(false);
  });

  it("opens known register assignments and spacing \\noalign", () => {
    open(
      document(
        r`\begin{center}\tabcolsep=3pt \arrayrulewidth=1pt\begin{tabular}{ll}A&B\\\end{tabular}\end{center}`,
      ),
    );
    for (const space of [
      r`\smallskip`,
      r`\vskip 2pt`,
      r`\vspace{1ex}`,
      r`\vspace*{-2pt}`,
      r`\medskip\bigskip`,
      "",
    ])
      open(document(`\\begin{tabular}{ll}A&B\\\\\\noalign{${space}}C&D\\\\\\end{tabular}`));
  });

  it("refuses to move a column under printed \\noalign material", () => {
    const raw = r`\begin{tabular}{ll}A&B\\\noalign{\hbox{Printed text}}C&D\\\end{tabular}`;
    expect(
      editLatexTable(
        raw,
        { firstRow: 0, lastRow: 0, firstColumn: 0, lastColumn: 0 },
        { kind: "column-structure", operation: "next" },
      ),
    ).toHaveProperty("error");
  });
});

describe("a defined column that stands for several", () => {
  const preamble = "\\usepackage{array}\n\\newcolumntype{Q}{rc}";
  const first = { firstRow: 0, lastRow: 0, firstColumn: 0, lastColumn: 0 };
  it("shows the missing cells of uniformly short rows, locked", () => {
    const source = document(r`\begin{tabular}{Ql}A&B\\C&D\\\end{tabular}`, preamble);
    const { table } = open(source);
    expect(table.attrs?.rows).toEqual([
      ["A", "B", ""],
      ["C", "D", ""],
    ]);
    expect(table.attrs?.sourceMeta.lockedCells[0]).toEqual([null, null, ""]);
    expect(typeInCell(source, 1, 1)).toBe(source.replace("D\\\\", "DX\\\\"));
  });

  it.each([r`A&B\\C&D\\`, r`A&B&Z\\C&D&W\\`])("refuses column changes on %s", (rows) => {
    const raw = `\\begin{tabular}{Ql}${rows}\\end{tabular}`;
    const types = latexTableColumnTypes(preamble);
    for (const operation of ["delete", "next", "insert-after"] as const) {
      expect(
        editLatexTable(raw, first, { kind: "column-structure", operation }, { types }),
      ).toHaveProperty("error");
      expect(editLatexTable(raw, first, { kind: "column-structure", operation })).toHaveProperty(
        "error",
      );
    }
  });

  it("adds a row as wide as the resolved columns", () => {
    const raw = r`\begin{tabular}{Ql}A&B&Z\\\end{tabular}`;
    const types = latexTableColumnTypes(preamble);
    expect(
      editLatexTable(raw, first, { kind: "row", operation: "insert-after" }, { types }),
    ).toEqual({
      source: "\\begin{tabular}{Ql}A&B&Z\\\\\n &  & \\\\\\end{tabular}",
    });
  });
});

describe("tables that read the preamble", () => {
  it("edits and copies a table with a defined column type and a custom color", () => {
    const preamble =
      "\\usepackage{array,makecell,xcolor,colortbl}\n\\newcolumntype{P}{r}\n\\definecolor{brand}{RGB}{10,20,30}";
    const source = document(
      r`\begin{tabular}{Pl}\rowcolor{brand}A&B\\C&\makecell{a}\\\end{tabular}`,
      preamble,
    );
    const { table } = open(source);
    expect(serializeLatexVisualBlock(table)).toBe(table.attrs?.raw);
    expect(typeInCell(source, 0, 0)).toBe(source.replace("}A&", "}AX&"));
  });
});

describe("numbers in an S column", () => {
  const siunitx = "\\usepackage{siunitx}";
  const source = document(r`\begin{tabular}{lS[table-format=1.1]}A&3.0\\\end{tabular}`, siunitx);
  const set = (input: string, value: string, column = 1) =>
    edit(input, (table) => {
      table.attrs!.rows[0][column] = value;
    });
  it("refuses a value siunitx cannot read as a number", () => {
    expect(set(source, "3.0.1")).toBeNull();
    expect(set(source, "three")).toBeNull();
  });
  it("accepts numbers, signs, exponents and uncertainties", () => {
    for (const value of ["3.1", "-2,5", "1.2e3", "1.2(3)", "+4.5e-2", "3.0X", "X", ""])
      expect(set(source, value)).toBe(source.replace("&3.0\\\\", `&${value}\\\\`));
  });
  it("leaves a text column beside it alone", () => {
    expect(set(source, "3.0.1", 0)).toBe(
      source.replace("{lS[table-format=1.1]}A", "{lS[table-format=1.1]}3.0.1"),
    );
  });
  it("refuses an invalid number in a column the document defines as S", () => {
    const defined = document(
      r`\begin{tabular}{lQ}A&3.0\\\end{tabular}`,
      "\\usepackage{siunitx,array}\n\\newcolumntype{Q}{S}",
    );
    expect(set(defined, "3.0.1")).toBeNull();
    expect(set(defined, "3.1")).toBe(defined.replace("&3.0", "&3.1"));
  });
  it("keeps grouped text grouped", () => {
    const grouped = document(r`\begin{tabular}{lS}A&{Header}\\\end{tabular}`, siunitx);
    const result = set(grouped, open(grouped).table.attrs!.rows[0][1].replace("Header", "Head"));
    expect(result).toBe(grouped.replace("{Header}", "{Head}"));
  });
});

describe("copying a range with an upward span", () => {
  it("keeps \\multirow{-2} on the row that holds it", () => {
    const source = document(
      r`\begin{tabular}{ll}&A\\\multirow{-2}{*}{Up}&B\\\end{tabular}`,
      "\\usepackage{multirow}",
    );
    const { table } = open(source);
    expect(latexVisualTableCellsClipboard(table, 0, 1, 0, 1)).toBe(
      ["\\begin{tabular}{l l}", " & A \\\\", r`\multirow{-2}{*}{Up} & B \\`, "\\end{tabular}"].join(
        "\n",
      ),
    );
    expect(latexVisualTableCellsClipboard(table, 0, 0, 0, 0)).toBe(
      ["\\begin{tabular}{l}", " \\\\", r`\multirow{-2}{*}{Up} \\`, "\\end{tabular}"].join("\n"),
    );
  });
});

describe("line endings across several edits", () => {
  const mixed = "\\begin{tabular}{@{}l r@{}}\n  A  &  B\\\\[3pt]\r\n  C  &  D\\\\\n\\end{tabular}";
  it("keeps mixed line endings through a second cell edit without reopening", () => {
    const source = document(mixed);
    const projection = projectLatexVisualDocument(source);
    const doc = structuredClone(projection.content);
    tableOf(doc).attrs!.rows[0][0] = "X";
    const first = applyLatexVisualDocumentChange(source, projection, structuredClone(doc));
    expect(first?.source).toBe(source.replace("A  &", "X  &"));
    tableOf(doc).attrs!.rows[1][1] = "Y";
    const second = applyLatexVisualDocumentChange(first!.source, first!.projection, doc);
    expect(second?.source).toBe(source.replace("A  &", "X  &").replace("&  D", "&  Y"));
  });

  it("keeps untouched line endings when a structural change replaces the table", () => {
    const source = document("\\begin{tabular}{ll}\nA&B\\\\\r\nC&D\\\\\n\\end{tabular}");
    const projection = projectLatexVisualDocument(source);
    const doc = structuredClone(projection.content);
    const index = doc.content!.findIndex((node) => node.attrs?.kind === "table");
    const old = doc.content![index]!;
    const result = editLatexTable(
      String(old.attrs!.raw),
      { firstRow: 0, lastRow: 0, firstColumn: 0, lastColumn: 0 },
      { kind: "column-structure", operation: "insert-after" },
    );
    if ("error" in result) throw new Error(result.error);
    const replacement = projectLatexVisualDocument(result.source).content.content![0]!;
    replacement.attrs = { ...replacement.attrs, sourceId: old.attrs!.sourceId };
    doc.content![index] = replacement;
    const change = applyLatexVisualDocumentChange(source, projection, doc);
    expect(change?.source).toBe(
      source.replace(result.source === "" ? "" : String(old.attrs!.raw), result.source),
    );
    expect(change?.source).toContain("{lll}\nA & &B\\\\\r\nC & &D\\\\\n\\end");
  });

  it("gives a second copy of an existing table the file's CRLF line endings", () => {
    const table = latexVisualTableSource(2, 2, "grid");
    const source = document(table, "", "\r\n");
    const projection = projectLatexVisualDocument(source);
    const doc = structuredClone(projection.content);
    const index = doc.content!.findIndex((node) => node.attrs?.kind === "table");
    doc.content!.splice(index + 1, 0, projectLatexVisualDocument(table).content.content![0]!);
    const change = applyLatexVisualDocumentChange(source, projection, doc);
    const added = change!.source.slice(change!.source.indexOf(table) + table.length);
    expect(added).toContain("\\begin{table}[htbp]\r\n\\centering\r\n");
  });
});

describe("rule geometry in the preview", () => {
  const layoutOf = (body: string) =>
    open(document(`\\begin{tabular}{ll}${body}\\end{tabular}`, "\\usepackage{booktabs,hhline}"))
      .table.attrs?.sourceMeta.tableLayout;
  it("draws \\hhline only over the columns it covers", () => {
    const layout = layoutOf(r`\hhline{~-}A&B\\`);
    expect(layout[0][0].top).toBe(false);
    expect(layout[0][1].top).toBe(true);
  });

  it("keeps the rule width written on a booktabs rule", () => {
    expect(layoutOf(r`\toprule[2pt]A&B\\`)[0][0].topWidth).toBe("2pt");
    expect(layoutOf(r`\toprule[3pt]A&B\\`)[0][0].topWidth).toBe("3pt");
    expect(layoutOf(r`\toprule[2pt]A&B\\\midrule C&D\\`)[1][0].topWidth).toBeUndefined();
    expect(latexTableRulePresentation("toprule", "2pt").width).toBe("calc(2 * 96px / 72.27)");
    expect(latexTableRulePresentation("toprule", "\\heavyrulewidth").width).toBe(
      "calc(0.8 * 96px / 72.27)",
    );
  });

  it("keeps a table whose partial rule crosses a merged cell as source", () => {
    const projection = projectLatexVisualDocument(
      document(
        r`\begin{tabular}{ll}\cmidrule(lr){1-1}\multicolumn{2}{c}{AB}\\\end{tabular}`,
        "\\usepackage{booktabs}",
      ),
    );
    expect(
      nodes(projection.content).some(
        (node) => node.attrs?.kind === "table" && node.attrs?.editable === true,
      ),
    ).toBe(false);
  });
});

describe("a float opened past a long run of spaces", () => {
  it("still holds the grid for its caption", () => {
    const grid = "\\begin{tabular}{l}\nA\\\\\n\\end{tabular}";
    const source = `\\begin${" ".repeat(100)}{table}\n\\centering\n${grid}\n\\end{table}`;
    const openingFrom = source.indexOf("\\begin{tabular}");
    const slot = latexTableCaptionSlot(
      source,
      { openingFrom, endingTo: openingFrom + grid.length },
      null,
    );
    expect(slot).not.toBeNull();
  });
});
