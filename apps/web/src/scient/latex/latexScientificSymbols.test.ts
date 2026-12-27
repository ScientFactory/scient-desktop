import { expect, it } from "vite-plus/test";
import { latexDocumentMathSetup } from "./latexDocumentMacros";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";

const preamble = String.raw`\documentclass{article}
\usepackage{amsthm,siunitx}
\newcommand*{\Cdot}{{\raisebox{-0.25ex}{\scalebox{1.5}{$\cdot$}}}}
\def\di{{\mathchar'26\mkern-12mu d}}
\begin{document}
`;

it("keeps the wrapped code call protected while editing surrounding prose", () => {
  const source = String.raw`\documentclass{article}
\usepackage{seqsplit}
\let\textttOrig=\texttt
\def\texttt#1{\expandafter\textttOrig{\seqsplit{#1}}}
\begin{document}
\texttt{code} next.
\end{document}`;
  const p = projectLatexVisualDocument(source);
  expect(p.rawBlocks).toBe(0);
  const next = structuredClone(p.content);
  const text = next.content![0]!.content!.find((n) => n.type === "text")!;
  text.text = text.text!.replace("next", "after");
  expect(applyLatexVisualDocumentChange(source, p, next, {})?.source).toBe(
    source.replace("next", "after"),
  );
});

function checkFormula(formula: string) {
  const source = preamble + "\\begin{proof}Value $x+" + formula + "$.\\end{proof}\n\\end{document}";
  const projection = projectLatexVisualDocument(source);
  const next = structuredClone(projection.content);
  const node = next.content![0]!.content![0]!.content!.find((n) => n.type === "latexInlineMath")!;
  expect(node.attrs!.locked).toBeFalsy();
  node.attrs!.tex = node.attrs!.tex.replace("x+", "xy+");
  const result = applyLatexVisualDocumentChange(source, projection, next, {});
  expect(result?.source).toBe(source.replace("x+", "xy+"));
}

it("edits around quantities, breaks and styled symbols, and refuses the ones it cannot read", () => {
  checkFormula("\\SI{1.38e-23}{\\joule\\per\\kelvin}");
  checkFormula("\\qty{e4}{\\meter\\cubed}");
  checkFormula("a,\\allowbreak b");
  checkFormula("f_{\\Cdot}+\\di W");
  const raw = "$\\SI{3}{\\unknown}$";
  const source = preamble + "\\begin{proof}Value " + raw + ".\\end{proof}\n\\end{document}";
  const projection = projectLatexVisualDocument(source);
  expect(projection.content.content![0]!.content![0]!.content).toContainEqual(
    expect.objectContaining({
      type: "latexInlineCommand",
      attrs: expect.objectContaining({ raw }),
    }),
  );
  expect(latexDocumentMathSetup(preamble).macros.Cdot?.nativeSymbol).toBeTruthy();
  for (const replacement of ["\\foo", "\\cdot+1", "\\input{p}"]) {
    const rejected = latexDocumentMathSetup(preamble.replace("\\cdot", replacement));
    expect(rejected.macros.Cdot?.nativeSymbol, replacement).toBeFalsy();
  }
});
