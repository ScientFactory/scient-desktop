import { expect, it } from "vite-plus/test";
import { renderToStaticMarkup } from "react-dom/server";
import { drawingSketch } from "./drawingSketch";

it("draws the final numbered overlay of a scoped graph and declines transformed scopes", () => {
  const source = String.raw`\begin{tikzpicture}
    \begin{scope}[every node/.style={circle,draw,fill=yellow!50}]
    \node (a) at (0,0) {\Large A}; \node (b) at (2,1) {B};
    \end{scope}
    \begin{scope}
    \onslide<1>{\path [->,draw=red] (a) edge node {} (b);}
    \onslide<2>{\path [->,>={Stealth[sky]},draw=sky] (a) edge node {} (b);}
    \end{scope}
    \end{tikzpicture}`;
  const rendered = renderToStaticMarkup(drawingSketch(source, "\\definecolor{sky}{rgb}{0,.5,1}"));
  expect(rendered.match(/<circle/gu)).toHaveLength(2);
  expect(rendered.match(/<path/gu)).toHaveLength(2);
  expect(rendered).toContain("rgb(0 128 255)");
  expect(rendered).not.toContain("#ff0000");
  expect(drawingSketch(source.replace("every node", "rotate=30,every node"), "")).toBeNull();
});

it("honors preamble colors and declines unsupported picture and path transforms", () => {
  const paint = (picture: string, style: string) =>
    drawingSketch(
      "\\begin{tikzpicture}[" + picture + "]\\draw[" + style + "] (0,0)--(1,1);\\end{tikzpicture}",
      "\\definecolor{ocean}{RGB}{0,128,255}\\colorlet{edge}{ocean}{\\definecolor{edge}{HTML}{123456}}",
    );
  expect(renderToStaticMarkup(paint("", "edge"))).toContain("rgb(0 128 255)");
  for (const transform of [
    "rotate=30",
    "xscale=-1",
    "shift={(0,1)}",
    "transform canvas={scale=2}",
  ]) {
    expect(paint(transform, "edge")).toBeNull();
    expect(paint("", "edge," + transform)).toBeNull();
  }
});

it("sketches labeled arrows and explicit lists of bars without executing drawings", () => {
  const render = (body: string) =>
    renderToStaticMarkup(
      drawingSketch(
        "\\begin{tikzpicture}[x=1.1cm,y=3.5cm,stop/.style={circle,draw=ink,fill=mist,minimum size=8mm,thick}]\n" +
          body +
          "\n\\end{tikzpicture}",
        "\\definecolor{lake}{HTML}{007568}",
      ),
    );
  const graph = render(
    "\\node[stop] (a) at (0,0) {A};\\node[stop] (b) at (2.5,0) {B};\\draw[->,lake,thick] (a) to[bend left=27] node[above] {$1/2$} (b);",
  );
  expect(graph.match(/<circle/gu)).toHaveLength(2);
  expect(graph).toContain("1/2");
  expect(graph).toContain("#007568");
  const chart = render(
    "\\draw[ink] (0,0) -- (3.6,0);\\foreach \\x/\\v/\\lab in {0.6/0.25/A,1.8/0.5/B,3/0.25/C}{\\fill[lake] (\\x-.34,0) rectangle (\\x+.34,\\v);\\node[above] at (\\x,\\v) {$\\v$};\\node[below] at (\\x,0) {\\lab};}",
  );
  expect(chart.match(/<rect/gu)).toHaveLength(3);
  expect(chart).toContain(">0.5<");
  expect(chart).toContain(">C<");
  const [, top, , height] = /viewBox="([^"]+)"/u.exec(chart)![1]!.split(" ").map(Number);
  for (const text of chart.matchAll(/<text [^>]*y="([^"]+)"/gu)) {
    expect(Number(text[1]) - top!).toBeGreaterThanOrEqual(9);
    expect(top! + height! - Number(text[1])).toBeGreaterThanOrEqual(9);
  }
  expect(render("\\draw (0,0)--(1,0);\\input{external}")).toBe("");
});
