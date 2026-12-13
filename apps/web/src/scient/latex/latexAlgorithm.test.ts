import type { JSONContent } from "@tiptap/core";
import { Schema } from "@tiptap/pm/model";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { describe, expect, it } from "vite-plus/test";
import { algorithmLineLayout, algorithmRowIdentity, parseLatexAlgorithm } from "./latexAlgorithm";
import {
  algorithmStepSelection,
  editAlgorithmSteps,
  type AlgorithmStepOperation,
} from "./latexAlgorithmEditing";
import { latexSelectionClipboard } from "./latexClipboard";
import {
  applyLatexVisualDocumentChange,
  projectLatexVisualDocument,
  serializeLatexVisualBlock,
} from "./latexVisualDocument";

const document = (body: string, preamble: string) =>
  `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\nAfter text.\n\\end{document}\n`;
const crlf = (source: string) => source.replace(/\n/gu, "\r\n");
const pseudocode = "\\usepackage{algorithm}\n\\usepackage{algpseudocode}";
const uppercase = "\\usepackage{algorithm}\n\\usepackage{algorithmic}";
const twoE = "\\usepackage[ruled,lined]{algorithm2e}";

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

describe("algpseudocode input and output lines", () => {
  const preamble = `${pseudocode}
\\algnewcommand\\algorithmicinput{\\textbf{Input:}}
\\algnewcommand\\algorithmicoutput{\\textbf{Output:}}
\\algnewcommand\\Input{\\item[\\algorithmicinput]}
\\algnewcommand\\Output{\\item[\\algorithmicoutput]}`;
  const source = document(
    [
      "\\begin{algorithm}[ht!]",
      "\\caption{Estimate.}",
      "\\begin{algorithmic}[1]",
      "",
      "    \\Input Labeled data $X$, level $\\alpha$.",
      "",
      "    \\State Fit the weight:",
      "    \\[ \\hat\\lambda \\leftarrow 1 \\]",
      "",
      "    \\For{each time $t$}",
      "        \\State Compute the bound. % edge case",
      "    \\EndFor",
      "    ",
      "    \\Output Point estimates.",
      "    ",
      "\\end{algorithmic}",
      "\\end{algorithm}",
    ].join("\n"),
    preamble,
  );

  it("draws them as unnumbered keyword lines and edits their text in place", () => {
    expect(lines(source)).toEqual(["Input", "State", "For", "State", "EndFor", "Output"]);
    expect(algorithmLineLayout(lines(source), 1)?.map((row) => row.number)).toEqual([
      "",
      "1:",
      "2:",
      "3:",
      "4:",
      "",
    ]);
    fidelity(source, "Labeled data", "Unlabeled data");
    fidelity(crlf(source), "Point estimates.", "Point estimates and bounds.");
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
      // \\DontPrintSemicolon: the starred side comment ends the step without one.
      "KwLine",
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
      "KwProgram",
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
      ["\\Fn{", "\\textbf{Function}"],
      ["\\FSort{$A$}", "Sort($A$)"],
      ["}{", ":"],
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

/** The editor's algorithm nodes, enough to run Steps operations as the menu does. */
const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "inline*", attrs: { sourceId: { default: null } } },
    text: { group: "inline" },
    latexInlineCommand: {
      group: "inline",
      inline: true,
      atom: true,
      attrs: {
        name: { default: "command" },
        argument: { default: "" },
        linkText: { default: null },
        raw: { default: "" },
      },
    },
    latexScientific: {
      group: "block",
      content: "latexAlgorithmLine+",
      attrs: Object.fromEntries(
        ["environment", "title", "raw", "sourceId", "layout"].map((name) => [
          name,
          { default: null },
        ]),
      ),
    },
    latexAlgorithmLine: {
      content: "inline*",
      attrs: { command: { default: "State" }, source: { default: null } },
    },
    latexAlgorithmComment: {
      group: "inline",
      inline: true,
      content: "inline*",
      attrs: { kind: { default: null } },
    },
    latexRichPreview: {
      group: "block",
      atom: true,
      attrs: Object.fromEntries(
        [
          "kind",
          "environment",
          "body",
          "title",
          "caption",
          "label",
          "raw",
          "editable",
          "sourceMeta",
          "sourceId",
        ].map((name) => [name, { default: null }]),
      ),
    },
  },
  marks: { bold: {} },
});

