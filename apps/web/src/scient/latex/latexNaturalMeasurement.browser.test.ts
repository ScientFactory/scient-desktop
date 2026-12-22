import { expect, it, vi } from "vite-plus/test";
import type { EditorView } from "@tiptap/pm/view";
import "./scient-latex.css";
import { pageScale } from "./latexPagedGeometry";
import {
  measureNatural,
  naturalTextLines,
  resetNaturalMeasurement,
} from "./latexNaturalMeasurement";

it("reads the winning glyph only once on an uncached line break", () => {
  const host = document.createElement("div");
  host.style.cssText = "position:absolute;font:16px/20px monospace;width:20ch;word-break:break-all";
  const text = document.createTextNode("x".repeat(36));
  host.append(text);
  document.body.append(host);
  try {
    const range = document.createRange();
    const read = range.getClientRects.bind(range);
    const offsets: number[] = [];
    vi.spyOn(range, "getClientRects").mockImplementation(() => {
      if (range.endOffset === range.startOffset + 1) offsets.push(range.startOffset);
      return read();
    });
    const lines = naturalTextLines(text, range);
    expect(lines.map((line) => line.offset)).toEqual([0, 20]);
    expect(offsets.filter((offset) => offset === 20)).toHaveLength(1);
  } finally {
    host.remove();
  }
});

it("checks saved line starts against new glyphs after remount, resize and movement", () => {
  const host = document.createElement("div");
  host.style.cssText = "position:absolute;top:0;font:16px/20px monospace;word-break:break-all";
  document.body.append(host);
  try {
    const read = (width: number, value = "w".repeat(240)) => {
      host.style.width = width + "ch";
      const text = document.createTextNode(value);
      host.replaceChildren(text);
      const range = document.createRange();
      const reads = vi.spyOn(range, "getClientRects");
      const lines = naturalTextLines(text, range);
      return { lines, calls: reads.mock.calls.length };
    };
    const first = read(24);
    const warm = read(24);
    expect(first.lines.length).toBeGreaterThan(5);
    expect(warm.lines).toEqual(first.lines);
    expect(warm.calls).toBeLessThan(first.calls / 2);
    host.style.top = "37px";
    const moved = read(24);
    expect(moved.lines[1]!.top - first.lines[1]!.top).toBeCloseTo(37);
    const narrow = read(17);
    expect(narrow.lines.length).toBeGreaterThan(first.lines.length);
    expect(narrow.lines).toEqual(read(17, "x".repeat(240)).lines);
    expect(read(24).lines).toEqual(moved.lines);
    const spaced = "word ".repeat(48);
    const cold = read(22, spaced);
    const repeated = read(22, spaced);
    expect(repeated.lines).toEqual(cold.lines);
    expect(repeated.calls).toBeLessThan(cold.calls);
    expect(read(16, spaced).lines).toEqual(read(16, "text ".repeat(48)).lines);
  } finally {
    host.remove();
  }
});

it("preserves the combined skip when remeasuring a proof without its preceding theorem", () => {
  const dom: EditorView["dom"] = document.createElement("div");
  dom.className = "scient-latex-visual-document";
  dom.style.width = "500px";
  dom.innerHTML = `
    <div class="node-latexScientific"><div class="scient-latex-scientific-structure">Theorem</div></div>
    <div class="node-latexScientific"><div class="scient-latex-scientific-structure" data-proof>Proof</div></div>
  `;
  document.body.append(dom);
  const view = { dom } as EditorView;
  const proof = dom.lastElementChild as HTMLElement;
  const margin = (node: HTMLElement) => getComputedStyle(node.firstElementChild!).marginBlockStart;
  try {
    expect(margin(proof)).toBe("0px");
    expect(measureNatural(view, proof, margin)).toBe(margin(proof));
    const marker = document.createElement("div");
    marker.className = "scient-latex-page-marker";
    proof.before(marker);
    expect(measureNatural(view, proof, margin)).toBe("0px");
    marker.className = "scient-latex-pagination-gap ProseMirror-widget";
    expect(margin(proof)).toBe("0px");
    expect(measureNatural(view, proof, margin)).toBe("0px");
    dom.firstElementChild!.remove();
    expect(parseFloat(margin(proof))).toBeGreaterThan(0);
    expect(measureNatural(view, proof, margin)).toBe(margin(proof));
  } finally {
    resetNaturalMeasurement(view);
    dom.remove();
  }
});

it("uses the fractional sheet width for stable Visual after fit-to-width", () => {
  const root = document.createElement("div");
  root.dataset.stableOpening = "true";
  root.style.cssText = "box-sizing:border-box;width:770.4375px;transform:scale(.903375)";
  document.body.append(root);
  try {
    const scale = pageScale(root, root.getBoundingClientRect().width);
    expect(Math.abs(26000 * (scale - 0.903375))).toBeLessThan(0.03);
  } finally {
    root.remove();
  }
});
