import { expect, it } from "vite-plus/test";

import plotlyExpressLine from "./plotlyExpressLine.fixture.json";
import { mountPlotlyView, type MountedPlotlyView } from "./plotlyRuntime";
import { parsePlotlySource } from "./plotlySpec";

// These run the real Plotly bundle and MathJax: the mocked unit tests could not catch that
// Plotly's validator throws on one-series Plotly Express figures.

type DisposableView = MountedPlotlyView & Disposable;

async function mount(figure: unknown): Promise<DisposableView> {
  const container = document.createElement("div");
  container.style.width = "480px";
  container.style.height = "320px";
  document.body.append(container);
  const view = await mountPlotlyView({
    container,
    parsed: parsePlotlySource(JSON.stringify(figure)),
    surface: "inline",
    theme: "light",
  });
  return Object.assign(view, {
    [Symbol.dispose]: () => {
      view.dispose();
      container.remove();
    },
  });
}

it("draws a one-series Plotly Express figure written by plotly.py 7", async () => {
  using view = await mount(plotlyExpressLine);

  expect(view.graph.querySelector(".scatterlayer .trace")).not.toBeNull();
  expect(view.warnings).toEqual([]);
});

it("never turns a TeX \\href into a script link", async () => {
  const label = "$\\href{javascript:window.__scientPlotlyHref=1}{x}$";
  using view = await mount({
    data: [{ type: "scatter", name: label, x: [1, 2], y: [1, 2] }],
    layout: {
      annotations: [{ text: label, x: 1, y: 1 }],
      showlegend: true,
      title: { text: label },
    },
  });

  expect(
    view.graph.querySelector('a[href^="javascript:" i], a[*|href^="javascript:" i]'),
  ).toBeNull();
});
