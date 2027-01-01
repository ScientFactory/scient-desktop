import { createScientexSession } from "@scientfactory/scientex";
import { semanticRow } from "@scientfactory/ink/ink/semantic";
import { expect, it } from "vite-plus/test";
import "../scient-latex.css";

it("honors a slide's algorithm scale without shrinking its title or other fields", () => {
  const { row, card } = frame(
    "\\usepackage{graphicx,algorithm,algpseudocode}",
    [
      "\\begin{frame}{Title}",
      "\\scalebox{0.7}{\\begin{algorithmic}",
      "\\State First",
      "\\end{algorithmic}}",
      "\\end{frame}",
    ].join("\n"),
  );
  try {
    const algorithm = card.querySelector("[data-ink-algorithm]")!;
    const fontSize = (el: Element) => Number.parseFloat(getComputedStyle(el).fontSize);
    expect(fontSize(algorithm) / fontSize(card)).toBeCloseTo(0.7, 2);
  } finally {
    row.remove();
  }
});

function frame(setup: string, body: string, options = "") {
  const source = [
    "\\documentclass[" + options + "]{beamer}",
    setup,
    "\\begin{document}",
    body,
    "\\end{document}",
  ].join("\n");
  const { paper } = createScientexSession(source);
  const slide = paper.block(0);
  const row = semanticRow(slide, 624, "Protected", 14.54);
  document.body.append(row);
  const card = row.querySelector<HTMLElement>("[data-ink-slide]")!;
  return { row, card, slide };
}

it.each([
  ["", 468],
  ["aspectratio=169", 351],
  ["aspectratio=1610", 390],
])(
  "uses the declared slide ratio and aligns Hebrew text with its list markers (%s)",
  (options, height) => {
    const { row, card } = frame(
      "",
      "\\begin{frame}{שלום}\n\\begin{enumerate}\n\\item דוגמה\n\\end{enumerate}\n\\end{frame}",
      options as string,
    );
    try {
      expect(card.offsetHeight).toBe(height);
      const item = card.querySelector("li")!;
      expect(getComputedStyle(item).direction).toBe("rtl");
      const field = item.querySelector("[data-ink-field]")!;
      expect(
        Math.abs(item.getBoundingClientRect().right - field.getBoundingClientRect().right),
      ).toBeLessThan(2);
    } finally {
      row.remove();
    }
  },
);

it("groups authors beside each other on a themed title slide without editable copies", () => {
  const { row, card, slide } = frame(
    "\\mode<presentation>{\\usetheme{Warsaw}}\n\\title[Talk]{Talk title}\n\\author[Team]{Alice \\and Bob}",
    "\\begin{frame}\n\\titlepage\n\\end{frame}",
  );
  try {
    expect(card.dataset.inkSlideStyle).toBe("split");
    expect(card.querySelector('[aria-level="1"]')?.textContent).toBe("Talk title");
    expect(slide.slide?.design?.footer).toEqual(["Team", "Talk"]);
    expect(slide.fields).toHaveLength(0);
    const names = card.querySelectorAll("[data-ink-slide-body] span");
    expect(names).toHaveLength(2);
    expect(names[0]!.getBoundingClientRect().top).toBe(names[1]!.getBoundingClientRect().top);
  } finally {
    row.remove();
  }
});

it("keeps the first column on the right in a Hebrew frame containing English text", () => {
  const { row, card } = frame(
    "",
    [
      "\\begin{frame}{שלום}",
      "\\begin{columns}",
      "\\column{0.5\\textwidth}",
      "First",
      "\\column{0.5\\textwidth}",
      "Second",
      "\\end{columns}",
      "\\end{frame}",
    ].join("\n"),
  );
  try {
    const cells = card.querySelectorAll("[data-ink-columns] > div");
    expect(cells).toHaveLength(2);
    expect(cells[0]!.getBoundingClientRect().left).toBeGreaterThan(
      cells[1]!.getBoundingClientRect().left,
    );
  } finally {
    row.remove();
  }
});

it("resolves literal slide colors without applying a theme inside an unused command", () => {
  const { row, card } = frame(
    "\\newcommand{\\ignored}{\\usetheme{Warsaw}}\n\\definecolor{canvas}{rgb}{0.05,0.1,0.125}\n\\setbeamercolor{background canvas}{bg=canvas}\n\\setbeamercolor{normal text}{fg=white}",
    "\\begin{frame}{Title}\nWords\n\\end{frame}",
  );
  try {
    expect(card.dataset.inkSlideStyle).toBeUndefined();
    expect(getComputedStyle(card).backgroundColor).toBe("rgb(13, 26, 32)");
    expect(getComputedStyle(card).color).toBe("rgb(255, 255, 255)");
  } finally {
    row.remove();
  }
});
