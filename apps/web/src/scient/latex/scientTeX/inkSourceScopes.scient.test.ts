import { expect, it } from "vite-plus/test";
import { rangeFixture } from "../scientTeXRangeFixture";
import { createInkSession } from "./inkDocument";
import { inkSourceScopes } from "./inkSourceScopes";

function open(body: string, setup = "") {
  const f = rangeFixture(body, setup);
  const session = createInkSession(f.doc, f.read().editorSnapshot, {
    read: f.read,
    write: f.write,
    reveal: () => {},
  });
  return {
    session,
    inspect(field: number, start = 0, end = start, block = 0) {
      return inkSourceScopes(session, block, {
        active: { block, field, caret: start },
        selectionStart: start,
        selectionEnd: end,
        multiBlock: false,
      }).map((scope) => ({
        ...scope,
        source: session.current().source.slice(scope.from, scope.to),
      }));
    },
  };
}

it("targets the second copy of an inline fraction by address and expands to the enclosing paragraph", () => {
  const equation = "\\frac{1}{2}";
  const paragraph = "Twin $" + equation + "$ and $" + equation + "$.";
  const { inspect, session } = open(paragraph);
  const scopes = inspect(8);
  expect(scopes.map((s) => s.source)).toEqual([equation, "$" + equation + "$", paragraph]);
  expect(scopes[0]).toMatchObject({
    from: session.current().source.lastIndexOf(equation),
    kind: "math",
    wrap: "inline",
    preview: "auto",
  });
  expect(inspect(8, 0, 1)[0]).toMatchObject({ kind: "selection", source: "2", wrap: "inline" });
  expect(inspect(0, 0, 2)[0]).toMatchObject({ kind: "selection", source: "Tw", preview: "manual" });
});

it("preserves display environments and keeps prose and headings source-only by default", () => {
  const equation = "\\begin{equation}x+1\\end{equation}";
  const { inspect } = open("Prose.\r\n\r\n" + equation + "\r\n\r\n\\section{Next}");
  expect(inspect(0)[0]).toMatchObject({ preview: "manual", source: "Prose." });
  expect(inspect(0, 0, 0, 1)[0]).toMatchObject({ kind: "math", source: equation, preview: "auto" });
  expect(inspect(0, 0, 0, 2)[0]).toMatchObject({
    kind: "heading",
    source: "\\section{Next}",
    preview: "manual",
  });
});

it("chooses a formula within its cell and preserves adjacent cells and CRLF", () => {
  const formula = "\\Prob{X_t=\\station{B}}";
  const table = "\\begin{longtable}{cc}\r\n$t$ & $" + formula + "$\\\\\r\n\\end{longtable}";
  const { inspect, session } = open(
    table,
    "\\usepackage{amsmath,amssymb,longtable,xcolor}\r\n" +
      "\\newcommand{\\Prob}[1]{\\mathbb{P}\\!\\left(#1\\right)}\r\n" +
      "\\newcommand{\\station}[1]{\\textsf{\\textcolor{blue}{#1}}}\r\n",
  );
  const field = session.paper.block(0).fields.findIndex((f) => f.cell?.column === 1 && f.math);
  expect(field).toBeGreaterThanOrEqual(0);
  const scopes = inspect(field);
  expect(scopes[0]).toMatchObject({ kind: "math", source: formula, wrap: "inline" });
  expect(scopes.at(-1)).toMatchObject({ kind: "table", source: table });
});

it.each(["\\ref{missing}", "\\cite{missing}"])(
  "addresses an adjacent reference token %s without the sentence",
  (command) => {
    const { inspect } = open("Read " + command + " now.");
    expect(inspect(0, 5)[0]).toMatchObject({ kind: "reference", source: command, preview: "none" });
  },
);

it("uses exact structural selection endpoints and refuses noncontiguous rectangles", () => {
  const { session } = open("First.\r\n\r\nSecond.");
  const from = { block: 0, field: 0, caret: 2 },
    to = { block: 1, field: 0, caret: 2 };
  const view = {
    active: to,
    multiBlock: true,
    selectionStart: 0,
    selectionEnd: 0,
    selectionRange: { from, to },
  };
  const scopes = inkSourceScopes(session, 1, view);
  expect(scopes).toHaveLength(1);
  expect(session.current().source.slice(scopes[0]!.from, scopes[0]!.to)).toBe("rst.\r\n\r\nSe");
  expect(
    inkSourceScopes(session, 1, {
      ...view,
      selectionRange: { from, to, cells: { top: 0, bottom: 1, left: 0, right: 1 } },
    }),
  ).toEqual([]);
});

it("separates an image command with options from the figure caption", () => {
  const command = "\\includegraphics[width=0.8\\linewidth]{plot.png}";
  const { session, inspect } = open(
    [
      "\\begin{figure}[htbp]",
      "\\centering",
      command,
      "\\caption{Sample plot}",
      "\\end{figure}",
    ].join("\n"),
    "\\usepackage{graphicx}\n",
  );
  expect(inspect(0)[0]).toMatchObject({
    kind: "caption",
    source: "Sample plot",
    preview: "manual",
  });
  const image = session.sourceContext(0, undefined, "")?.artwork;
  expect(image?.kind).toBe("image");
  expect(session.blockSource(0)?.source.slice(image!.from, image!.to)).toBe(command);
});

it("resolves a plain table cell separately from the caption and table", () => {
  const table =
    "\\begin{table}\\caption{Names}\\begin{tabular}{lr}A & North\\\\\\end{tabular}\\end{table}";
  const { session, inspect } = open(table);
  const field = session.paper.block(0).fields.findIndex((f) => f.text === "North");
  expect(field).toBeGreaterThanOrEqual(0);
  expect(inspect(field)[0]).toMatchObject({ kind: "cell", source: "North", preview: "manual" });
  expect(inspect(0)[0]).toMatchObject({ kind: "caption", source: "Names", preview: "manual" });
});

it("follows the caret into the second styled phrase and expands nested marks in order", () => {
  const phrase = "\\textbf{a \\emph{word}}";
  const paragraph = phrase + " and " + phrase + ".";
  const { inspect, session } = open(paragraph);
  const index = session.paper.block(0).fields.findLastIndex((f) => f.text === "word");
  const scopes = inspect(index, 2);
  expect(scopes.map((s) => s.source)).toEqual(["\\emph{word}", phrase, paragraph]);
  expect(scopes[0]?.from).toBe(session.current().source.lastIndexOf("\\emph"));
});
