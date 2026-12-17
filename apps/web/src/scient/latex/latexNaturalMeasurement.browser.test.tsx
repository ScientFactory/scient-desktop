import type { Editor } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

import { mountVisual, position } from "./latexVisualBrowser.testkit";
import "./scient-latex.css";
import { measureNatural, naturalTextLines } from "./latexNaturalMeasurement";
import { latexPagedKey, pagedLayoutSettled } from "./latexPagedGeometry";

const mount = (key: string, source: string) =>
  mountVisual(`browser-natural-measurement-${key}`, source, { width: 1200 });

const settled = (editor: Editor) =>
  expect.poll(() => pagedLayoutSettled(editor.view), { timeout: 15000 }).toBe(true);

/** Where each line of `root` starts, read as measurement reads lines. */
function lineStarts(
  root: HTMLElement,
  sourceAt: (node: globalThis.Node, offset: number) => number,
) {
  const range = document.createRange();
  const starts: number[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode(); text; text = walker.nextNode())
    for (const line of naturalTextLines(text, range)) starts.push(sourceAt(text, line.offset));
  return starts;
}

it.each([
  // Odd pages shift their blocks by the mirrored margins, to a fractional rect edge.
  ["two-sided letter", "[twoside]", false],
  // 210 mm is a fractional CSS width, which offsetWidth rounds.
  ["A4", "[a4paper]", true],
])(
  "copies a block at the live block's exact width on paper zoomed to the pane (%s)",
  async (_, options, fractional) => {
    await using visual = await mount(
      `width-${options}`,
      `\\documentclass${options}{article}\n\\begin{document}\n${Array.from({ length: 40 }, () => "Lines break where the paper does. ".repeat(12)).join("\n\n")}\n\\end{document}\n`,
    );
    const { view } = visual.editor;
    await settled(visual.editor);
    const paper = parseFloat(getComputedStyle(view.dom).width);
    expect(view.dom.getBoundingClientRect().width / paper).not.toBeCloseTo(1, 2);
    expect(Number.isInteger(paper)).toBe(!fractional);
    // A copy one 1/64 px layout unit narrower than the live block moves a word that just fits.
    // How a zoomed rect rounds depends on where the block is, so read blocks on every page.
    const read = (
      block: HTMLElement,
      sourceAt: (node: globalThis.Node, offset: number) => number,
    ) => ({
      width: getComputedStyle(block).width,
      starts: lineStarts(block, sourceAt),
    });
    const paragraphs = [...view.dom.querySelectorAll("p")];
    expect(paragraphs).toHaveLength(40);
    if (options === "[twoside]") expect(paragraphs.some((p) => p.style.left)).toBe(true);
    const live = paragraphs.map((paragraph) => measureNatural(view, paragraph, read, true));
    expect(live[0]!.starts.length).toBeGreaterThan(3);
    expect(paragraphs.map((paragraph) => measureNatural(view, paragraph, read))).toEqual(live);
  },
);

it("measures a word that page decorations split as one text, keeping marks, math and positions", async () => {
  await using visual = await mount(
    "split",
    "\\documentclass{article}\n\\begin{document}\nPlain measurement text \\textbf{bold words} and $x^2$ after.\n\\end{document}\n",
  );
  const { editor } = visual;
  await settled(editor);
  const cut = position(editor, "mea");
  const math = position(editor, " after", true) - 1;
  const key = new PluginKey("pageBreakInsideWord");
  // What the paged presentation draws where a page breaks inside a word, a shifted line
  // across a formula, and an unrelated decoration that measurement keeps.
  editor.registerPlugin(
    new Plugin({
      key,
      props: {
        decorations: (state) =>
          DecorationSet.create(state.doc, [
            Decoration.inline(cut - 1, cut, { class: "scient-paged-hyphen" }),
            Decoration.widget(cut, () => {
              const gap = document.createElement("div");
              gap.className = "scient-latex-pagination-gap";
              return gap;
            }),
            Decoration.inline(cut, cut + 4, {
              class: "scient-paged-line",
              style: "position:relative;top:3px;left:2px;",
            }),
            Decoration.inline(cut + 9, cut + 13, { class: "kept" }),
            // ProseMirror sets this on the formula's own element, not on a wrapper.
            Decoration.inline(math - 4, math + 3, {
              class: "scient-paged-line",
              style: "position:relative;top:3px;",
            }),
          ]),
      },
    }),
  );
  try {
    const $cut = editor.state.doc.resolve(cut);
    const paragraph = editor.view.nodeDOM($cut.before($cut.depth)) as HTMLElement;
    expect(paragraph.querySelectorAll(".scient-paged-hyphen,.scient-paged-line")).toHaveLength(5);
    expect(paragraph.querySelector(".node-latexInlineMath.scient-paged-line")).not.toBeNull();
    const copy = measureNatural(editor.view, paragraph, (copy, sourceAt) => {
      const texts: Text[] = [];
      const walker = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
      for (let text = walker.nextNode(); text; text = walker.nextNode()) texts.push(text as Text);
      let unmapped = 0;
      for (const text of texts)
        for (let offset = 0; offset < text.length; offset++) {
          const at = sourceAt(text, offset);
          if (editor.state.doc.textBetween(at, at + 1) !== text.data[offset]) unmapped++;
        }
      return {
        first: texts[0]?.data,
        unmapped,
        paged: copy.querySelectorAll(".scient-paged-hyphen,.scient-paged-line").length,
        kept: copy.querySelector(".kept")?.textContent,
        bold: copy.querySelector("strong,b")?.textContent,
        math: copy.querySelectorAll(".node-latexInlineMath").length,
        mathShift: copy.querySelector<HTMLElement>(".node-latexInlineMath")?.style.top,
      };
    });
    expect(copy).toEqual({
      // Chromium hyphenates a word only within one text node.
      first: "Plain measurement ",
      unmapped: 0,
      paged: 0,
      kept: "text",
      bold: "bold words",
      math: 1,
      mathShift: "",
    });
  } finally {
    editor.unregisterPlugin(key);
  }
});

