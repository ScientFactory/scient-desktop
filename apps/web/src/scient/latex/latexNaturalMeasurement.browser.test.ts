import { expect, it, vi } from "vite-plus/test";
import "./scient-latex.css";
import { pageScale } from "./latexPagedGeometry";
import { naturalTextLines } from "./latexNaturalMeasurement";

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
