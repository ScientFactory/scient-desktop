import { convertLatexToMarkup } from "mathlive/ssr";
import { expect, it } from "vite-plus/test";
import { compactMathMarkup } from "./compactMathReading";

const render = (source: string) =>
  convertLatexToMarkup("\\textstyle " + source, { defaultMode: "inline-math" });

it.each(["x^2", "n_{12}", "y_i", "\\frac{x}{2}", "\\frac{12}{34}"])(
  "retains glyphs and rule in the compact stack for %s",
  (source) => {
    const original = render(source);
    const compact = compactMathMarkup(source, original);
    expect(compact).toContain('data-compact-ink="stack"');
    expect(compact).not.toContain("ML__vlist-t");
    const leaves = /<span class="ML__(?:mathit|cmr|frac-line)"[^>]*>[^<]*<\/span>/gu;
    expect(compact.match(leaves)).toEqual(original.match(leaves));
  },
);

it.each([
  "x",
  "x^2_3",
  "x^{y^2}",
  "\\frac{x}{\\frac{1}{2}}",
  "\\frac{x+y}{2}",
  "\\begin{matrix}a&b\\\\c&d\\end{matrix}",
  "\\begin{cases}x&1\\\\y&2\\end{cases}",
])("keeps unsupported %s verbatim", (source) => {
  const markup = render(source);
  expect(compactMathMarkup(source, markup)).toBe(markup);
});

it("rejects mismatched slots, truncated markup, unknown metrics and macro spellings", () => {
  const source = "\\frac{x}{2}";
  const markup = render(source);
  for (const invalid of [
    markup.slice(0, -7),
    markup.replace(/height:[\d.]+em/u, "height:0..69em"),
    markup.replace("ML__frac-line", "unknown"),
    markup + markup,
    render("\\frac{y}{3}"),
    render("x^2"),
  ]) {
    expect(invalid).not.toBe(markup);
    expect(compactMathMarkup(source, invalid)).toBe(invalid);
  }
  for (const spelling of ["\\custom", "x^2", "\\frac{x}{2", "\\frac{2}{x}"]) {
    expect(compactMathMarkup(spelling, markup)).toBe(markup);
  }
  const joined = render("\\frac{23}{1}");
  expect(compactMathMarkup("\\frac{3}{12}", joined)).toBe(joined);
});