it("draws shifted column lines in one span per run, keeping marks, math, bidirectional text and positions", async () => {
  const sentence =
    "Measured \\textbf{bold run} text with $x_i^2$ and שלום עולם between words, then \\emph{slanted} prose. ";
  await using visual = await mount(
    "runs",
    `\\documentclass[twocolumn]{article}\n\\begin{document}\n${Array.from({ length: 8 }, () => sentence.repeat(22)).join("\n\n")}\n\\end{document}\n`,
  );
  const { editor } = visual;
  const { view } = editor;
  await settled(editor);
  const doc = editor.state.doc;
  const runs = () =>
    latexPagedKey
      .getState(editor.state)!
      .decorations.find(undefined, undefined)
      .filter(
        (decoration) =>
          (decoration as unknown as { type: { attrs?: { class?: string } } }).type.attrs?.class ===
          "scient-paged-line",
      )
      .map((decoration) => ({
        from: decoration.from,
        to: decoration.to,
        style: (decoration as unknown as { type: { attrs: { style: string } } }).type.attrs.style,
      }));
  const opened = runs();
  const geometry = latexPagedKey.getState(editor.state)!.geometry;
  // Lines in the second column and on later pages are shifted; the text crosses both.
  expect(new Set(geometry.map(({ page }) => page)).size).toBeGreaterThan(1);
  expect(opened.length).toBeGreaterThan(1);
  for (const [index, run] of opened.entries()) {
    // A run starts and ends at planned lines, all on one page and column.
    const lines = geometry.filter(({ from, to }) => from >= run.from && to <= run.to);
    expect(lines[0]?.from).toBe(run.from);
    expect(lines.at(-1)?.to).toBe(run.to);
    expect(new Set(lines.map(({ page, column }) => `${page}.${column}`)).size).toBe(1);
    // Runs are maximal: the next one either is not contiguous or has another offset.
    const next = opened[index + 1];
    if (next?.from === run.to) expect(next.style).not.toBe(run.style);
  }
  // Every planned line is drawn on one visual line. Upright, bold and italic faces have
  // their own ascents, so glyph boxes of one line differ by about a pixel.
  const range = document.createRange();
  const boxes = (from: number, to: number) => {
    const found: DOMRect[] = [];
    for (let at = from; at < to; at++) {
      if (!/\S/u.test(doc.textBetween(at, at + 1))) continue;
      const { node, offset } = view.domAtPos(at, 1);
      if (node.nodeType !== Node.TEXT_NODE || offset >= (node.textContent ?? "").length) continue;
      range.setStart(node, offset);
      range.setEnd(node, offset + 1);
      const box = [...range.getClientRects()].findLast((rect) => rect.width > 0);
      if (box) found.push(box);
    }
    return found;
  };
  for (const { from, to } of geometry) {
    const line = boxes(from, to);
    const tops = line.map(({ top }) => top);
    expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(
      Math.min(...line.map(({ height }) => height)) / 2,
    );
  }
  // Inside shifted spans, marks, formulas and right-to-left words keep their source.
  const spans = [...view.dom.querySelectorAll<HTMLElement>(".scient-paged-line")];
  let checked = 0;
  for (const span of spans) {
    const walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      if (text.parentElement?.closest(".node-latexInlineMath")) continue;
      const at = view.posAtDOM(text, 0);
      expect(doc.textBetween(at, at + text.textContent!.length)).toBe(text.textContent);
      checked++;
    }
  }
  // ProseMirror wraps each text, mark and formula of a run in its own element.
  expect(checked).toBeGreaterThan(opened.length);
  // Marks wrap the run's elements; formulas sit inside them.
  const shifted = (selector: string) =>
    spans.filter((span) => span.closest(selector) ?? span.querySelector(selector)).length;
  expect(shifted("strong")).toBeGreaterThan(0);
  expect(shifted("em")).toBeGreaterThan(0);
  expect(shifted(".node-latexInlineMath")).toBeGreaterThan(0);
  expect(spans.some((span) => /[\u0590-\u05ff]/u.test(span.textContent ?? ""))).toBe(true);
  // Re-measuring publishes the same runs.
  view.dom.dispatchEvent(new Event("scient-latex-layout-config"));
  await settled(editor);
  expect(runs()).toEqual(opened);
});

