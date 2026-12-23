import { expect, it } from "vite-plus/test";
import { page } from "vitest/browser";
import { render } from "../../../test/render";
import { coordinateSketch, drawingPreview } from "./LatexDrawingPreview";
import "./scient-latex.css";

const pre = String.raw`\newcommand{\pattern}[4]{% mesh pattern
  \raisebox{0.6ex}{
    \begin{tikzpicture}[scale=0.35, baseline=(current bounding box.center), #1]
      \foreach \x/\y in {#4} \fill[gray!50] (\x,\y) rectangle +(1,1);
      \draw (0.01,0.01) grid (#2+0.99,#2+0.99);
      \foreach \x/\y in {#3} \filldraw (\x,\y) circle (6pt);
    \end{tikzpicture}}
}`;
it("rejects unknown drawing definitions and incomplete or unsupported coordinate pictures", () => {
  expect(drawingPreview("\\[\\pattern{scale=1}{1}{1/1}{0/0}\\]", "", false)).toBeNull();
  const picture = (body: string) =>
    coordinateSketch("\\begin{tikzpicture}" + body + "\\end{tikzpicture}", "caption");
  expect(picture("\\draw (0,0) rectangle (2,2);")).toBeTruthy();
  expect(picture("\\draw (0,0) rectangle (2,2);\\draw (1,1) circle (1);")).toBeNull();
  expect(picture("\\draw (0,0) rectangle (2,2)")).toBeNull();
});

it("reads double rules, partial rules and a protected multirow without executing commands", async () => {
  const cell = String.raw`$\pattern{scale=0.8}{1}{1/1}{1/0}$`;
  const table = String.raw`\begin{table}[ht]\begin{center}\begin{tabular}{|l c||c|}
\hline \footnotesize{Nr.} & \footnotesize{Pattern} & \footnotesize{Ref.}\\
\hline\hline \footnotesize{N1} & ${cell} & \multirow{2}{*}{\footnotesize{Thm.~\ref{a}}}\\
\cline{1-2} \footnotesize{N2} & ${cell} & \footnotesize{\multirow{1.2}{1.3cm}{}}\\
\hline\end{tabular}\end{center}\caption{Patterns of length $1$.}\end{table}`;
  await using screen = await render(drawingPreview(table, pre, true), { router: false });
  const host = screen.container;
  await expect.poll(() => host.querySelectorAll("svg").length).toBe(2);
  const cells = host.querySelectorAll<HTMLElement>("[role=cell]");
  expect(getComputedStyle(cells[3]!).borderTopStyle).toBe("double");
  expect(getComputedStyle(cells[3]!).borderRightStyle).toBe("none");
  expect(getComputedStyle(cells[4]!).borderRightStyle).toBe("double");
  expect(getComputedStyle(cells[6]!).borderTopStyle).toBe("solid");
  expect(getComputedStyle(cells[8]!).borderTopStyle).toBe("none");
  expect(host.textContent).toContain("\\ref{a}");
  expect(host.textContent).toContain("Patterns of length 1.");
  expect(drawingPreview(table.replace("N1", "\\input{danger}"), pre, true)).toBeNull();
  const dir = import.meta.env.VITE_SCIENT_LATEX_GRID_SCREENSHOTS;
  if (dir)
    for (const theme of ["light", "dark"]) {
      host.style.cssText =
        theme === "light" ? "background:white;color:black" : "background:#16181b;color:white";
      await page.screenshot({ path: dir + "/ruled-" + theme + ".png" });
    }
});

it("sketches bounded numeric graph loops, rejecting partial or unbounded drawings", async () => {
  const graph = String.raw`\begin{tikzpicture}[scale=1.2]
\foreach \i in {0,...,2}{\coordinate (v\i) at (90-120*\i:1.5);}
\draw[thick,black] (v0)--(v1)--(v2)--cycle;
\foreach \i in {0,...,2}{\node[fill=black,text=white,circle] at (v\i){\i};}
\end{tikzpicture}`;
  await using screen = await render(<div>{coordinateSketch(graph, "Graph")}</div>, {
    router: false,
  });
  expect(screen.container.querySelectorAll("circle")).toHaveLength(3);
  expect(screen.container.querySelectorAll("line")).toHaveLength(3);
  expect(coordinateSketch(graph.replace("0,...,2", "0,...,99"), "Graph")).toBeNull();
  expect(coordinateSketch(graph.replace("cycle;", "cycle;\\unknown;"), "Graph")).toBeNull();
  expect(coordinateSketch(graph.replace("(v1)", "(missing)"), "Graph")).toBeNull();
});

it("draws static named vertices and rejects incomplete or unsupported paths", async () => {
  const graph = String.raw`\begin{tikzpicture}
  \node[circle,draw] (a) at (0, 0) {A};
  \node[draw=blue,circle] (b) at (2,0) {B};
  \draw (a) -- (b);
  \end{tikzpicture}`;
  await using screen = await render(<div>{coordinateSketch(graph, "Graph")}</div>, {
    router: false,
  });
  expect(screen.container.querySelectorAll("circle")).toHaveLength(2);
  expect(screen.container.querySelector("line")?.getAttribute("x2")).toBe("2");
  for (const bad of ["(a) -- (missing)", "(a) edge (b)", "(a) -- (b);\\unknown"]) {
    expect(coordinateSketch(graph.replace("(a) -- (b)", bad), "Graph")).toBeNull();
  }
  expect(coordinateSketch(graph.replace("(2,0)", "(200,0)"), "Graph")).toBeNull();
});
