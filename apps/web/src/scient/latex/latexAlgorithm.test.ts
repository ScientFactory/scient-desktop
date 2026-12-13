import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { algorithmLineLayout } from "./latexAlgorithm";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";

const document = (body: string, preamble: string) =>
  `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\nAfter text.\n\\end{document}\n`;
const crlf = (source: string) => source.replace(/\n/gu, "\r\n");
const pseudocode = "\\usepackage{algorithm}\n\\usepackage{algpseudocode}";
const uppercase = "\\usepackage{algorithm}\n\\usepackage{algorithmic}";
const twoE = "\\usepackage[ruled,vlined]{algorithm2e}";

function walk(node: JSONContent): JSONContent[] {
  return [node, ...(node.content ?? []).flatMap(walk)];
}
function project(source: string) {
  const projection = projectLatexVisualDocument(source);
  return { projection, content: structuredClone(projection.content) };
}
const algorithm = (source: string) => project(source).content.content![0]!;
const lines = (source: string) =>
  algorithm(source).content!.map((line) => String(line.attrs!.command));
function save(source: string, change: (content: JSONContent) => void) {
  const { projection, content } = project(source);
  change(content);
  return applyLatexVisualDocumentChange(source, projection, content)?.source ?? null;
}
/** Replace text inside the first text node that contains it. */
const retype = (from: string, to: string) => (content: JSONContent) => {
  const node = walk(content).find((item) => item.type === "text" && item.text?.includes(from));
  if (!node) throw new Error(`no text ${from}`);
  node.text = node.text!.replace(from, to);
};
/** No raw fallback, no-change save, a narrow edit and an edit in the next paragraph. */
function fidelity(source: string, from: string, to: string) {
  expect(walk(project(source).content).some((node) => node.type === "latexRawBlock")).toBe(false);
  expect(save(source, () => {})).toBe(source);
  expect(save(source, retype(from, to))).toBe(source.replace(from, to));
  expect(save(source, retype("After text.", "Later text."))).toBe(
    source.replace("After text.", "Later text."),
  );
}
const atoms = (source: string) =>
  walk(algorithm(source))
    .filter((node) => node.attrs?.argument === "algorithmKeyword")
    .map((node) => [node.attrs!.raw, node.attrs!.linkText]);

describe("algpseudocode", () => {
  const source = document(
    [
      "\\begin{algorithm}[t]",
      "\\caption{Search}\\label{alg:search}",
      "\\begin{algorithmic}[1]",
      "\\Require list $A$ % sorted",
      "\\Procedure{Find}{$A, x$}",
      "\t\\State $i \\gets 0$\\Comment{start  here}",
      "\t\\Repeat",
      "\t\t\\State $r \\gets$ \\Call{Step}{$i$} and more",
      "\t\\Until{$i > n$}",
      "\t\\Loop",
      "\t\t\\State \\Return $r$",
      "\t\\EndLoop",
      "\\EndProcedure",
      "\\end{algorithmic}",
      "\\end{algorithm}",
    ].join("\n"),
    pseudocode,
  );

  it("opens procedures, calls, repeat and loop rows", () => {
    expect(lines(source)).toEqual([
      "Require",
      "Procedure",
      "State",
      "Repeat",
      "State",
      "Until",
      "Loop",
      "Return",
      "EndLoop",
      "EndProcedure",
    ]);
    expect(atoms(source)).toEqual([
      ["}{", "("],
      ["}", ")"],
      ["\\Call{Step}{$i$}", "Step($i$)"],
    ]);
  });

  it("patches only edited bytes in text, comments, procedure names and calls' neighbours", () => {
    fidelity(source, "and more", "and less");
    fidelity(crlf(source), "and more", "and less");
    expect(save(source, retype("start", "begin"))).toBe(
      source.replace("start  here", "begin  here"),
    );
    expect(save(source, retype("Find", "Locate"))).toBe(source.replace("{Find}", "{Locate}"));
    expect(save(source, retype("list ", "array "))).toBe(source.replace("list $A$", "array $A$"));
  });

  const step = (text: string): JSONContent => ({
    type: "latexAlgorithmLine",
    attrs: { command: "State" },
    content: [{ type: "text", text }],
  });
  const rows = (content: JSONContent) => content.content![0]!.content!;

  it("writes only an added or removed step, in its neighbours' indentation", () => {
    expect(save(source, (content) => void rows(content).splice(2, 0, step("new")))).toBe(
      source.replace("\t\\State $i", "\t\\State new\n\t\\State $i"),
    );
    expect(save(source, (content) => void rows(content).splice(4, 1))).toBe(
      source.replace("\n\t\t\\State $r \\gets$ \\Call{Step}{$i$} and more", ""),
    );
    expect(save(crlf(source), (content) => void rows(content).splice(10, 0, step("end")))).toBe(
      crlf(source).replace("\\EndProcedure", "\\EndProcedure\r\n\\State end"),
    );
    expect(save(source, (content) => void rows(content).splice(0, 0, step("first")))).toBe(
      source.replace("\\Require", "\\State first\n\\Require"),
    );
  });
});

