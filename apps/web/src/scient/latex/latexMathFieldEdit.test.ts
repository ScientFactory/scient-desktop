/**
 * The field publishes MathLive's spelling of the whole formula. Only the tokens the user changed
 * reach the source; MathLive's other spacing and brace choices never do.
 */
import type { MathfieldElement } from "mathlive";
import { describe, expect, it } from "vite-plus/test";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";
import { mathInputPlace } from "./mathFieldInputPlace";
import {
  latexMathTokenKeys,
  mathFieldKeptAfter,
  mathFieldKeptFrom,
  mathFieldKeptInside,
  narrowMathFieldEdit,
} from "./latexMathFieldEdit";

const r = String.raw;

/** Tokens of a spelling, or a count as given. */
const count = (part: string | number) =>
  typeof part === "number" ? part : latexMathTokenKeys(part).length;

/**
 * The authored formula after inputs, each [tokens before its range, after it, result], the
 * tokens as their spelling or their count.
 */
function edit(
  authored: string,
  baseline: string,
  ...inputs: (readonly [string | number, string | number, string])[]
) {
  let state = mathFieldKeptFrom(baseline);
  for (const [head, rest, after] of inputs)
    state = mathFieldKeptAfter(
      state,
      { spelling: state.spelling, head: count(head), rest: count(rest) },
      after,
    );
  return narrowMathFieldEdit(authored, baseline, state.spelling, state.kept);
}