/** Run one Steps operation with the caret in `row` (or rows `row`..`to`) and save it. */
function step(
  source: string,
  operation: AlgorithmStepOperation,
  row: number,
  options: { kind?: string; to?: number } = {},
) {
  const { projection, content } = project(source);
  const index = content.content!.findIndex((node) => node.type === "latexScientific");
  const doc = schema.node("doc", null, [schema.nodeFromJSON(content.content![index]!)]);
  const node = doc.child(0);
  const start = (at: number) => {
    let position = 2;
    for (let child = 0; child < at; child++) position += node.child(child).nodeSize;
    return position;
  };
  const selection = TextSelection.create(
    doc,
    start(row),
    options.to === undefined ? start(row) : start(options.to) + 1,
  );
  const selected = algorithmStepSelection(node, 0, selection);
  const changed = selected && editAlgorithmSteps(node, selected, operation, options.kind);
  if (!changed) return "steps refused";
  content.content![index] = node.type
    .create(
      node.attrs,
      changed.rows.map((item) => schema.nodeFromJSON(item)),
    )
    .toJSON();
  return applyLatexVisualDocumentChange(source, projection, content)?.source ?? null;
}

describe("review findings", () => {
  // Re-check B4: a Unicode letter continues a control word, so an edit may not join one.
  it.each([
    ["\\begin{algorithmic}\n\\STATE a \\AND!א\n\\end{algorithmic}", uppercase, "!א", "א"],
    ["\\begin{algorithmic}\n\\STATE a \\AND!b\n\\end{algorithmic}", uppercase, "!b", "b"],
    ["\\begin{algorithmic}\n\\State!éclair\n\\end{algorithmic}", pseudocode, "!éclair", "éclair"],
  ])("refuses joining a keyword to a letter in %s", (body, preamble, from, to) => {
    const source = document(body, preamble);
    expect(save(source, retype(from, to))).toBeNull();
    expect(save(source, retype(from, `${from}x`))).toBe(source.replace(from, `${from}x`));
  });

  const listings = `${pseudocode}\n\\usepackage{listings}`;
  const steps = (...rows: string[]) =>
    document(["\\begin{algorithmic}", ...rows, "\\end{algorithmic}"].join("\n"), listings);
  const raw = (source: string) =>
    walk(project(source).content).some((node) => node.type === "latexRawBlock");

  // Finding 1: inline code that spells a step command stays inside its step.
  it("never splits a step at a command inside inline code", () => {
    const source = steps("\\State x \\lstinline|\\State y| here", "\\State y");
    expect(lines(source)).toEqual(["State", "State"]);
    expect(step(source, "remove", 1)).toBe(source.replace("\n\\State y\n", "\n"));
    expect(step(source, "remove", 0)).toBe(
      source.replace("\\State x \\lstinline|\\State y| here\n", ""),
    );
    expect(raw(steps("\\State x \\lstinline|oops", "\\State y"))).toBe(true);
    expect(lines(steps("\\State a \\verb|%| b", "\\State c"))).toEqual(["State", "State"]);
  });

  // Finding 6: a locked piece is never removed or rewritten by saving.
  it("refuses removing a locked piece from a row", () => {
    const upper = document(
      "\\begin{algorithmic}\n\\IF{a \\AND b}\n\\STATE yes\n\\ENDIF\n\\end{algorithmic}",
      uppercase,
    );
    const call = steps("\\State test \\Call{Go}{x} now");
    for (const source of [upper, call])
      expect(
        save(source, (content) => {
          // Cut the atom as the editor does: the text around it joins into one node.
          const line = content.content![0]!.content![0]!;
          const text = (line.content ?? [])
            .filter((node) => node.type === "text")
            .map((node) => node.text)
            .join("");
          expect(text.length).toBeGreaterThan(0);
          expect(line.content!.some((node) => node.type === "latexInlineCommand")).toBe(true);
          line.content = [{ type: "text", text }];
        }),
      ).toBeNull();
  });

  it("adds a comment after the row text without rewriting the row", () => {
    const source = steps("\\State   one   here", "\\State two");
    expect(step(source, "comment", 0)).toBe(
      source.replace("\\State   one   here", "\\State   one   here \\Comment{}"),
    );
    const upper = document(
      "\\begin{algorithmic}\n\\STATE   one   here\n\\end{algorithmic}",
      uppercase,
    );
    expect(step(upper, "comment", 0)).toBe(
      upper.replace("\\STATE   one   here", "\\STATE   one   here \\COMMENT{}"),
    );
  });

  // Finding 7: Steps acts on the selected rows and leaves everything else in place.
  it("deletes a step and keeps the comments after it where they are", () => {
    const source = steps("\\State keep", "  \\State delete % note", "  % keep me", "\\State next");
    expect(step(source, "remove", 1)).toBe(source.replace("  \\State delete % note", "  % note"));
  });

  it("wraps steps at their boundaries, keeping spaces and tabs", () => {
    const source = steps("\\State first  ", "\t\\State second", "\\State next");
    expect(step(source, "wrap", 0, { kind: "If", to: 1 })).toBe(
      source.replace(
        "\\State first  \n\t\\State second\n",
        "\\If{}\n\\State first  \n\t\\State second\n\\EndIf\n",
      ),
    );
  });

  it("removes a CRLF row with its own line ending and trailing spaces", () => {
    const source = crlf(
      document(
        "\\begin{algorithmic}\n\\STATE keep\n  \\STATE delete   \n\\STATE next\n\\end{algorithmic}",
        uppercase,
      ),
    );
    expect(step(source, "remove", 1)).toBe(source.replace("  \\STATE delete   \r\n", ""));
  });

  it("deletes the selected one of two steps that read the same", () => {
    const source = steps("\\State   same", "\t\\State same", "\\State next");
    expect(step(source, "remove", 0)).toBe(source.replace("\\State   same\n", ""));
    expect(step(source, "remove", 1)).toBe(source.replace("\t\\State same\n", ""));
    // Without Steps' identity the two rows are indistinguishable: saving refuses.
    expect(save(source, (content) => void content.content![0]!.content!.splice(0, 1))).toBeNull();
  });

  it("matches rows by content when their Steps identity is from an earlier save", () => {
    const before = steps("\\State gone", "\\State same", "\\State same");
    const parsed = parseLatexAlgorithm(String(algorithm(before).attrs!.raw))!;
    const source = before.replace("\\State gone\n", "");
    expect(
      save(source, (content) => {
        const rows = content.content![0]!.content!;
        rows.forEach((row, index) => {
          row.attrs!.source = algorithmRowIdentity(
            String(algorithm(before).attrs!.raw),
            parsed.rows[index + 1]!,
          );
        });
        (rows[1]!.content![0] as { text: string }).text = "changed";
      }),
    ).toBe(source.replace("\\State same\n\\end", "\\State changed\n\\end"));
  });

  it("moves whole lines and leaves comments between them in place", () => {
    const source = steps("\\State a % one", "% between", "\t\\State b");
    expect(step(source, "up", 1)).toBe(
      source.replace(
        "\\State a % one\n% between\n\t\\State b",
        "\t\\State b\n% between\n\\State a % one",
      ),
    );
  });

  it("unwraps a condition into a step that keeps its text", () => {
    const source = steps("\\If{a}", "  \\State x", "\\EndIf");
    expect(step(source, "unwrap", 0)).toBe(
      source.replace("\\If{a}\n  \\State x\n\\EndIf", "\\State a\n  \\State x"),
    );
  });

  // Re-check B5: unwrap changes only the wrapper; the condition keeps its bytes.
  it.each([
    ["\\If{a % keep\n b}", "\\State a % keep\n b"],
    ["\\If{{\\bf Alpha}   Beta}", "\\State {\\bf Alpha}   Beta"],
    ["\\If{ a } \\Comment{c}", "\\State a \\Comment{c}"],
  ])("unwraps %s in place", (condition, unwrapped) => {
    const source = steps(condition, "\\State OK", "\\EndIf");
    expect(step(source, "unwrap", 0)).toBe(
      source.replace(`${condition}\n\\State OK\n\\EndIf`, `${unwrapped}\n\\State OK`),
    );
  });

  // Re-check BD11: an Else with only a comment becomes a step with that comment.
  it.each([0, 4])("unwraps a condition whose Else has a comment from row %i", (row) => {
    const source = steps("\\If{a}", "\\State b", "\\Else \\Comment{why}", "\\State c", "\\EndIf");
    expect(step(source, "unwrap", row)).toBe(
      source.replace(
        "\\If{a}\n\\State b\n\\Else \\Comment{why}\n\\State c\n\\EndIf",
        "\\State a\n\\State b\n\\State \\Comment{why}\n\\State c",
      ),
    );
  });

  it("unwraps an uppercase condition in place", () => {
    const source = document(
      "\\begin{algorithmic}\n\\IF{ {\\bf Alpha}   Beta } \\COMMENT{c}\n\\STATE OK\n\\ENDIF\n\\end{algorithmic}",
      uppercase,
    );
    expect(step(source, "unwrap", 0)).toBe(
      source.replace(
        "\\IF{ {\\bf Alpha}   Beta } \\COMMENT{c}\n\\STATE OK\n\\ENDIF",
        "\\STATE {\\bf Alpha}   Beta \\COMMENT{c}\n\\STATE OK",
      ),
    );
  });

  // Finding 15: procedures are one unit; uppercase has no unnumbered step.
  it("deletes a procedure with its end", () => {
    const source = steps("\\Procedure{Foo}{x}", "\\State y", "\\EndProcedure", "\\State last");
    expect(step(source, "remove", 0)).toBe(
      source.replace("\\Procedure{Foo}{x}\n\\State y\n\\EndProcedure\n", ""),
    );
    expect(step(source, "unwrap", 1)).toBe("steps refused");
  });

  it("keeps refusing an unnumbered step in uppercase algorithmic", () => {
    const upper = document("\\begin{algorithmic}\n\\STATE hello\n\\end{algorithmic}", uppercase);
    expect(step(upper, "add", 0, { kind: "Statex" })).toBeNull();
    expect(step(upper, "add", 0, { kind: "State" })).toBe(
      upper.replace("\\STATE hello", "\\STATE hello\n\\STATE"),
    );
  });

  // Finding 12: algorithm2e end lines, semicolons and comment kinds as TeX prints them.
  it("hides end lines and semicolons that algorithm2e does not print", () => {
    const source = document(
      [
        "\\begin{algorithm}",
        "\\DontPrintSemicolon",
        "\\SetAlgoNoEnd",
        "\\If{ok}{work\\;}",
        "next\\tcp*{ok}",
        "\\tcc{note}",
        "\\SetKwProg{Fn}{Function}{:}{finish}",
        "\\Fn{Go}{work\\;}",
        "\\end{algorithm}",
      ].join("\n"),
      twoE,
    );
    expect(lines(source)).toEqual([
      "KwIf",
      "KwLine",
      "KwBlockEnd",
      "KwLine",
      "KwComment",
      "KwProgram",
      "KwLine",
      "KwBlockEnd",
    ]);
    const comments = walk(algorithm(source)).filter(
      (node) => node.type === "latexAlgorithmComment",
    );
    expect(comments.map((node) => node.attrs!.kind)).toEqual([null, "tcc"]);
    expect(save(source, () => {})).toBe(source);
    for (const preamble of [
      "\\usepackage[vlined]{algorithm2e}",
      "\\usepackage[noend]{algorithm2e}",
    ]) {
      const ends = document("\\begin{algorithm}\n\\If{ok}{work\\;}\n\\end{algorithm}", preamble);
      expect(lines(ends)).toEqual(["KwIf", "KwState", "KwBlockEnd"]);
      fidelity(ends, "work", "rest");
    }
    const lined = document(
      "\\begin{algorithm}\n\\SetAlgoLined\n\\If{ok}{work\\;}\n\\end{algorithm}",
      "\\usepackage[vlined]{algorithm2e}",
    );
    expect(lines(lined)).toEqual(["KwIf", "KwState", "KwEnd"]);
  });

  // Finding 13: a declared program prints its own words.
  it("shows a declared program's keyword, punctuation and end text", () => {
    const source = document(
      "\\begin{algorithm}\n\\SetKwProg{Fn}{Function}{:}{finish}\n\\Fn{Go}{work\\;}\n\\end{algorithm}",
      twoE,
    );
    expect(lines(source)).toEqual(["KwProgram", "KwState", "KwProgramEnd"]);
    expect(atoms(source)).toEqual([
      ["\\Fn{", "\\textbf{Function}"],
      ["}{", ":"],
      ["}", "\\textbf{finish}"],
    ]);
    fidelity(source, "Go", "Run");
  });

  // Finding 14: copying a whole block carries its exact source.
  it("copies a whole algorithm or code block as its source", () => {
    const algorithmSource = "\\begin{algorithmic}\n\\STATE one\n\\STATE two\n\\end{algorithmic}";
    const code = "\\begin{minted}{python}\nabc\n\\end{minted}";
    for (const [block, preamble] of [
      [algorithmSource, uppercase],
      [code, "\\usepackage{minted}"],
    ] as const) {
      const { content } = project(document(block, preamble));
      const doc = schema.node("doc", null, [schema.nodeFromJSON(content.content![0]!)]);
      const copied = latexSelectionClipboard(NodeSelection.create(doc, 0).content());
      expect(copied).toBe(block);
      // Pasting the text in Visual reads it back as the same block and source.
      const pasted = projectLatexVisualDocument(copied);
      expect(pasted.rawBlocks).toBe(0);
      expect(serializeLatexVisualBlock(pasted.content.content![0]!)).toBe(block);
    }
  });
});