describe("uppercase algorithmic", () => {
  const source = document(
    [
      "\\begin{algorithm}",
      "\\begin{algorithmic}[1]",
      "\\REQUIRE $n \\geq 0$",
      "\\ENSURE $y = x^n$",
      "\\STATE $y \\leftarrow 1$",
      "\\IF{$n < 0$ \\AND \\TRUE}",
      "  \\STATE $X \\leftarrow 1 / x$ \\COMMENT{invert}",
      "\\ELSIF{$n = 0$}",
      "  \\RETURN $1$",
      "\\ELSE",
      "  \\STATE keep",
      "\\ENDIF",
      "\\FOR{$i = 1$ \\TO $n$}",
      "  \\STATE $y \\leftarrow y x$",
      "\\ENDFOR",
      "\\WHILE{$N \\neq 0$}",
      "  \\STATE halve",
      "\\ENDWHILE",
      "\\end{algorithmic}",
      "\\caption{Power}",
      "\\label{alg:power}",
      "\\end{algorithm}",
    ].join("\n"),
    uppercase,
  );

  it("opens as the same rows as algpseudocode, with a caption after the steps", () => {
    expect(lines(source)).toEqual([
      "Require",
      "Ensure",
      "State",
      "If",
      "State",
      "ElsIf",
      "Return",
      "Else",
      "State",
      "EndIf",
      "For",
      "State",
      "EndFor",
      "While",
      "State",
      "EndWhile",
    ]);
    expect(algorithm(source).attrs).toMatchObject({
      title: "Power",
      layout: { dialect: "algorithmic", captioned: true, label: "alg:power", interval: 1 },
    });
  });

  it("edits text, comments and the caption in place", () => {
    fidelity(source, "keep", "retain");
    expect(save(source, retype("invert", "reciprocal"))).toBe(
      source.replace("invert", "reciprocal"),
    );
    expect(
      save(source, (content) => {
        content.content![0]!.attrs!.title = "Powers";
      }),
    ).toBe(source.replace("\\caption{Power}", "\\caption{Powers}"));
  });

  it("writes new steps in uppercase", () => {
    const result = save(source, (content) => {
      content.content![0]!.content!.splice(3, 0, {
        type: "latexAlgorithmLine",
        attrs: { command: "State" },
        content: [{ type: "text", text: "new" }],
      });
    });
    expect(result).toContain("\\STATE $y \\leftarrow 1$\n\\STATE new\n\\IF{");
  });
});

