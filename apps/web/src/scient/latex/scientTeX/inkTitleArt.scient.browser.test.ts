import { expect, it } from "vite-plus/test";
import { createScientexSession } from "@scientfactory/scientex";
import { renderInkBlock } from "@scientfactory/ink";
import "../scient-latex.css";

it("keeps inline title images on the author baseline without reserving figure placeholders", () => {
  const source = [
    "\\documentclass{article}\\usepackage{arxiv}\\title{Report}\\date{}",
    "\\author{\\includegraphics[scale=.06]{mark.pdf}\\hspace{1mm}One\\\\Lab\\And \\includegraphics[scale=.06]{mark.pdf}\\hspace{1mm}Two\\\\Lab}",
    "\\begin{document}\\maketitle\\end{document}",
  ].join("\n");
  const session = createScientexSession(source);
  const el = renderInkBlock(session.paper.block(0), 640, "Unavailable", 16);
  document.body.append(el);
  try {
    const slots = [...el.querySelectorAll<HTMLElement>("[data-ink-title-image]")];
    expect(slots.map((slot) => slot.dataset.inkArtwork)).toEqual(["title0", "title1"]);
    expect(slots.map((slot) => slot.parentElement?.textContent)).toEqual(["One", "Two"]);
    const height = el.offsetHeight;
    for (const slot of slots) {
      const placeholder = document.createElement("div");
      placeholder.className = "scient-latex-figure-placeholder";
      placeholder.dataset.latexPreviewState = "pending";
      slot.append(placeholder);
      expect(placeholder.offsetHeight).toBe(0);
      const image = document.createElement("img");
      image.style.width = image.style.height = "8.16px";
      image.dataset.latexPreviewState = "ready";
      slot.replaceChildren(image);
      expect(image.getBoundingClientRect().width).toBeCloseTo(8.16, 1);
      expect(parseFloat(getComputedStyle(slot).marginInlineEnd)).toBeCloseTo(96 / 25.4, 1);
    }
    expect(el.offsetHeight).toBe(height);
    expect(session.source()).toBe(source);
  } finally {
    el.remove();
  }
});
