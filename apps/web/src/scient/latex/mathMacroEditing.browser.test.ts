import { MathfieldElement } from "mathlive";
import { expect, it } from "vite-plus/test";
import { editableMathMacros, installMathMacroEditing, lockedMathMacros } from "./mathMacroEditing";
import { latexDocumentMathSetup } from "./latexDocumentMacros";
import { captureMathField, restoreMathField } from "./mathFieldSnapshot";
import { mathTextFormattingInput } from "./mathTextFormatting";

it.each([
  ["\\ratio{x}", "x", "\\ratio{x7}"],
  ["\\ratio{x}", "1", "\\ratio[17]{x}"],
  ["\\ratio[3]{x}", "x", "\\ratio[3]{x7}"],
  ["\\ratio[1]{x}", "x", "\\ratio[1]{x7}"],
  ["\\eval{x}", "x", "\\eval{x7}"],
  ["\\eval[2]{x}", "x", "\\eval[2]{x7}"],
  ["\\outer{n}{x}", "x", "\\outer{n}{x7}"],
  ["\\ratio{\\eval{x}}", "x", "\\ratio{\\eval{x7}}"],
  ["\\normalized{x}", "x", "\\normalized{x7}"],
  ["\\normalized[3]{x}", "x", "\\normalized[3]{x7}"],
  ["\\normalized{x}", "1", "\\normalized[17]{x}"],
  ["\\roots{x}{y}", "x", "\\roots{x7}{y}"],
  ["\\roots{x}{y}", "y", "\\roots{x}{y7}"],
  ["\\atpoint{x}", "x", "\\atpoint{x7}"],
  ["\\atpoint[2]{x}", "x", "\\atpoint[2]{x7}"],
  ["\\SI{4.3}{\\kelvin}", "3", "\\SI{4.37}{\\kelvin}"],
  ["\\SI{1.38e-23}{\\joule\\per\\kelvin}", "8", "\\SI{1.387e-23}{\\joule\\per\\kelvin}"],
  ["\\qty{e4}{\\meter\\cubed}", "4", "\\qty{e47}{\\meter\\cubed}"],
  ["x,\\allowbreak y", "y", "x,\\allowbreak y7"],
])("keeps the macro spelling when editing %s at %s", (value, glyph, expected) => {
  const { macros } = latexDocumentMathSetup(String.raw`\newcommand{\ratio}[2][1]{\frac{#1}{#2}}
\newcommand{\eval}[2][\right]{\relax \ifx#1\right\relax \left.\fi#2#1\rvert}
\newcommand{\outer}[2]{\sqrt{\frac{#1}{#2}}}
\newcommand{\normalized}[2][1]{\frac{#1}{\sqrt{#2}}}
\newcommand{\roots}[2]{\frac{\sqrt{#1}}{\sqrt{#2}}}
\usepackage{siunitx}
\newcommand{\atpoint}[2][\right]{\ifx#1\right\left.#2\right\rvert\else#2#1\rvert\fi}
\begin{document}`);
  const math = new MathfieldElement();
  document.body.append(math);
  const editing = installMathMacroEditing(math);
  try {
    math.macros = { ...math.macros, ...editableMathMacros(macros) };
    math.value = mathTextFormattingInput(value, macros);
    editing.refresh();
    expect(math.value).toBe(value);
    const { model } = (
      math as unknown as {
        _mathfield: { model: { atoms: { command?: string }[] } };
      }
    )._mathfield;
    const slot = model.atoms.findIndex((atom) => atom.command === glyph);
    expect(slot).toBeGreaterThan(0);
    math.position = slot;
    math.insert("7");
    expect(math.value).toBe(expected);
  } finally {
    editing.dispose();
    math.remove();
  }
});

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

// The caret can stop between a macro's ink and its call: typing there is typing beside the call.
it.each([
  ["\\overline{#1}", 1, "\\boks{x}", "x", ["moveToNextChar"], "\\boks{x}+y"],
  [
    "\\overline{#1}",
    1,
    "\\boks{x}",
    "x",
    ["moveToPreviousChar", "moveToPreviousChar"],
    "+y\\boks{x}",
  ],
  ["\\mathbf{#1}", 1, "\\boks{x}", "x", ["moveToPreviousChar"], "+y\\boks{x}"],
  ["\\frac{#1}{#2}", 2, "\\boks{x}{z}", "z", ["moveToNextChar"], "\\boks{x}{z}+y"],
  ["({#1, #2})", 2, "\\boks{x}{z}", "z", ["moveToNextChar", "moveToNextChar"], "\\boks{x}{z}+y"],
] as const)(
  "keeps the %s call when typing after leaving it",
  (def, args, source, glyph, keys, saved) => {
    withPair(
      def,
      source,
      (math) => {
        const { model } = (
          math as unknown as { _mathfield: { model: { atoms: { command?: string }[] } } }
        )._mathfield;
        math.position = model.atoms.findIndex((atom) => atom.command === glyph);
        for (const key of keys) math.executeCommand(key);
        math.insert("+y");
        expect(math.value).toBe(saved);
      },
      args,
    );
  },
);

// A formula left and opened again gets a new field with the old one's state.
it("saves a later edit to a coordinate call in a restored field", () => {
  withPair("({#1, #2})", "\\boks{i}{j}", (first) => {
    first.position = 4;
    first.insert("7");
    const state = captureMathField(first)!;
    withPair("({#1, #2})", first.value, (math) => {
      expect(restoreMathField(math, state)).toBe(true);
      math.insert("8");
      expect(math.value).toBe("\\boks{i78}{j}");
    });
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

// MathLive writes a call from the arguments it was created with, so a built-in
// macro is either one unit or has an adapter that reads what is on screen.
it("writes what is typed into every built-in macro the caret can enter", () => {
  // A field knows its macros only once it is mounted.
  const mounted = new MathfieldElement();
  document.body.append(mounted);
  const names = Object.entries(mounted.macros)
    .filter(([, macro]) => typeof macro === "object" && "args" in macro && macro.args === 1)
    .map(([name]) => name);
  mounted.remove();
  const editable: string[] = [];
  for (const name of names) {
    const math = new MathfieldElement();
    document.body.append(math);
    const editing = installMathMacroEditing(math);
    try {
      math.macros = lockedMathMacros(math.macros);
      math.value = `\\${name}{x}`;
      editing.refresh();
      const { atoms } = (
        math as unknown as {
          _mathfield: {
            model: { atoms: { type?: string; command?: string; captureSelection: boolean }[] };
          };
        }
      )._mathfield.model;
      if (atoms.find((atom) => atom.type === "macro")?.captureSelection !== false) continue;
      editable.push(name);
      math.position = atoms.findIndex((atom) => atom.command === "x");
      math.insert("7");
      expect(math.value).toBe(`\\${name}{x7}`);
    } finally {
      editing.dispose();
      math.remove();
    }
  }
  expect(names).toContain("ket");
  expect(editable).toContain("Ket");
  expect(editable).not.toContain("ket");
});
