// Second looks: limits, brackets, \text, operator names, existing \max, last-pixel clicks, first-click accuracy.
import * as M from "./m.mjs"; const { t, log } = M; const v = process.argv[2], n = "a_" + v + ".tex";
const D = (x) => "$" + x + "$";
const S = {
  lim: [[D(t`\int_0 f`), "∫", ["@ArrowRight", "@ArrowLeft", "^1"]], [D(t`\int_0`), 0.9, ["@End", "^1"]], [D(t`\int_0`), 0.9, ["@End", "^1", "~800", "x"]], [D(t`\sum_{i=1}`), 0.9, ["@End", "^n"]], [D(t`\sum_{i=1} a_i`), "i#1", ["@End", "+1"]], [D(t`x_1`), "x", ["@End", "^2"]], [D(t`\int_0^1 f`), "1", ["@Backspace", "2"]], [D(t`\int_a f`), 0.3, ["@Home", "@ArrowRight", "^b"]]],
  ops: [[D(t`\max_{x} f`), "f", ["g"]], [D(t`\max_{x} f`), "x", ["y"]], [D(t`\lim_{x\to 0} f`), "f", ["g"]], [D(t`\lim_{x\to 0} f`), "0", ["1"]], [D(t`a`), "a", ["+", "\\max", " ", "_x"]], [D(t`a`), "a", ["+", "\\det", " ", "A"]], [D(t`\sin x + \log y`), "y", ["z"]]],
  br: [[D(t`f(x)`), ")", ["(y)"]], [D(t`a`), "a", ["(b)"]], [D(t`a`), "a", ["[b]"]], [D(t`a`), "a", ["(b", "@ArrowRight", "+c"]], [D(t`a`), "a", ["f(x)/2"]], [D(t`\left(a+b\right)`), "b", ["+c"]], [D(t`\bigl(a+b\bigr)`), "b", ["+c"]], [D(t`a`), "a", ["\\{", "b", "\\}"]]],
  txt: [[D(t`x \text{ if } y`), "if", ["f"]], [D(t`a`), "a", ["\\text", "@Enter", " if so", "@ArrowRight", "+b"]], [D(t`a`), "a", ["\\text", " ", "or"]], [D(t`a`), "a", ["\\text{", "for all", "}", "b"]], [D(t`a`), "a", ["\\mathrm{d}", "x"]], [D(t`a`), "a", ["\\frac{b}{c}", "+d"]], [D(t`a`), "a", ["^\\infty", " ", "@ArrowRight", "b"]]],
}[v];
M.mk(n, t`\usepackage{amsmath,amssymb}`, S.map(([x], i) => `Case ${i}: formula ${x} in text.`));
await M.run({}, async ({ page }) => { await M.start(page, n); await M.cases(page, n, S.map(([x, a, s], i) => [v + i + " " + x, i, a, s]), { pre: "s1", shots: false, min: 1000 }); await M.shot(page, "s1-" + v); }, 80000);
