import { describe, expect, it } from "vite-plus/test";
import { patchNumberedMathSource, withMathReferenceLabel } from "./latexMathNumbering";
import { article, crlf, save, walk } from "./latexVisualDocument.testkit";
import {
  applyLatexVisualDocumentChange,
  latexVisualMathSource,
  parseLatexVisualMathSource,
  projectLatexVisualDocument,
} from "./latexVisualDocument";

const equation = [
  "\\begin{align}",
  "  x &= \\begin{bmatrix}a & b \\\\ c & d\\end{bmatrix} \\label{eq:matrix} \\\\[2pt]",
  "  y &= z \\tag*{A} \\nonumber",
  "\\end{align}",
].join("\n");
const source = [
  "\\documentclass{article}",
  "\\usepackage{amsmath}",
  "\\begin{document}",
  equation,
  "\\end{document}",
].join("\n");

describe("numbered equation source preservation", () => {
  it("projects outer row math while keeping labels and tags out of the math field", () => {
    const parsed = parseLatexVisualMathSource(equation, true)!;
    expect(parsed.tex).toContain("\\begin{bmatrix}a & b \\\\ c & d\\end{bmatrix}");
    expect(parsed.tex).not.toMatch(/\\(?:label|tag|nonumber)/u);
    expect(parsed.numbering).toEqual([["\\label{eq:matrix}"], ["\\tag*{A}", "\\nonumber"]]);
    expect(latexVisualMathSource(parsed, true)).toBe(equation);
  });

  it("patches edited math through the document save adapter without rewriting other rows or commands", () => {
    const projection = projectLatexVisualDocument(source);
    expect(projection.blocks[0]?.node.type).toBe("latexDisplayMath");
    expect(projection.blocks[0]?.editable).toBe(true);
    const content = structuredClone(projection.content);
    content.content![0]!.attrs!.tex = String(content.content![0]!.attrs!.tex).replace(
      "x &=",
      "u &=",
    );
    const changed = applyLatexVisualDocumentChange(source, projection, content)!;
    expect(changed.source).toBe(source.replace("x &=", "u &="));
    const again = structuredClone(changed.projection.content);
    again.content![0]!.attrs!.tex = String(again.content![0]!.attrs!.tex).replace("y &=", "v &=");
    expect(applyLatexVisualDocumentChange(changed.source, changed.projection, again)?.source).toBe(
      source.replace("x &=", "u &=").replace("y &=", "v &="),
    );
  });

  it("preserves commands before the formula and braces inside a tag", () => {
    const original = "\\begin{equation}\n\\label{eq:start} x + y \\tag{\\text{A}}\n\\end{equation}";
    expect(patchNumberedMathSource(original, "x + z")).toBe(original.replace("x + y", "x + z"));
  });

  it("preserves notag and original spacing for unchanged rows", () => {
    const original =
      "\\begin{gather}\r\n  x = y \\notag \\\\\r\n  a = b \\label {eq:second}\r\n\\end{gather}";
    expect(patchNumberedMathSource(original, "x = z \\\\\na = b")).toBe(
      original.replace("x = y", "x = z"),
    );
  });

  it("refuses row additions, command injection and equation type conversion", () => {
    const projection = projectLatexVisualDocument(source);
    const content = structuredClone(projection.content);
    const attributes = content.content![0]!.attrs!;
    attributes.tex += " \\\\ q = r";
    expect(applyLatexVisualDocumentChange(source, projection, content)).toBeNull();
    attributes.tex = "q \\label{new}";
    expect(applyLatexVisualDocumentChange(source, projection, content)).toBeNull();
    attributes.tex = projection.blocks[0]!.node.attrs!.tex;
    attributes.environment = "equation";
    expect(applyLatexVisualDocumentChange(source, projection, content)).toBeNull();
  });

  it("refuses an edit spanning a command inside a formula", () => {
    expect(
      patchNumberedMathSource("\\begin{equation}a \\label{middle} + b\\end{equation}", "c - d"),
    ).toBeNull();
  });

  // A blank line inside a display does not build, and a removed label must not join two tokens.
  it.each([
    ["\\in\\label{a}t", "", "\\in t"],
    ["\\in \\label{a}t", "", "\\in t"],
    ["x \\le\\label{a}2", "", "x \\le2"],
    ["\\alpha\\label{a}\u05d0", "", "\\alpha \u05d0"],
    ["x\\label{a}y", "", "xy"],
    ["\\in\\label{a}t", "b", "\\in\\label{b}t"],
    ["\n  \\label{a}\n  c = d\n", "", "\n  c = d\n"],
    ["\r\n\\in\r\n\t\\label{a} \r\nt\r\n", "", "\r\n\\in\r\nt\r\n"],
    ["\nc = d\n\\label{a}\n", "", "\nc = d\n"],
    ["\\label{a}\n  c = d \n", "", "\n  c = d \n"],
    ["\nc = d \\label{a}\n", "", "\nc = d \n"],
    ["\n\\label{a} c = d\n", "", "\n c = d\n"],
    ["c = d", "a", "c = d\\label{a}"],
    ["\nc\n= d\n", "a", "\nc\n= d\n\\label{a}\n"],
    ["\r\n  c = d\r\n  ", "a", "\r\n  c = d\r\n  \\label{a}\r\n  "],
    ["\n", "a", "\n\\label{a}\n"],
  ])("writes %j with the label %j as %j", (body, label, saved) => {
    expect(withMathReferenceLabel(`\\begin{equation}${body}\\end{equation}`, label)).toBe(
      `\\begin{equation}${saved}\\end{equation}`,
    );
  });

  it.each([
    ["c = d", "c = d\\label{a}"],
    ["\n\tc\n\t  = d \n\t", "\n\tc\n\t  = d \n\t\\label{a}\n\t"],
  ])("writes a first label into the equation %j as written", (body, saved) => {
    const equation = (inner: string) => `\\begin{equation}${inner}\\end{equation}`;
    const labelled = parseLatexVisualMathSource(equation("c\\label{a}"), true)!;
    const list = `\\begin{itemize}\n\\item Text\n${equation(body)}\n\\end{itemize}`;
    for (const block of [equation(body), list])
      for (const file of [article(block), crlf(article(block))]) {
        const change = save(file, (content) => {
          const node = walk(content).find((entry) => entry.type === "latexDisplayMath")!;
          const { tex } = node.attrs!;
          const numberingSource = equation(`\n${tex}\n\\label{a}\n`);
          node.attrs = { ...node.attrs, ...labelled, tex, numberingSource };
        });
        const expected = article(block.replace(equation(body), equation(saved)));
        expect(change).toBe(file.includes("\r\n") ? crlf(expected) : expected);
      }
  });

  it("writes a labelled equation put in place of another as it is", () => {
    const equation = "\\begin{equation}\n  \\label{a} x \\tag{T}\n\\end{equation}";
    const amsmath = "\\usepackage{amsmath}\n";
    const replaced = save(article("\\begin{equation}c = d\\end{equation}", amsmath), (content) => {
      const node = content.content![0]!;
      node.attrs = { ...node.attrs, ...parseLatexVisualMathSource(equation, true) };
    });
    expect(replaced).toBe(article(equation, amsmath));
  });
});

// Re-check B10: hiding a label never joins a control word to the next letter.
describe("a hidden numbering command between maths tokens", () => {
  const multline = String.raw`\begin{multline}\alpha\label{k}x\\y\end{multline}`;

  it("draws a separator that is not written back", () => {
    const parsed = parseLatexVisualMathSource(multline, true)!;
    expect(parsed.tex).toBe(String.raw`\alpha x \\` + "\ny");
    expect(latexVisualMathSource(parsed, true)).toBe(multline);
    expect(patchNumberedMathSource(multline, parsed.tex.replace("x", "z"))).toBe(
      multline.replace("}x", "}z"),
    );
    expect(patchNumberedMathSource(multline, parsed.tex.replace("\\alpha x", "\\alphax"))).toBe(
      null,
    );
    expect(
      parseLatexVisualMathSource(
        String.raw`\begin{multline}\alpha\label{k}א\\y\end{multline}`,
        true,
      )!.tex,
    ).toBe(String.raw`\alpha א \\` + "\ny");
  });
});
