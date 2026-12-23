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

it("retains the cited title, label and styled macro while editing the statement body", () => {
  const source = documentWith(
    "\\begin{conjecture}[A~\\cite{Key}]\\label{c}Visit \\station{B}.\\end{conjecture}",
  );
  const p = projectLatexVisualDocument(source);
  expect(p.blocks[0]?.node.type).toBe("latexScientific");
  const changed = structuredClone(p.content);
  const statement = changed.content![0]!;
  expect(statement.attrs?.titleSource).toBe("A~\\cite{Key}");
  expect(statement.content![0]!.content!.at(-2)?.attrs?.linkText).toBe(
    "\\textsf{\\textcolor{ink}{B}}",
  );
  statement.content![0]!.content!.find((node) => node.type === "text")!.text = "Leave ";
  expect(applyLatexVisualDocumentChange(source, p, changed)?.source).toBe(
    source.replace("Visit", "Leave"),
  );
});

it("keeps a drawing grid out of cell math without changing its source during nearby edits", () => {
  const table = String.raw`\begin{center}
\begin{tabular}{rr}
First = $\mesh{(1,1)}$ & Second = $\mesh{(2,1)}$
\end{tabular}
\end{center}`;
  const source = documentWith("Before.\n\n" + table + "\n\nAfter.");
  const p = projectLatexVisualDocument(source);
  expect(p.blocks[1]!.node.content?.[0]?.attrs).toMatchObject({
    name: LATEX_SOURCE_PIECE,
    raw: table,
    linkText: "drawing-table",
  });
  const next = structuredClone(p.content);
  next.content![0]!.content![0]!.text = "BeforeZ.";
  expect(applyLatexVisualDocumentChange(source, p, next)?.source).toBe(
    source.replace("Before.", "BeforeZ."),
  );
});

it("exposes the complete drawing source while retaining adjacent editable math", () => {
  const inline = "$\\mesh{(0,0)}$";
  const display = "\\[\\mesh{(1,1)}\\]";
  const source = documentWith("Plot " + inline + " beside $x$.\n\n" + display);
  const p = projectLatexVisualDocument(source);
  const first = p.blocks[0]!.node;
  expect(first.content?.[1]?.attrs).toMatchObject({ name: LATEX_SOURCE_PIECE, raw: inline });
  expect(first.content?.[3]?.type).toBe("latexInlineMath");
  expect(p.blocks[1]!.node.content?.[0]?.attrs).toMatchObject({
    name: LATEX_SOURCE_PIECE,
    raw: display,
  });
  const changed = structuredClone(p.content);
  changed.content![0]!.content![0]!.text = "Draw ";
  expect(applyLatexVisualDocumentChange(source, p, changed)?.source).toBe(
    source.replace("Plot", "Draw"),
  );
});
