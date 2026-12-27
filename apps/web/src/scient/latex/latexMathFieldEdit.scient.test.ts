import { expect, it } from "vite-plus/test";
import { narrowMathFieldEdit } from "./latexMathFieldEdit";
import {
  applyLatexVisualDocumentChange,
  projectLatexVisualDocument as parse,
} from "./latexVisualDocument";

it("maps a braced fraction inside a repeated alignment and checks the entire old grid", () => {
  const source = "x &= \\frac{1}{2} \\\\\n y &= \\frac{1}{2}";
  const field = "x & =\\frac12\\\\ y & =\\frac12";
  const after = "x & =\\frac12\\\\ y & =\\frac{1}{27}";
  const saved = source.slice(0, -2) + "27}";
  expect(narrowMathFieldEdit(source, field, after)).toBe(saved);
  expect(narrowMathFieldEdit(saved, after, field)).toBe(source);
  expect(narrowMathFieldEdit(source.replace("y", "z"), field, after)).toBeNull();
});

it("publishes both edited matrix cells without rewriting macros, row spacing or repeated cells", () => {
  const source =
    "\\vect p = \\begin{pmatrix}\n \\tfrac12&\\tfrac12\\\\[2pt]\n \\tfrac14&\\tfrac14\n\\end{pmatrix}";
  const field =
    "\\vectp=\\begin{pmatrix}\\tfrac12 & \\tfrac12\\\\[2 pt] \\tfrac14 & \\tfrac14\\end{pmatrix}";
  const edit = (s: string) =>
    s.replace("\\tfrac12", "\\tfrac{1}{23}").replace("\\tfrac14", "\\tfrac{1}{4d}");
  expect(narrowMathFieldEdit(source, field, edit(field))).toBe(edit(source));
  expect(narrowMathFieldEdit(edit(source), edit(field), field)).toBe(source);
  expect(narrowMathFieldEdit(source.replace("12", "17"), field, edit(field))).toBeNull();
  expect(narrowMathFieldEdit(source.replace("12", "12x"), field, edit(field))).toBeNull();
  expect(narrowMathFieldEdit(source.replace("12", "1% keep\n2"), field, edit(field))).toBeNull();
});

it.each(["\\frac", "\\dfrac", "\\tfrac"])(
  "keeps a %s edit local to the second occurrence",
  (cmd) => {
    const source = cmd + "12 + " + cmd + "12";
    const field = source.replaceAll(" ", "");
    const next = field.slice(0, -2) + "{1+x}{2}";
    expect(narrowMathFieldEdit(source, field, next)).toBe(source.slice(0, -2) + "{1+x}{2}");
    expect(narrowMathFieldEdit(source, field, next.slice(0, -1))).toBeNull();
  },
);

it("maps a standalone compact field spelling back to the exact braced digit fraction", () => {
  const half = "\\frac{1}{2}";
  const edited = "\\frac{1}{27}";
  expect(narrowMathFieldEdit(half, "\\frac12", edited)).toBe(edited);
  expect(narrowMathFieldEdit(edited, edited, "\\frac12")).toBe(half);
  expect(narrowMathFieldEdit(half, "\\frac12", "\\frac72")).toBe("\\frac{7}{2}");
  expect(narrowMathFieldEdit(half, "\\frac13", edited)).toBeNull();
  expect(narrowMathFieldEdit("x+" + half, "\\frac12", edited)).toBeNull();
  expect(narrowMathFieldEdit(half + "%note", "\\frac12", edited)).toBeNull();
});

it("keeps both levels of the authored numeric fraction across inner expansion and undo", () => {
  const outer = "\\frac{1}{\\frac{3}{2}}";
  const compact = "\\frac{1}{\\frac32}";
  const next = "\\frac{1}{\\frac{3}{27}}";
  expect(narrowMathFieldEdit(outer, compact, next)).toBe(next);
  expect(narrowMathFieldEdit(next, next, compact)).toBe(outer);
  expect(narrowMathFieldEdit(outer, compact.replace("32", "42"), next)).toBeNull();
  expect(narrowMathFieldEdit(outer, compact, "\\frac{\\frac{3}{27}}{1}")).toBeNull();
  expect(narrowMathFieldEdit(outer + "% keep", compact, next)).toBeNull();
  expect(narrowMathFieldEdit("a+" + outer, "a+" + compact, "a+" + next)).toBe("a+" + next);
  const pair = "\\frac{\\frac{1}{2}}{\\frac{1}{2}}";
  expect(
    narrowMathFieldEdit(pair, "\\frac{\\frac12}{\\frac12}", "\\frac{\\frac12}{\\frac{1}{27}}"),
  ).toBe("\\frac{\\frac{1}{2}}{\\frac{1}{27}}");
});

it("keeps nested braces and a single physical digit edit", () => {
  const source = "Earlier.\n\nThe text\n\\[\n  T_n = \\frac{n}{\\frac{3}{2}}.\n\\]\n\nLater.";
  const doc = parse(source);
  const next = structuredClone(doc.content);
  const math = next.content!.find((n) => n.type === "latexDisplayMath")!;
  const before = "T_{n}=\\frac{n}{\\frac{3}{2}}.";
  math.attrs!.tex = narrowMathFieldEdit(math.attrs!.tex, before, before.replace("{2}", "{27}"));
  expect(math.attrs!.tex).toContain("{27}");
  expect(applyLatexVisualDocumentChange(source, doc, next)?.source).toBe(
    source.replace("{2}", "{27}"),
  );
});
