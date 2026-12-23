import { MathfieldElement } from "mathlive";
import "mathlive/fonts.css";
import { expect, it } from "vite-plus/test";
import { installMathMacroEditing } from "./mathMacroEditing";

// Use the same bundled fonts as LatexMathField.
MathfieldElement.fontsDirectory = null;

function withPair(def: string, value: string, check: (math: MathfieldElement) => void, args = 2) {
  const math = new MathfieldElement();
  document.body.append(math);
  const editing = installMathMacroEditing(math);
  try {
    math.macros = { ...math.macros, boks: { def, args, expand: false, captureSelection: true } };
    math.value = value;
    editing.refresh();
    check(math);
  } finally {
    editing.dispose();
    math.remove();
  }
}

it("keeps a numeric fraction call when a denominator grows past one digit", () => {
  withPair("\\frac{#1}{#2}", "\\boks{1}{2}+z", (math) => {
    math.position = 5;
    math.insert("7");
    expect(math.value).toBe("\\boks{1}{27}+z");
  });
});

it.each([
  ["\\frac{#1}{#2}", 5, "\\boks{x}{y7}+z"],
  ["\\dfrac{#1}{#2}", 3, "\\boks{x7}{y}+z"],
  ["\\binom{#1}{#2}", 5, "\\boks{x}{y7}+z"],
] as const)("edits a slot in %s without expanding the call", (def, slot, expected) => {
  withPair(def, "\\boks{x}{y}+z", (math) => {
    math.position = slot;
    math.insert("7");
    expect(math.value).toBe(expected);
  });
});

it.each([
  ["\\sqrt{#1}", 3],
  ["\\overline{#1}", 3],
  ["\\mathbf{#1}", 2],
] as const)("preserves a single-argument %s wrapper", (def, slot) => {
  withPair(
    def,
    "\\boks{x}+z",
    (math) => {
      math.position = slot;
      math.insert("7");
      expect(math.value).toBe("\\boks{x7}+z");
    },
    1,
  );
});

it.each([
  [4, "\\boks{i7}{j}"],
  [6, "\\boks{i}{j7}"],
] as const)("preserves the original coordinate call at slot %i", (slot, expected) => {
  withPair("({#1, #2})", "\\boks{i}{j}", (math) => {
    math.position = slot;
    math.insert("7");
    expect(math.value).toBe(expected);
  });
});

it.each([
  ["({#2, #1})", "\\boks{i}{j}"],
  ["\\frac{#2}{#1}", "\\boks{i}{j}"],
  ["\\frac{#1}{#1}", "\\boks{i}{j}"],
  ["({#1, #1})", "\\boks{i}{j}"],
  ["({#1, #2})", "\\boks{i,k}{j}"],
])("leaves ambiguous arguments opaque for %s and %s", (def, source) => {
  withPair(def, source, (math) => {
    const { model } = (
      math as unknown as {
        _mathfield: { model: { atoms: { type: string; captureSelection: boolean }[] } };
      }
    )._mathfield;
    expect(model.atoms.find((atom) => atom.type === "macro")?.captureSelection).toBe(true);
    expect(math.value).toBe(source);
  });
});
