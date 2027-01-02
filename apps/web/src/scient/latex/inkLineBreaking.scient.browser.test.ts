import { expect, it } from "vite-plus/test";
import { createLayout } from "@scientfactory/ink/ink/layout";
import { renderInkBlock } from "@scientfactory/ink";
import { createScientexSession } from "@scientfactory/scientex";

it("justifies wrapped lines with identical stops and measurement, retaining the short last line", () => {
  const body =
    "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau omega";
  const session = createScientexSession(
    "\\documentclass{article}\n\\begin{document}\n" + body + "\n\\end{document}",
  );
  const tree = session.paper.block(0).tree!;
  const spacing = session.paper.paragraphLayout!(0)!;
  expect(spacing.justify).toBe(true);
  const layout = createLayout(document.createElement("canvas").getContext("2d")!, "monospace");
  const plan = layout.layout(tree, 450, 16, false, spacing);
  expect(plan.height).toBe(layout.measureHeight(tree, 450, 16, false, spacing));
  expect(plan.stops.map((s) => s.offset)).toEqual(
    Array.from({ length: body.length + 1 }, (_, i) => i),
  );
  const firstY = plan.stops[0]!.y;
  expect(plan.stops[0]!.x).toBe(24);
  expect(plan.stops.findLast((s) => s.y === firstY)!.x).toBeCloseTo(450, 4);
  expect(plan.stops.find((s) => s.y > firstY)!.x).toBe(0);
  expect(plan.stops.at(-1)!.x).toBeLessThan(450);
  for (const glyph of plan.glyphs) {
    expect(plan.stops[glyph.offset]!.x).toBeCloseTo(glyph.x, 4);
    expect(glyph.text).toEqual(body[glyph.offset]);
  }
});

it("keeps ragged-right prose unadjusted and native paragraph breaks source-neutral", () => {
  const body = "Normal text\nwith a long measurement.";
  const source =
    "\\documentclass{article}\n\\raggedright\n\\begin{document}\n" + body + "\n\\end{document}";
  const session = createScientexSession(source);
  expect(session.paper.paragraphLayout!(0)!.justify).toBe(false);
  const row = renderInkBlock(session.paper.block(0), 640, "Protected", 16);
  expect(row.style.textWrapStyle).toBe("pretty");
  expect(row.style.hyphens).toBe("auto");
  expect(row.textContent).toBe(body.replace("\n", " "));
  expect(session.source()).toBe(source);
});
