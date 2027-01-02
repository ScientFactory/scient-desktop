import { createLayout } from "@scientfactory/ink/ink/layout";
import { semanticRow } from "@scientfactory/ink/ink/semantic";
import {
  compileScientex,
  createHostedSession,
  createLatexEditorSourceSnapshot,
  createScientexSession,
} from "@scientfactory/scientex";
import { drawingSketch } from "./drawingSketch";
import { expect, it } from "vite-plus/test";
import "../scient-latex.css";

it.each([true, false])(
  "keeps a title diagram separate from editable frame text (in preamble %s)",
  (preamble) => {
    const graphic = String.raw`\titlegraphic{\selectlanguage{english}
    \begin{figure}[H]\hspace*{-2cm}\scalebox{.5}{
    \begin{tikzpicture}
    \begin{scope}[every node/.style={circle,draw,fill=yellow!50}]
      \node (a) at (0,0) {A}; \node (b) at (2,1) {B};
    \end{scope}
    \end{tikzpicture}}\end{figure}\selectlanguage{hebrew}}`;
    const source = [
      "\\documentclass{beamer}",
      "\\title{Research}",
      preamble ? graphic : "",
      "\\begin{document}",
      preamble ? "" : graphic,
      "\\frame{\\titlepage}",
      "\\end{document}",
    ].join("\n");
    const session = createHostedSession(
      compileScientex(source),
      createLatexEditorSourceSnapshot(source),
      { reveal: () => {}, write: () => ({ accepted: false, reason: "Read-only" }) },
    );
    const index = Array.from({ length: session.paper.length }, (_, i) => i).find(
      (i) => session.paper.block(i).slide,
    )!;
    const row = semanticRow(session.paper.block(index), 624, "Protected", 16);
    const slot = row.querySelector<HTMLElement>("[data-ink-slide-graphic]")!;
    const art = session.artwork(index, slot.dataset.inkArtwork!);
    expect(art?.kind === "tikz" && drawingSketch(art.code, source)).toBeTruthy();
    expect(row.textContent).toContain("Research");
  },
);

it("places a seminar frame title in the themed header without moving its source", () => {
  const source = [
    "\\documentclass{beamer}",
    "\\usepackage{beamerseminar}",
    "\\usetheme{Warsaw}",
    "\\begin{document}",
    "\\frame{",
    "\\begin{slide}",
    "\\centerslidesfalse",
    "\\frametitle{Results}",
    "Summary",
    "\\end{slide}",
    "}",
    "\\end{document}",
  ].join("\n");
  const edit = createScientexSession(source);
  const { paper } = edit;
  const block = paper.block(0);
  const row = semanticRow(block, 624, "Protected", 16);
  expect(row.querySelector("[data-ink-slide-heading]")?.textContent).toBe("Results");
  expect(row.querySelector("[data-ink-slide-body]")?.textContent).not.toContain("Results");
  const field = block.fields.findIndex((f) => f.text === "Results");
  expect(paper.replace(0, { block: 0, field, caret: 4 }, "Data")).toBe(true);
  expect(edit.source()).toBe(source.replace("Results", "Data"));
  expect(paper.history(false)).toBe(true);
  expect(edit.source()).toBe(source);
});

