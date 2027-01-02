import { expect, it } from "vite-plus/test";
import { userEvent } from "vitest/browser";
import { createLayout } from "@scientfactory/ink/ink/layout";
import { fieldRange } from "@scientfactory/ink/ink/fieldRange";
import { mountInk, renderInkBlock } from "@scientfactory/ink";
import { createScientexSession } from "@scientfactory/scientex";

it("justifies wrapped lines, places the caret at each letter and keeps the short last line", async () => {
  const body =
    "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau omega";
  const session = createScientexSession(
    "\\documentclass{article}\n\\begin{document}\n" + body + "\n\\end{document}",
  );
  const spacing = session.paper.paragraphLayout!(0)!;
  expect(spacing.justify).toBe(true);
  const host = document.createElement("div");
  host.style.cssText =
    "position:relative;width:450px;height:600px;overflow:auto;scrollbar-width:none;--scient-latex-font-family:monospace";
  document.body.append(host);
  const view = mountInk(host, session.paper, {
    scrollContainer: host,
    toolbar: false,
    pageMetrics: {
      paperWidth: 450,
      paperHeight: 600,
      marginLeft: 0,
      marginRight: 0,
      marginTop: 0,
      marginBottom: 0,
      gap: 0,
      fontSize: 16,
    },
    writing: "Text",
    formula: "Formula",
    protectedContent: "Protected",
    refused: "Refused",
    unstored: "Unstored",
    editing: () => {},
    hold: () => true,
  });
  try {
    const row = host.querySelector<HTMLElement>('[data-block="0"]')!;
    const field = row.querySelector('[data-ink-field="0"]')!;
    const origin = row.getBoundingClientRect().left;
    const letters = Array.from(body, (letter, offset) => {
      const range = fieldRange(field, offset, offset + 1)!;
      expect(range.toString()).toBe(letter);
      const rect = range.getBoundingClientRect();
      return { letter, offset, left: rect.left - origin, right: rect.right - origin, y: rect.top };
    }).filter(({ letter }) => letter !== " ");
    const first = letters.filter((letter) => letter.y === letters[0]!.y);
    const next = letters.find((letter) => letter.y > letters[0]!.y)!;
    expect(first[0]!.left).toBeCloseTo(24, 0);
    expect(Math.abs(first.at(-1)!.right - 450)).toBeLessThan(1);
    expect(next.left).toBeCloseTo(0, 0);
    expect(letters.at(-1)!.right).toBeLessThan(440);
    const input = host.querySelector("textarea")!;
    for (const { offset, left, y } of letters.filter((_, i) => i % 9 === 0)) {
      await userEvent.click(host, { position: { x: left + 1, y: y + 8 } });
      expect(input.selectionStart).toBe(offset);
    }
    // The estimate used before a row is laid out is within one line.
    const layout = createLayout(document.createElement("canvas").getContext("2d")!, "monospace");
    const estimate = layout.measureHeight(session.paper.block(0).tree!, 450, 16, false, spacing);
    expect(Math.abs(estimate - row.offsetHeight)).toBeLessThan(20);
  } finally {
    view.unmount();
    host.remove();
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