describe("mapping a field edit onto the authored formula", () => {
  it("changes one letter in an indented CRLF multline and nothing else", () => {
    // Baseline and edit as MathLive 0.108 serializes them (from the review's probe).
    expect(narrowMathFieldEdit("a + b \\\\\r\n\t + c", r`a+b\\ +c`, r`a+b\\ +d`)).toBe(
      "a + b \\\\\r\n\t + d",
    );
  });

  it("keeps the author's braces and shorthand away from the edit", () => {
    expect(
      narrowMathFieldEdit(r`x^{2} + \frac12 + c`, r`x^2+\frac{1}{2}+c`, r`x^2+\frac{1}{2}+d`),
    ).toBe(r`x^{2} + \frac12 + d`);
    expect(narrowMathFieldEdit(r`x^{2}+c`, "x^2+c", "x^3+c")).toBe(r`x^{3}+c`);
  });

  it("inserts and deletes at the edit only", () => {
    expect(narrowMathFieldEdit("a + b", "a+b", "a+bc")).toBe("a + bc");
    expect(narrowMathFieldEdit("a + b", "a+b", "a2+b")).toBe("a2 + b");
    // A deleted token takes the spaces after it, so either `+b` or `b+` gives the same source.
    expect(narrowMathFieldEdit("a + b + c", "a+b+c", "a+c")).toBe("a + c");
  });

  // Re-check B7: each changed run is mapped; a run whose place is ambiguous is refused.
  it("maps two edits published together each in its own place", () => {
    expect(narrowMathFieldEdit("a + b + c", "a+b+c", "d+b+e")).toBe("d + b + e");
    expect(narrowMathFieldEdit("a  +\tb + c", "a+b+c", "a+B+c")).toBe("a  +\tB + c");
  });

  it("refuses an edit whose place among repeated terms changes the source", () => {
    // Deleting the first `x+` keeps `x  + y`, the second `x+ y`: the field cannot tell which.
    expect(narrowMathFieldEdit("x+x  + y", "x+x+y", "x+y")).toBeNull();
  });

  it("still edits repeated terms one step at a time", () => {
    const deleted = narrowMathFieldEdit("a + b + c", "a+b+c", "a++c");
    expect(deleted).toBe("a + + c");
    expect(narrowMathFieldEdit(deleted!, "a++c", "a+c")).toBe("a + c");
    const typed = narrowMathFieldEdit("a + a", "a+a", "a+a+");
    expect(typed).toBe("a + a+");
    expect(narrowMathFieldEdit(typed!, "a+a+", "a+a+a")).toBe("a + a+a");
    expect(narrowMathFieldEdit("x x", "xx", "xxx")).toBeNull();
    expect(narrowMathFieldEdit("xx", "xx", "xxx")).toBe("xxx");
  });

  it("keeps a control word apart from the letter typed after it", () => {
    expect(narrowMathFieldEdit(r`\alpha+b`, r`\alpha+b`, r`\alpha cb`)).toBe(r`\alpha cb`);
    // Re-check B4: under XeTeX and LuaTeX any Unicode letter continues the word.
    expect(narrowMathFieldEdit(r`\alpha+א`, r`\alpha+א`, r`\alpha א`)).toBe(r`\alpha א`);
    expect(narrowMathFieldEdit(r`\alpha+é`, r`\alpha+é`, r`\alpha é`)).toBe(r`\alpha é`);
  });

  it("keeps a comment outside the edit and refuses an edit across one", () => {
    expect(narrowMathFieldEdit("a % note\n+ b", "a+b", "a-b")).toBe("a % note\n- b");
    expect(narrowMathFieldEdit("a % note\n b", "ab", "c")).toBeNull();
  });

  it("keeps the source when only insignificant spacing changed", () => {
    expect(narrowMathFieldEdit("a + b", "a+b", "a + b")).toBe("a + b");
    expect(narrowMathFieldEdit("a + b", "a+b", "a+b")).toBe("a + b");
  });

  // Re-check BD9, R4, R5: each input's own range places it, wherever the caret goes after.
  it("places each input where it was made among repeated terms", () => {
    expect(narrowMathFieldEdit("a + b", "a+b", "a+b+b")).toBeNull();
    expect(edit("a + b", "a+b", ["a+b", "", "a+b+"], ["a+b+", "", "a+b+b"])).toBe("a + b+b");
    expect(edit("a + a", "a+a", ["a+a", "", "a+a+"], ["a+a+", "", "a+a+a"])).toBe("a + a+a");
    // Typed after `a`; the caret then moving on changes nothing.
    expect(edit("a + b", "a+b", ["a", "+b", "a++b"], ["a+", "+b", "a+b+b"])).toBe("a+b + b");
    expect(edit("x+x  + y", "x+x+y", ["", "x+y", "x+y"])).toBe("x  + y");
    expect(edit("x+x  + y", "x+x+y", ["x+", "y", "x+y"])).toBe("x+y");
    // Two inputs before one publication change only their own tokens.
    expect(edit("a + b + c", "a+b+c", ["", "+b+c", "d+b+c"], ["d+b+", "", "d+b+e"])).toBe(
      "d + b + e",
    );
    expect(edit(r`x^{2} + b`, "x^2+b", ["", "^2+b", "d^2+b"], ["d^2+", "", "d^2+e"])).toBe(
      r`d^{2} + e`,
    );
    // Re-check R21: deleted at the end, the tokens take the spaces before them too.
    expect(edit("x + x", "x+x", [2, 0, "x+"], [1, 0, "x"])).toBe("x");
    expect(edit("x + x", "x+x", [2, 0, "x+"])).toBe("x +");
    expect(edit("x_{i + 1}", "x_{i+1}", [6, 1, "x_{i+1+}"], [7, 1, "x_{i+1+1}"])).toBe(
      "x_{i + 1+1}",
    );
    // A range that does not bear out leaves the edit unplaced: compared, and refused if ambiguous.
    expect(edit("a + b", "a+b", [3, 1, "a+b+b"])).toBeNull();
    expect(edit("a + b", "a+b", ["a+b", "", "a+b+"], ["a", "+b+", "a+b+b"])).toBeNull();
    expect(edit("a + b", "a+b", ["a+b", "", "a+b+"], ["a+b", "+", "a+b+b"])).toBeNull();
  });

  // Re-check R11: an input inside a script or fraction is placed by its tokens there.
  it.each([
    [r`x^{2}`, "x^2", [4, 1, "x^{23}"], r`x^{23}`],
    ["x_i", "x_i", [4, 1, "x_{i3}"], "x_{i3}"],
    [r`\frac{a}{b}`, r`\frac{a}{b}`, [6, 1, r`\frac{a}{b3}`], r`\frac{a}{b3}`],
    [r`x^{2} + y`, "x^2+y", [4, 3, "x^{23}+y"], r`x^{23} + y`],
  ] as const)("saves typing inside %s", (authored, baseline, input, saved) => {
    expect(edit(authored, baseline, input)).toBe(saved);
  });

  it("maps the body of an environment the field wraps", () => {
    const open = r`\begin{aligned}`;
    const close = r`\end{aligned}`;
    let state = mathFieldKeptFrom(`${open}a+a${close}`);
    state = mathFieldKeptAfter(
      state,
      { spelling: `${open}a+a${close}`, head: count(`${open}a`), rest: count(`+a${close}`) },
      `${open}a+a+a${close}`,
    );
    const kept = mathFieldKeptInside(
      state.kept!,
      open,
      close,
      `${open}a+a${close}`,
      `${open}a+a+a${close}`,
    );
    expect(narrowMathFieldEdit("a + a", "a+a", "a+a+a", kept)).toBe("a+a + a");
  });

  // Re-check BD10: `x^2` reads as `x^{2}`, so the author's brace is matched, not crossed.
  it("writes beside or inside a script argument, braced or not", () => {
    expect(narrowMathFieldEdit("x^{2}", "x^2", "x^2+1")).toBe("x^{2}+1");
    expect(edit("x^{2}", "x^2", ["x^2", "", "x^2+"], ["x^2+", "", "x^2+1"])).toBe("x^{2}+1");
    expect(narrowMathFieldEdit("x^2", "x^2", "x^2+1")).toBe("x^2+1");
    expect(narrowMathFieldEdit("x^{2}", "x^2", "x^{23}")).toBe("x^{23}");
    expect(narrowMathFieldEdit("x^2 + c", "x^2+c", "x^{23}+c")).toBe("x^{23} + c");
    expect(narrowMathFieldEdit("x_i + c", "x_i+c", "x_{ij}+c")).toBe("x_{ij} + c");
    expect(narrowMathFieldEdit("x^2 + c", "x^2+c", "x^3+c")).toBe("x^3 + c");
    expect(narrowMathFieldEdit("x^2 + c", "x^2+c", "x^{}+c")).toBe("x^{} + c");
  });

  // The spellings are MathLive's own, before and after the keys. Only the inserted tokens are
  // written: what a new fraction or script encloses keeps the author's bytes.
  const half = r`\frac{1}{2}`;
  const nested = r`\frac{1}{\frac{3}{2}}`;
  const nestedSpelling = r`\frac{1}{\frac32}`;
  const nestedEdited = r`\frac{1}{\frac{3}{27}}`;
  const aligned = "x &= \\frac{1}{2} \\\\\n y &= \\frac{1}{2}";
  const alignedEdited = "x &= \\frac{1}{2} \\\\\n y &= \\frac{1}{27}";
  const alignedSpelling = r`x & =\frac12\\ y & =\frac12`;
  const alignedEditedSpelling = r`x & =\frac12\\ y & =\frac{1}{27}`;
  const matrix =
    "\\vect p = \\begin{pmatrix}\n \\tfrac12&\\tfrac12\\\\[2pt]\n \\tfrac14&\\tfrac14\n\\end{pmatrix}";
  const matrixSpelling = r`\vectp=\begin{pmatrix}\tfrac12 & \tfrac12\\[2 pt] \tfrac14 & \tfrac14\end{pmatrix}`;
  const twoCells = (text: string) =>
    text.replace("\\tfrac12", "\\tfrac{1}{23}").replace("\\tfrac14", "\\tfrac{1}{4d}");
  it.each<[string, string, string, string | null]>([
    ["a", "a", r`\frac{a}{2}`, r`\frac{a}{2}`],
    ["a + b", "a+b", r`a+\frac{b}{2}`, r`a + \frac{b}{2}`],
    ["a", "a", r`\frac{af\left(x\right)}{2}`, r`\frac{af\left(x\right)}{2}`],
    ["x + y", "x+y", r`\frac{x}{2}+y`, r`\frac{x}{2} + y`],
    [r`\int_0`, r`\int_0`, r`\int_0^1`, r`\int_0^1`],
    [r`\int_0 f`, r`\int_0f`, r`\int_0^1f`, r`\int_0^1 f`],
    [r`\sum_{i=1}`, r`\sum_{i=1}`, r`\sum_{i=1}^{n}`, r`\sum_{i=1}^{n}`],
    ["x_1", "x_1", "x_1^2", "x_1^2"],
    ["x_1 + y", "x_1+y", "x_1^2+y", "x_1^2 + y"],
    ["x_1", "x_1", r`\frac{x_1}{2}`, r`\frac{x_1}{2}`],
    ["x^2", "x^2", r`x^{\frac{2}{3}}`, r`x^{\frac{2}{3}}`],
    [r`\sqrt{a}`, r`\sqrt{a}`, r`\sqrt{\frac{a}{2}}`, r`\sqrt{\frac{a}{2}}`],
    [r`\text{if } a`, r`\text{if }a`, r`\frac{\text{if }a}{2}`, r`\frac{\text{if } a}{2}`],
    [
      r`\boldsymbol{\Delta}^\text{op}`,
      r`\boldsymbol{\Delta}^{\text{op}}`,
      r`\boldsymbol{\Delta}^{\text{opx}}`,
      r`\boldsymbol{\Delta}^\text{opx}`,
    ],
    [r`x^\text{op}`, r`x^{\text{op}}`, r`x^{\text{op}x}`, r`x^{\text{op}x}`],
    [r`\frac{1}{2} m v^2`, r`\frac12mv^2`, r`\frac{1}{23}mv^2`, r`\frac{1}{23} m v^2`],
    [r`\frac{1}{2} m v^2`, r`\frac12mv^2`, r`\frac13mv^2`, r`\frac{1}{3} m v^2`],
    [r`\frac{1}{2} m v^2`, r`\frac12mv^2`, r`\frac12nv^2`, r`\frac{1}{2} n v^2`],
    [r`\frac{1}{2} m v^2`, r`\frac12mv^2`, r`\frac123mv^2`, r`\frac{1}{2}3 m v^2`],
    [r`\frac12 + c`, r`\frac12+c`, r`\frac{1}{23}+c`, r`\frac{1}{23} + c`],
    [r`\sqrt{2} m`, r`\sqrt2m`, r`\sqrt2n`, r`\sqrt{2} n`],
    [r`\sqrt{2} m`, r`\sqrt2m`, r`\sqrt{23}m`, r`\sqrt{23} m`],
    [r`\vect{v}`, r`\vect{v}`, r`\vect{v}_1`, r`\vect{v}_1`],
    // Undone again, the wrapper goes and its content stays.
    [r`\frac{a + b}{2}`, r`\frac{a+b}{2}`, "a+b", "a + b"],
    // One denominator of a repeated row, and back; the whole old grid must agree.
    [aligned, alignedSpelling, alignedEditedSpelling, alignedEdited],
    [alignedEdited, alignedEditedSpelling, alignedSpelling, aligned],
    [aligned.replace("y", "z"), alignedSpelling, alignedEditedSpelling, null],
    // Two cells at once, keeping the macro, the row spacing and the equal cells beside them.
    [matrix, matrixSpelling, twoCells(matrixSpelling), twoCells(matrix)],
    [twoCells(matrix), twoCells(matrixSpelling), matrixSpelling, matrix],
    [matrix.replace("12", "17"), matrixSpelling, twoCells(matrixSpelling), null],
    [matrix.replace("12", "12x"), matrixSpelling, twoCells(matrixSpelling), null],
    [matrix.replace("12", "1% keep\n2"), matrixSpelling, twoCells(matrixSpelling), null],
    // The second of two equal shorthand fractions.
    [
      r`\tfrac12 + \tfrac12`,
      r`\tfrac12+\tfrac12`,
      r`\tfrac12+\tfrac{1+x}{2}`,
      r`\tfrac12 + \tfrac{1+x}{2}`,
    ],
    [r`\tfrac12 + \tfrac12`, r`\tfrac12+\tfrac12`, r`\tfrac12+\tfrac{1+x}{2`, null],
    // A braced digit fraction MathLive spells compactly.
    [half, r`\frac12`, r`\frac{1}{27}`, r`\frac{1}{27}`],
    [r`\frac{1}{27}`, r`\frac{1}{27}`, r`\frac12`, half],
    [half, r`\frac12`, r`\frac72`, r`\frac{7}{2}`],
    [half, r`\frac13`, r`\frac{1}{27}`, null],
    ["x+" + half, r`\frac12`, r`\frac{1}{27}`, null],
    [half + "%note", r`\frac12`, r`\frac{1}{27}`, null],
    // The same inside another fraction.
    [nested, nestedSpelling, nestedEdited, nestedEdited],
    [nestedEdited, nestedEdited, nestedSpelling, nested],
    [nested, nestedSpelling.replace("32", "42"), nestedEdited, null],
    [nested, nestedSpelling, r`\frac{\frac{3}{27}}{1}`, null],
    [nested + "% keep", nestedSpelling, nestedEdited, null],
    ["a+" + nested, "a+" + nestedSpelling, "a+" + nestedEdited, "a+" + nestedEdited],
    [
      r`\frac{\frac{1}{2}}{\frac{1}{2}}`,
      r`\frac{\frac12}{\frac12}`,
      r`\frac{\frac12}{\frac{1}{27}}`,
      r`\frac{\frac{1}{2}}{\frac{1}{27}}`,
    ],
    // Either `x` could be the one enclosed, and the source spaces them differently.
    ["x  x x", "xxx", r`\frac{x}{2}x`, null],
    // The author's own group is not in the field's spelling.
    ["{a} + b", "a+b", r`\frac{a}{2}+b`, null],
    // A formula with a comment, or one the field does not spell token by token.
    ["a % note\n+ b", "a+b", r`a+\frac{b}{2}`, null],
    ["a + c", "a+b", r`\frac{a}{2}+b`, null],
  ])(
    "maps %j, spelled %j and edited to %j, to its source or refuses",
    (authored, baseline, next, saved) => {
      expect(narrowMathFieldEdit(authored, baseline, next)).toBe(saved);
    },
  );

  it("reaches the physical digit of a nested fraction in the document", () => {
    const text = "Earlier.\n\nThe text\n\\[\n  T_n = \\frac{n}{\\frac{3}{2}}.\n\\]\n\nLater.";
    const doc = projectLatexVisualDocument(text);
    const next = structuredClone(doc.content);
    const math = next.content!.find((node) => node.type === "latexDisplayMath")!;
    const before = "T_{n}=\\frac{n}{\\frac{3}{2}}.";
    math.attrs!.tex = narrowMathFieldEdit(math.attrs!.tex, before, before.replace("{2}", "{27}"));
    expect(applyLatexVisualDocumentChange(text, doc, next)?.source).toBe(
      text.replace("{2}", "{27}"),
    );
  });

  it("refuses an edit inside a construct MathLive spelled differently", () => {
    // `\frac12` has no authored brace to anchor the edited denominator to.
    expect(narrowMathFieldEdit(r`\frac12`, r`\frac{1}{2}`, r`\frac{1}{3}`)).toBeNull();
  });
});

// Re-check R30: a place MathLive's internals cannot give is not proved, and nothing throws.
describe("placing an input whose structure cannot be read", () => {
  const fail = () => {
    throw new TypeError("Cannot read properties of undefined (reading 'branch')");
  };
  it.for([
    ["the offset's atom", { at: fail }],
    [
      "an atom's parent",
      {
        at: () => ({
          type: "mord",
          get parent() {
            return fail();
          },
        }),
      },
    ],
  ] as const)("gives no place when reading %s throws", ([, broken]) => {
    const model = { lastOffset: 3, offsetOf: () => 1, ...broken };
    const math = {
      _mathfield: { model },
      selection: { ranges: [[3, 3]] },
      position: 3,
    } as unknown as MathfieldElement;
    expect(mathInputPlace(math, "insertText", () => "a+b", latexMathTokenKeys)).toBeNull();
  });
});
