import { expect, it } from "vite-plus/test";
import {
  LATEX_SOURCE_PIECE,
  applyLatexVisualDocumentChange,
  projectLatexVisualDocument,
} from "./latexVisualDocument";

const documentWith = (body: string) =>
  [
    "\\documentclass{article}",
    "\\usepackage{tikz}",
    "\\definecolor{ink}{HTML}{18405A}",
    "\\newcommand{\\station}[1]{\\textsf{\\textcolor{ink}{#1}}}",
    "\\newcommand{\\mesh}[1]{\\begin{tikzpicture}\\draw #1;\\end{tikzpicture}}",
    "\\newtheorem{conjecture}{Conjecture}",
    "\\begin{document}",
    body,
    "\\end{document}",
  ].join("\n");

const patternDefinition = String.raw`\newcommand{\pattern}[4]{% mesh pattern
  \raisebox{0.6ex}{
    \begin{tikzpicture}[scale=0.35, baseline=(current bounding box.center), #1]
      \foreach \x/\y in {#4} \fill[gray!50] (\x,\y) rectangle +(1,1);
      \draw (0.01,0.01) grid (#2+0.99,#2+0.99);
      \foreach \x/\y in {#3} \filldraw (\x,\y) circle (6pt);
    \end{tikzpicture}}
}`;
const pattern = "\\pattern{scale=0.6}{1}{1/1}{0/1}";

it.each([
  {
    name: "a table of drawings",
    pieces: [
      String.raw`\begin{center}
\begin{tabular}{rr}
First = $\mesh{(1,1)}$ & Second = $\mesh{(2,1)}$
\end{tabular}
\end{center}`,
    ],
    linkText: "drawing-table",
  },
  { name: "inline and displayed drawings", pieces: ["$\\mesh{(0,0)}$", "\\[\\mesh{(1,1)}\\]"] },
  { name: "a drawing followed by a full stop", pieces: ["\\[\n" + pattern + ".\n\\]"] },
  { name: "a relation between drawings", pieces: ["$" + pattern + "\\sim_{jd}" + pattern + "$"] },
  {
    name: "a labelled equation array with a drawing",
    pieces: [
      "\\begin{eqnarray}F(x)&=&x^{" +
        pattern +
        "}\\nonumber \\\\\n&=& 1\\label{eq:n}\\end{eqnarray}",
    ],
  },
])("keeps $name whole while editing the math and prose beside it", ({ pieces, linkText }) => {
  const source = documentWith("Plot $x$ beside.\n\n" + pieces.join("\n\n")).replace(
    "\\begin{document}",
    () => patternDefinition + "\n\\begin{document}",
  );
  const p = projectLatexVisualDocument(source);
  expect(
    p.blocks.slice(1).map(({ node }) => {
      const { name, raw } = node.content![0]!.attrs!;
      return [name, raw];
    }),
  ).toEqual(pieces.map((raw) => [LATEX_SOURCE_PIECE, raw]));
  if (linkText) expect(p.blocks[1]!.node.content![0]!.attrs!.linkText).toBe(linkText);
  const next = structuredClone(p.content);
  const [text, math] = next.content![0]!.content!;
  text!.text = "Draw ";
  expect(math!.type).toBe("latexInlineMath");
  math!.attrs!.tex = "y";
  expect(applyLatexVisualDocumentChange(source, p, next)?.source).toBe(
    source.replace("Plot $x$", "Draw $y$"),
  );
});
