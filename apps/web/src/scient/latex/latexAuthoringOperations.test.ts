import { createScientexSession } from "@scientfactory/scientex";
import { describe, expect, it } from "vite-plus/test";
import { expectReversible, saveBlocks, openWhole } from "./latexVisualDocument.testkit";
import { editLatexTable, type LatexTableAction } from "@scientfactory/scientex/latexTableAuthoring";
import {
  setLatexEnvironmentOption,
  setLatexLayoutOpening,
  setLatexPanelRow,
} from "@scientfactory/scientex/latexObjectProperties";
import { latexLabelInventory, renameLatexLabel } from "./latexLabelAuthoring";
import { projectLatexVisualDocument, applyLatexVisualDocumentChange } from "./latexVisualDocument";
const doc = (body: string, setup = "") =>
  `\\documentclass{article}\n${setup}\n\\begin{document}\n${body}\n\\end{document}`;
const sourceOf = (value: { source: string } | { error: string }) => {
  expect(value).not.toHaveProperty("error");
  return (value as { source: string }).source;
};
const bounds = { firstRow: 0, lastRow: 0, firstColumn: 0, lastColumn: 1 };
const table =
  "\\begin{table}[htbp]\n\\centering\n\\begin{tabular}{|lr|}\n\\hline\nFirst & $x^2$\\\\\nSecond & End\\\\\n\\hline\n\\end{tabular}\n\\caption{Caption}\\label{tab:one}\n\\end{table}";

function projectEdit(before: string, after: string) {
  const full = doc(before);
  const projection = projectLatexVisualDocument(full);
  const replacement = openWhole(after, 0, full);
  const node = replacement.content.content![0]!;
  node.attrs = { ...node.attrs, sourceId: projection.content.content![0]!.attrs?.sourceId };
  const result = saveBlocks(full, projection, [node]);
  expect(result).not.toBeNull();
  expect(result!.source).toContain(after);
  return result!;
}

describe("source-owned table operations", () => {
  it.each<LatexTableAction>([
    { kind: "background", color: "blue!10", scope: "row" },
    { kind: "column", alignment: "right", width: "30mm", wrapping: "fixed" },
    { kind: "merge" },
    { kind: "multipage" },
  ])("preserves editable content through $kind", (action) => {
    const after = sourceOf(editLatexTable(table, bounds, action));
    const result = projectEdit(table, after);
    expect(result.source).toContain("$x^2$");
    expect(result.source).toContain("\\label{tab:one}");
  });
  it("colors span contents without stripping their wrappers", () => {
    const merged = sourceOf(editLatexTable(table, bounds, { kind: "merge" }));
    const colored = sourceOf(
      editLatexTable(merged, bounds, { kind: "background", scope: "cell", color: "blue!10" }),
    );
    projectEdit(merged, colored);
    expect(colored).toContain("\\multicolumn{2}{|c|}{\\cellcolor{blue!10}First $x^2$}");
  });
  it("keeps colors while editing a cell and supports empty inserted grids", () => {
    const session = createScientexSession(doc("Intro"));
    const p = session.paper;
    expect(
      p.command!(p.revision, { block: 0, field: 0, caret: 0 }, 0, {
        kind: "insertTable",
        rows: 2,
        columns: 2,
      }),
    ).toBe(true);
    const grid = session.blockSource(1)!.source;
    const colored = sourceOf(
      editLatexTable(grid, bounds, {
        kind: "background",
        scope: "table",
        color: "yellow!20",
      }),
    );
    const source = doc(colored);
    const projection = openWhole(source);
    const next = structuredClone(projection.content);
    next.content![0]!.attrs!.rows![1]![0] = "Typed";
    const changed = applyLatexVisualDocumentChange(source, projection, next);
    expect(changed?.source).toContain("\\cellcolor{yellow!20}Typed");
  });
  it("retains background when applying foreground color", () => {
    const colored = sourceOf(
      editLatexTable(table, bounds, { kind: "background", scope: "table", color: "yellow!20" }),
    );
    const text = sourceOf(
      editLatexTable(colored, bounds, { kind: "foreground", scope: "cell", color: "red" }),
    );
    projectEdit(colored, text);
    expect(text).toContain("\\cellcolor{yellow!20}\\textcolor{red}{First}");
  });
  it.each(["row", "column-structure"] as const)(
    "edits a colored %s without losing the color",
    (kind) => {
      const colored = sourceOf(
        editLatexTable(table, bounds, { kind: "background", scope: "table", color: "yellow!20" }),
      );
      for (const operation of ["insert-before", "insert-after", "delete", "next"] as const) {
        const next = sourceOf(editLatexTable(colored, bounds, { kind, operation }));
        projectEdit(colored, next);
        expect(next).toContain("\\cellcolor{yellow!20}");
      }
    },
  );
  it("adds repeated headers and a continuation footer to a longtable", () => {
    const long = sourceOf(editLatexTable(table, bounds, { kind: "multipage" }));
    const repeated = sourceOf(editLatexTable(long, bounds, { kind: "repeat-header", rows: 1 }));
    projectEdit(long, repeated);
    const foot = sourceOf(
      editLatexTable(repeated, bounds, { kind: "continuation", text: "Continued on next page" }),
    );
    projectEdit(repeated, foot);
    const colored = sourceOf(
      editLatexTable(foot, bounds, { kind: "background", scope: "cell", color: "blue!10" }),
    );
    projectEdit(foot, colored);
    expect(colored).toContain("Continued on next page");
  });
  it("terminates a final row before adding its bottom rule", () => {
    const before = "\\begin{tabular}{lr}A & B\\end{tabular}";
    projectEdit(
      before,
      sourceOf(editLatexTable(before, bounds, { kind: "rule", edge: "below", enabled: true })),
    );
  });
  it("refuses a selection that starts inside an existing span", () => {
    const merged = sourceOf(editLatexTable(table, bounds, { kind: "merge" }));
    expect(
      editLatexTable(merged, { ...bounds, firstColumn: 1, lastRow: 1 }, { kind: "merge" }),
    ).toHaveProperty("error");
  });
});