/** Test shells without hyphenation dictionaries (Linux, Windows) never break inside a word. */
function hyphenates() {
  const probe = document.createElement("div");
  probe.lang = "en";
  probe.style.cssText = "position:absolute;width:4em;hyphens:auto;font:16px serif;";
  probe.textContent = "uncharacteristically";
  document.body.append(probe);
  const range = document.createRange();
  range.selectNodeContents(probe.firstChild!);
  const lines = range.getClientRects().length;
  probe.remove();
  return lines > 1;
}

// Long words in a fixed pseudo-random order end many lines with a hyphen.
const words =
  "characteristically uncharacteristic electromagnetism counterintuitively internationalization representational interdisciplinary telecommunications measurement determines innovation feedback".split(
    " ",
  );
let seed = 7;
const body = Array.from({ length: 12 }, () =>
  Array.from({ length: 260 }, () => {
    seed = (seed * 48271) % 2147483647;
    return words[seed % words.length];
  }).join(" "),
).join("\n\n");

describe.runIf(hyphenates())("a page break inside a hyphenated word", () => {
  it.each([
    ["one column", ""],
    ["two columns", "[twocolumn]"],
    // Lines continued on a page of the other parity are shifted by the mirrored margins.
    ["two sides", "[twoside]"],
  ])(
    "keeps every line's page and the reading place on each re-measure (%s)",
    async (_, options) => {
      await using visual = await mount(
        options,
        `\\documentclass${options}{article}\n\\begin{document}\n${body}\n\\end{document}\n`,
      );
      const { editor, container } = visual;
      // Bound the reader so it scrolls, as in the app.
      container.style.cssText += ";display:flex;flex-direction:column";
      await settled(editor);
      const { view } = editor;
      const hyphen = container.querySelector<HTMLElement>(".scient-paged-hyphen");
      expect(hyphen).not.toBeNull();
      // Mirrored and column-shifted lines are drawn, one span per run of lines with one offset.
      if (options) expect(container.querySelector(".scient-paged-line")).not.toBeNull();
      const scroll = container.querySelector<HTMLElement>(".scient-latex-visual-scroll")!;
      const after = view.posAtDOM(hyphen!, hyphen!.childNodes.length);
      scroll.scrollTop +=
        hyphen!.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 300;
      await settled(editor);
      expect(scroll.scrollTop).toBeGreaterThan(0);
      const top = (at: number) => {
        let { node, offset } = view.domAtPos(at, 1);
        for (; node.nodeType !== Node.TEXT_NODE; offset = 0) {
          const child = node.childNodes[offset];
          if (!child) return undefined;
          node = child;
        }
        const range = document.createRange();
        range.setStart(node, offset);
        range.setEnd(node, offset + 1);
        return [...range.getClientRects()].findLast((box) => box.width > 0)?.top;
      };
      const layout = () => {
        const geometry = latexPagedKey.getState(editor.state)!.geometry;
        const text = editor.state.doc;
        return {
          lines: geometry.map(({ from, to, page, column }) => `${from}-${to}@${page}.${column}`),
          // A planned line the page draws over two lines moves everything after it.
          wrapped: geometry.filter(({ from, to }) => {
            let last = to - 1;
            while (last > from && /\s/u.test(text.textBetween(last, last + 1))) last--;
            const first = top(from),
              end = top(last);
            return first !== undefined && end !== undefined && Math.abs(end - first) > 1;
          }).length,
          scrollTop: scroll.scrollTop,
          // The continued word, where the reader is.
          reading: view.coordsAtPos(after).top - scroll.getBoundingClientRect().top,
        };
      };
      const opened = layout();
      expect(opened.wrapped).toBe(0);
      for (let pass = 0; pass < 3; pass++) {
        // Width, font and settings changes all re-measure from the published page breaks.
        view.dom.dispatchEvent(new Event("scient-latex-layout-config"));
        await settled(editor);
        expect({ pass, ...layout() }).toEqual({ pass, ...opened });
      }
    },
  );
});
