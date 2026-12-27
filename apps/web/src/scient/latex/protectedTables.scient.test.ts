import { expect, it } from "vite-plus/test";
import { coordinateSketch, drawingPreview } from "./LatexDrawingPreview";

const pre = String.raw`\newcommand{\pattern}[4]{% mesh pattern
  \raisebox{0.6ex}{
    \begin{tikzpicture}[scale=0.35, baseline=(current bounding box.center), #1]
      \foreach \x/\y in {#4} \fill[gray!50] (\x,\y) rectangle +(1,1);
      \draw (0.01,0.01) grid (#2+0.99,#2+0.99);
      \foreach \x/\y in {#3} \filldraw (\x,\y) circle (6pt);
    \end{tikzpicture}}
}`;
const cell = String.raw`$\pattern{scale=0.8}{1}{1/1}{1/0}$`;
const table = String.raw`\begin{table}[ht]\begin{center}\begin{tabular}{|l c||c|}
\hline \footnotesize{Nr.} & \footnotesize{Pattern} & \footnotesize{Ref.}\\
\hline\hline \footnotesize{N1} & ${cell} & \multirow{2}{*}{\footnotesize{Thm.~\ref{a}}}\\
\cline{1-2} \footnotesize{N2} & ${cell} & \footnotesize{\multirow{1.2}{1.3cm}{}}\\
\hline\end{tabular}\end{center}\caption{Patterns of length $1$.}\end{table}`;
const sketch = (body: string) =>
  coordinateSketch("\\begin{tikzpicture}" + body + "\\end{tikzpicture}", "Graph");
const loops = String.raw`
\foreach \i in {0,...,2}{\coordinate (v\i) at (90-120*\i:1.5);}
\draw[thick,black] (v0)--(v1)--(v2)--cycle;
\foreach \i in {0,...,2}{\node[fill=black,text=white,circle] at (v\i){\i};}
`;
const named = String.raw`
  \node[circle,draw] (a) at (0, 0) {A};
  \node[draw=blue,circle] (b) at (2,0) {B};
  \draw (a) -- (b);
`;

it.each([
  {
    name: "a ruled table of drawings",
    draw: () => drawingPreview(table, pre, true),
    refused: [
      () => drawingPreview(table.replace("N1", "\\input{danger}"), pre, true),
      () => drawingPreview("\\[\\pattern{scale=1}{1}{1/1}{0/0}\\]", "", false),
    ],
  },
  {
    name: "a coordinate path",
    draw: () => sketch("\\draw (0,0) rectangle (2,2);"),
    refused: [
      () => sketch("\\draw (0,0) rectangle (2,2);\\draw (1,1) circle (1);"),
      () => sketch("\\draw (0,0) rectangle (2,2)"),
    ],
  },
  {
    name: "a bounded loop",
    draw: () => sketch(loops),
    refused: [
      () => sketch(loops.replace("0,...,2", "0,...,99")),
      () => sketch(loops.replace("cycle;", "cycle;\\unknown;")),
      () => sketch(loops.replace("(v1)", "(missing)")),
    ],
  },
  {
    name: "named vertices",
    draw: () => sketch(named),
    refused: [
      () => sketch(named.replace("(a) -- (b)", "(a) -- (missing)")),
      () => sketch(named.replace("(a) -- (b)", "(a) edge (b)")),
      () => sketch(named.replace("(a) -- (b)", "(a) -- (b);\\unknown")),
      () => sketch(named.replace("(2,0)", "(200,0)")),
    ],
  },
])("draws $name and refuses what it cannot read whole", ({ draw, refused }) => {
  expect(draw()).not.toBeNull();
  for (const read of refused) expect(read(), String(read)).toBeNull();
});
