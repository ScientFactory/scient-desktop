import { mountInk } from "@scientfactory/ink";
import { createScientexSession } from "@scientfactory/scientex";
import { expect, it } from "vite-plus/test";
import "../scient-latex.css";

it("reuses row bitmaps without carrying text, math, or selection into a different paragraph", async () => {
  const paragraphs = Array.from({ length: 240 }, (_, i) =>
    i % 4 === 0 ? "Formula $\\frac{1}{2}$ for row " + i + "." : "Ordinary paragraph " + i + ".",
  );
  const session = createScientexSession(
    ["\\documentclass{article}", "\\begin{document}", ...paragraphs, "\\end{document}"].join(
      "\n\n",
    ),
  );
  const host = document.createElement("div");
  host.style.cssText = "position:relative;height:480px;width:740px;overflow:auto";
  document.body.append(host);
  const view = mountInk(host, session.paper, {
    scrollContainer: host,
    toolbar: false,
    hold: () => true,
    editing() {},
    writing: "Text",
    formula: "Formula",
    protectedContent: "Protected",
    refused: "Refused",
    unstored: "Unstored",
    pageMetrics: {
      paperWidth: 740,
      paperHeight: 900,
      marginLeft: 60,
      marginRight: 60,
      marginTop: 54,
      marginBottom: 54,
      gap: 24,
      fontSize: 16,
    },
  });
  const canvas = (i: number) =>
    host.querySelector<HTMLCanvasElement>('canvas[data-block="' + i + '"]')!;
  try {
    await document.fonts.ready;
    const first = canvas(1);
    const bitmap = first.toDataURL();
    const formula = canvas(0).toDataURL();
    const seen = new Set<HTMLCanvasElement>();
    for (let y = 0; y < host.scrollHeight; y += 300) {
      view.setScrollTop(y);
      for (const row of host.querySelectorAll<HTMLCanvasElement>("canvas[data-block]")) {
        seen.add(row);
        const index = Number(row.dataset.block);
        if (index % 4 === 0) {
          expect(row.getAttribute("aria-label")).toBeNull();
          expect(row.querySelector("math")).toBeTruthy();
          expect(row.textContent).toContain("for row " + index + ".");
        } else {
          expect(row.getAttribute("aria-label")).toBe(paragraphs[index]);
          expect(row.childElementCount).toBe(0);
        }
      }
    }
    expect(seen.size).toBeLessThan(paragraphs.length);
    view.setScrollTop(0);
    expect(canvas(1).toDataURL()).toBe(bitmap);
    expect(canvas(0).toDataURL()).toBe(formula);
    view.goToBlock(1);
    view.focus();
    const input = host.querySelector("textarea")!;
    expect(input.value).toBe(paragraphs[1]);
    input.setSelectionRange(2, 9);
    input.dispatchEvent(new Event("selectionchange"));
    const selected = canvas(1).toDataURL();
    expect(selected).not.toBe(bitmap);
    view.setScrollTop(host.scrollHeight);
    view.setScrollTop(0);
    expect(canvas(1).toDataURL()).toBe(selected);
    expect(session.paper.replace(0, { block: 1, field: 0, caret: 3 }, "New")).toBe(true);
    expect(canvas(1).getAttribute("aria-label")).toBe("New");
    expect(view.history(false)).toBe(true);
    expect(canvas(1).getAttribute("aria-label")).toBe(paragraphs[1]);
  } finally {
    view.unmount();
    host.remove();
  }
});