it("preserves compact table settings and displays rotated labels without exposing their commands", () => {
  const edit = article(
    [
      "\\begin{table}",
      "\\fontsize{7pt}{7pt}\\selectfont",
      "\\setlength{\\tabcolsep}{0pt}",
      "\\renewcommand{\\arraystretch}{0.75}",
      "\\begin{tabularx}{\\linewidth}{lXX}",
      "Test & \\rotatebox{90}{\\raisebox{1pt}{\\tikz\\fill[blue] (0,0) circle (.5ex);} Score} & \\rotatebox{-90}{Rate} \\\\",
      "Trial & 42 & 37 \\\\",
      "\\end{tabularx}",
      "\\end{table}",
    ].join("\n"),
  );
  const { paper } = edit;
  const block = paper.block(0);
  const row = semanticRow(block, 420, "Protected", 14);
  document.body.append(row);
  try {
    const table = row.querySelector("table")!;
    expect(block.table?.presentation).toMatchObject({
      width: "100%",
      tabColSep: "0in",
      fontScale: 0.7,
      arrayStretch: 0.75,
    });
    expect(table.textContent).toContain("Score");
    expect(table.textContent).toContain("Rate");
    expect(table.textContent).not.toContain("rotatebox");
    const label = table.querySelector("button")!;
    expect(getComputedStyle(label).writingMode).toBe("vertical-rl");
    const original = edit.source();
    const field = block.fields.findIndex((f) => f.text === "42");
    expect(paper.replace(0, { block: 0, field, caret: 2 }, "43")).toBe(true);
    expect(edit.source()).toBe(original.replace("42", "43"));
    expect(paper.history(false)).toBe(true);
    expect(edit.source()).toBe(original);
  } finally {
    row.remove();
  }
});

it("contains a wide table without forcing the sheet to scroll sideways", () => {
  const edit = article(
    "\\begin{tabular}{lll}Unbreakable & Unbreakable & Unbreakable \\\\\\end{tabular}",
  );
  const row = semanticRow(edit.paper.block(0), 100, "Protected", 16);
  document.body.append(row);
  try {
    const viewport = row.querySelector<HTMLElement>("[data-ink-scrollable]")!;
    expect(viewport.scrollWidth).toBeGreaterThan(viewport.clientWidth);
    expect(getComputedStyle(viewport).scrollbarWidth).toBe("none");
    expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
  } finally {
    row.remove();
  }
});

function article(body: string) {
  return createScientexSession(
    ["\\documentclass{article}", "\\begin{document}", body, "\\end{document}"].join("\n"),
  );
}

it("ends a justified paragraph before its bottom-of-page notes", () => {
  const { paper } = article(
    "One\\footnote{First note.} two three four five six seven eight nine ten eleven twelve last words",
  );
  const row = semanticRow(paper.block(0), 470, "Protected", 16);
  document.body.append(row);
  try {
    const notes = row.querySelector<HTMLElement>(":scope > [data-ink-notes]")!;
    expect(notes.textContent).toContain("First note.");
    const field = [...row.querySelectorAll("[data-ink-field]")].find((e) =>
      e.textContent?.endsWith("last words"),
    )!;
    const text = field.firstChild!;
    const range = document.createRange();
    range.setStart(text, text.textContent!.length - 10);
    range.setEnd(text, text.textContent!.length);
    const width = range.getBoundingClientRect().width;
    expect(width).toBeGreaterThan(0);
    notes.remove();
    expect(range.getBoundingClientRect().width).toBeCloseTo(width, 1);
  } finally {
    row.remove();
  }
});

it.each(["^", "_"])("keeps a leading %s script attached without painting a vacant letter", (op) => {
  const edit = article("Author$" + op + "{1}$ and $x" + op + "{}$.");
  const { paper } = edit;
  const block = paper.block(0);
  const row = semanticRow(block, 500, "Protected", 16);
  document.body.append(row);
  try {
    const anchor = row.querySelector("[data-ink-boundary]")!;
    expect(anchor.getBoundingClientRect().width).toBeLessThanOrEqual(1);
    expect(row.querySelectorAll(".ink-empty-slot")).toHaveLength(1);
    const canvas = document.createElement("canvas");
    const line = createLayout(canvas.getContext("2d")!).layout(block.tree!, 500, 16);
    expect(line.stops.filter((stop) => stop.vacantWidth)).toHaveLength(1);
    const field = Number(anchor.getAttribute("data-ink-field"));
    const point = { block: 0, field, caret: 0 };
    const before = edit.source();
    expect(paper.replaceSelection!(paper.revision, point, point, "A")).toBe(true);
    expect(edit.source()).toBe(before.replace("Author$", "Author$A"));
    expect(paper.history(false)).toBe(true);
    expect(edit.source()).toBe(before);
  } finally {
    row.remove();
  }
});