describe("algorithm2e", () => {
  const source = document(
    [
      "\\begin{algorithm}[H]",
      "\\DontPrintSemicolon",
      "\\LinesNumbered",
      "\\SetKwInOut{Input}{input}",
      "\\KwData{A list $L$ of $n$ items}",
      "\\Input{a threshold}",
      "\\KwResult{The sorted list}",
      "$s \\gets 0$\\;",
      "\\tcp{scan every item}",
      "\\For{$i=1$ \\KwTo $n$}{",
      "\t\\eIf{$L_i > t$}{",
      "\t\tkeep $L_i$ % 50% of cases\\;",
      "\t}{",
      "\t\tdrop it\\;",
      "\t}",
      "\t\\uIf{$i = 1$}{first\\;}",
      "\t\\ElseIf{$i = 2$}{second\\tcp*[r]{side}}",
      "}",
      "\\While{$s < 10$}{$s \\gets s + 1$\\;}",
      "\\Repeat{$s = 0$}{$s \\gets s - 1$\\;}",
      "\\KwRet{$s$}\\;",
      "\\caption{Select}\\label{alg:select}",
      "\\end{algorithm}",
    ].join("\n"),
    twoE,
  );

  it("renders structure, keywords and the trailing caption", () => {
    expect(lines(source)).toEqual([
      "KwData",
      "KwIn",
      "KwResult",
      "KwLine",
      "KwComment",
      "KwFor",
      "KwIf",
      "KwLine",
      "KwElse",
      "KwLine",
      "KwEnd",
      "KwIf",
      "KwLine",
      "KwElseIf",
      "KwState",
      "KwEnd",
      "KwEnd",
      "KwWhile",
      "KwLine",
      "KwEnd",
      "KwRepeat",
      "KwLine",
      "KwUntil",
      "KwLine",
    ]);
    expect(algorithm(source).attrs).toMatchObject({
      title: "Select",
      layout: { dialect: "algorithm2e", interval: 1, label: "alg:select", placement: "H" },
    });
    expect(atoms(source)).toEqual([
      ["\\KwTo", "\\textbf{to}"],
      ["\\KwRet{$s$}", "\\textbf{return} $s$"],
    ]);
    const layout = algorithmLineLayout(lines(source), 1)!;
    expect(layout.map((row) => row.indent)).toEqual([
      0, 0, 0, 0, 0, 0, 1, 2, 1, 2, 1, 1, 2, 1, 2, 1, 0, 0, 1, 0, 0, 1, 0, 0,
    ]);
  });

  it("patches only edited bytes in conditions, statements, data lines and comments", () => {
    fidelity(source, "drop it", "discard it");
    fidelity(crlf(source), "drop it", "discard it");
    expect(save(source, retype("A list ", "An array "))).toBe(source.replace("A list", "An array"));
    expect(save(source, retype("a threshold", "the limit"))).toBe(
      source.replace("a threshold", "the limit"),
    );
    expect(save(source, retype("scan every item", "scan all"))).toBe(
      source.replace("scan every item", "scan all"),
    );
    expect(save(source, retype("side", "note"))).toBe(source.replace("{side}", "{note}"));
    expect(save(source, retype("keep ", "hold "))).toBe(source.replace("keep $L_i$", "hold $L_i$"));
    expect(
      save(source, (content) => {
        content.content![0]!.attrs!.title = "Pick";
      }),
    ).toBe(source.replace("\\caption{Select}", "\\caption{Pick}"));
  });

  it("refuses structural edits it cannot write as algorithm2e", () => {
    expect(
      save(source, (content) => {
        content.content![0]!.content!.splice(4, 1);
      }),
    ).toBeNull();
    expect(
      save(source, (content) => {
        content.content![0]!.attrs!.layout.interval = 0;
      }),
    ).toBeNull();
  });

  it("reads declared functions and programs, one-line forms and unended chains", () => {
    const merge = document(
      [
        "\\begin{algorithm}[h]",
        "\\SetKwFunction{FMerge}{Merge}\\SetKwFunction{FSort}{Sort}",
        "\\SetKwProg{Fn}{Function}{:}{}",
        "\\Fn{\\FSort{$A$}}{",
        "  \\lIf{$|A|\\le1$}{\\Return $A$}",
        "  \\ForEach{half $H$ of $A$}{sort $H$ recursively\\;}",
        "  \\uIf{$x$}{one\\;}",
        "  \\Return \\FMerge{$L$, $R$}\\;",
        "}",
        "\\caption{Merge sort}",
        "\\end{algorithm}",
      ].join("\n"),
      twoE,
    );
    expect(lines(merge)).toEqual([
      "KwFunction",
      "KwLineIf",
      "KwForEach",
      "KwState",
      "KwEnd",
      "KwIf",
      "KwState",
      "KwBlockEnd",
      "KwState",
      "KwBlockEnd",
    ]);
    expect(atoms(merge)).toEqual([
      ["\\FSort{$A$}", "Sort($A$)"],
      ["}{", "\\textbf{then}"],
      ["\\Return", "\\textbf{return} "],
      ["\\Return", "\\textbf{return} "],
      ["\\FMerge{$L$, $R$}", "Merge($L$, $R$)"],
    ]);
    fidelity(merge, "recursively", "in turn");
    expect(save(merge, retype("one", "first"))).toBe(merge.replace("{one", "{first"));
  });

  it("locks a statement piece it cannot map and keeps the rest editable", () => {
    const macro = document(
      ["\\begin{algorithm}", "\\mystep{$x$} now\\;", "plain step\\;", "\\end{algorithm}"].join(
        "\n",
      ),
      twoE,
    );
    expect(atoms(macro)).toEqual([["\\mystep{$x$} now", "\\mystep{$x$} now"]]);
    fidelity(macro, "plain step", "plain move");
  });
});