describe("pseudocode keywords the preamble defines", () => {
  const body = [
    "\\begin{algorithmic}[1]",
    "\\Input Apples",
    "\\State Done",
    "\\end{algorithmic}",
  ].join("\n");
  // Whether the steps are drawn as algorithm lines rather than kept in source.
  const drawn = (preamble: string) =>
    JSON.stringify(
      projectLatexVisualDocument(document(body, `${pseudocode}\n${preamble}`)).content,
    ).includes('"type":"latexAlgorithmLine"');

  it("keeps an algorithm in source when the document defines one of its words", () => {
    const required = "\\begin{algorithmic}[1]\n\\Require Apples\n\\State Done\n\\end{algorithmic}";
    const lines = (source: string) =>
      JSON.stringify(projectLatexVisualDocument(source).content).includes('"latexAlgorithmLine"');
    expect(lines(document(required, pseudocode))).toBe(true);
    // A document-command definition in the preamble.
    expect(
      lines(
        document(required, `${pseudocode}\n\\RenewDocumentCommand{\\algorithmicrequire}{}{Data:}`),
      ),
    ).toBe(false);
    // A definition in the body, before the algorithm.
    expect(
      lines(document(`\\renewcommand{\\algorithmicrequire}{Data:}\n\n${required}`, pseudocode)),
    ).toBe(false);
  });

  it("keeps an algorithm in source when its input line is not the usual definition", () => {
    // A different definition prints another word on a numbered line.
    expect(drawn("\\algnewcommand\\Input{\\State \\textbf{Data:}}")).toBe(false);
    // An undefined one is an error in TeX.
    expect(drawn("")).toBe(false);
    // A renamed keyword word prints its new word.
    expect(
      projectLatexVisualDocument(
        document(
          "\\begin{algorithmic}\n\\Require $x$\n\\State Done\n\\end{algorithmic}",
          `${pseudocode}\n\\renewcommand{\\algorithmicrequire}{\\textbf{Input:}}`,
        ),
      ).content.content!.some((node) => JSON.stringify(node).includes('"latexAlgorithmLine"')),
    ).toBe(false);
    expect(
      projectLatexVisualDocument(
        document(
          "\\begin{algorithmic}\n\\Require $x$\n\\State Done\n\\end{algorithmic}",
          `${pseudocode}\n\\algrenewtext{Require}{\\textbf{Given:}}`,
        ),
      ).content.content!.some((node) => JSON.stringify(node).includes('"latexAlgorithmLine"')),
    ).toBe(false);
    // The usual definition draws.
    expect(
      drawn(
        [
          "\\algnewcommand\\algorithmicinput{\\textbf{Input:}}",
          "\\algnewcommand\\algorithmicoutput{\\textbf{Output:}}",
          "\\algnewcommand\\Input{\\item[\\algorithmicinput]}",
          "\\algnewcommand\\Output{\\item[\\algorithmicoutput]}",
        ].join("\n"),
      ),
    ).toBe(true);
  });
});