describe("container property operations", () => {
  it.each([
    ["\\begin{multicols}{2}\nText\n\\end{multicols}", { columns: 3 }],
    [
      "\\begin{minipage}[t]{0.46\\linewidth}\nText\n\\end{minipage}",
      { width: "0.3\\linewidth", alignment: "c", height: "30mm" },
    ],
  ] as const)("changes a layout wrapper losslessly", (before, options) => {
    projectEdit(before, sourceOf(setLatexLayoutOpening(before, options)));
  });
  it("adds a third panel and preserves its existing nested content", () => {
    const before =
      "\\begin{minipage}[t]{0.46\\linewidth}\nLeft $x^2$.\n\\end{minipage}\\hfill\n\\begin{minipage}[t]{0.46\\linewidth}\nRight\n\\end{minipage}";
    const after = sourceOf(setLatexPanelRow(before, [2, 1, 1], "auto"));
    projectEdit(before, after);
    expect(after).toContain("Left $x^2$.");
    expect(after.match(/\\begin\{minipage\}/gu)).toHaveLength(3);
  });
  it("edits listing options without interpreting literal TeX", () => {
    const before =
      "\\begin{lstlisting}[language=Python]\n\\section{literal}\nprint(1)\n\\end{lstlisting}";
    projectEdit(
      before,
      sourceOf(setLatexEnvironmentOption(before, "lstlisting", "numbers", "left")),
    );
  });
});

describe("document labels and colors", () => {
  it("renames labels only in known arguments", () => {
    const source = doc(
      "\\section{Target}\\label{sec:a}\n\\ref{sec:a}, \\hyperref[sec:a]{Target}.\n\\verb|\\ref{sec:a}|\n% \\ref{sec:a}",
    );
    const next = sourceOf(renameLatexLabel(source, "sec:a", "sec:b"));
    expect(next).toContain("\\hyperref[sec:b]");
    expect(next).toContain("\\verb|\\ref{sec:a}|");
    expect(latexLabelInventory(next).targets[0]?.uses).toBe(2);
  });
  it("renames comma-separated references without changing their trivia, opaque source or exact undo bytes", () => {
    const source = doc(
      "\\label{sec:a}\r\n\\cref{ sec:a , other,sec:a }\r\n\\begin{verbatim}\r\n\\label{sec:a}\\ref{sec:a}\r\n\\end{verbatim}\r\n% \\ref{sec:a}\r\n😀",
    );
    const result = renameLatexLabel(source, "sec:a", "sec:b");
    expect(result).not.toHaveProperty("error");
    if ("error" in result) throw new Error(result.error);
    expect(result.source).toBe(
      source
        .replace("\\label{sec:a}", "\\label{sec:b}")
        .replace("{ sec:a , other,sec:a }", "{ sec:b , other,sec:b }"),
    );
    expectReversible(source, result);
    expect(renameLatexLabel(source, "sec:a", "bad label")).toHaveProperty("error");
    expect(renameLatexLabel(source + "\\input{another}", "sec:a", "sec:b")).toHaveProperty("error");
  });
});
