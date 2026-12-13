import { expect, it } from "vite-plus/test";
import { latexListLabelStyle } from "./latexListLabels";

const labels = (preamble: string) =>
  latexListLabelStyle(`\\documentclass{article}\n${preamble}\n\\begin{document}\n`);
const HEBREW = "\\usepackage{polyglossia}\n\\setdefaultlanguage{hebrew}\n";

it.each([
  [""],
  ["% \\renewcommand{\\labelitemii}{x}"],
  ["\\usepackage{enumitem}\\setlist[itemize]{leftmargin=*}"],
  ["\\usepackage{polyglossia}\n\\setdefaultlanguage{german}\n"],
])("an English or Latin-script document keeps LaTeX's standard labels (%j)", (preamble) => {
  expect(labels(preamble)).toEqual({});
});

it.each([
  ["\\setlist[enumerate,2]{label={\\arabic*)}}", 2, 'counter(list-item, decimal) ") "'],
  ["\\setlist[enumerate,2]{label=\\arabic*)}", 2, 'counter(list-item, decimal) ") "'],
  [
    "\\setlist[enumerate]{label=(\\roman*), leftmargin=*}",
    1,
    '"(" counter(list-item, lower-roman) ") "',
  ],
  ["\\setlist[2]{label=\\Alph*.}", 2, 'counter(list-item, upper-alpha) ". "'],
  ["\\setenumerate[1]{label=\\alph*:}", 1, 'counter(list-item, lower-alpha) ": "'],
  ["\\setlist[enumerate,2]{label=\\textbf{\\alph*}}", 2, '"\\\\textbf{\\\\alph*} "'],
])("reads the enumitem label %s with a balanced reader", (setting, level, content) => {
  expect(
    labels(`\\usepackage{enumitem}\n${setting}`)[`--scient-latex-enumerate-label-${level}`],
  ).toBe(content);
});

it("applies enumitem's precedence: kind and level over kind over level over all", () => {
  const style = labels(
    "\\usepackage{enumitem}\n\\setlist[enumerate,2]{label=\\roman*)}\n\\setlist[enumerate]{label=\\Alph*.}\n\\setlist{label=\\arabic*}",
  );
  expect(style["--scient-latex-enumerate-label-1"]).toBe('counter(list-item, upper-alpha) ". "');
  expect(style["--scient-latex-enumerate-label-2"]).toBe('counter(list-item, lower-roman) ") "');
});

it("draws a redefined label command as its source", () => {
  expect(labels("\\renewcommand{\\theenumii}{\\arabic{enumii}}")).toEqual({
    "--scient-latex-enumerate-label-2": '"\\\\labelenumii "',
  });
  expect(labels("\\renewcommand{\\labelitemii}{$\\star$}")).toEqual({
    "--scient-latex-itemize-label-2": '"\\\\labelitemii "',
  });
  expect(labels("\\usepackage{enumitem}\\setlist[2]{label=*}")).toMatchObject({
    "--scient-latex-itemize-label-2": '"*\u00a0\u00a0"',
    "--scient-latex-enumerate-label-2": '"* "',
  });
});

it("prints Polyglossia Hebrew's nested label in Hebrew letters and keeps unproven levels as source", () => {
  expect(labels(HEBREW)).toEqual({
    "--scient-latex-enumerate-label-1": 'counter(list-item, decimal) ". "',
    "--scient-latex-enumerate-label-2": '"(" counter(list-item, hebrew) ") "',
    "--scient-latex-enumerate-label-3": '"\\\\labelenumiii "',
    "--scient-latex-enumerate-label-4": '"\\\\labelenumiv "',
  });
});

it("never draws English labels for a language that prints its own", () => {
  const style = labels("\\usepackage{polyglossia}\n\\setdefaultlanguage{arabic}\n");
  expect(style["--scient-latex-enumerate-label-1"]).toBe('"\\\\labelenumi "');
  expect(style["--scient-latex-enumerate-label-2"]).toBe('"\\\\labelenumii "');
  expect(style["--scient-latex-itemize-label-2"]).toBeUndefined();
});

it.each([
  ["\\renewcommand*{\\labelenumi}{Q}"],
  ["\\def\\labelenumi{Q}"],
  ["\\iffalse\\renewcommand{\\labelenumi}{Q}\\fi"],
  ["\\AtBeginDocument{\\renewcommand\\labelenumi{Q}}"],
  ["\\expandafter\\def\\csname labelenumi\\endcsname{Q}"],
])("any definition of a label command shows that label as source (%s)", (definition) => {
  expect(labels(definition)["--scient-latex-enumerate-label-1"]).toBe('"\\\\labelenumi "');
});

it.each([
  ["\\iffalse\\setlist[enumerate,1]{label=Q}\\fi"],
  ["\\ifdefined\\x\\setlist[enumerate]{label=Q}\\fi"],
  ["\\AtBeginDocument{\\setlist[enumerate,1]{label=Q}}"],
  ["\\newcommand\\lists{\\setlist[enumerate,1]{label=Q}}"],
  ["\\begingroup\\setlist[enumerate,1]{label=Q}\\endgroup"],
])("a label setting TeX may not run where it stands leaves the label unknown (%s)", (setting) => {
  expect(labels(`\\usepackage{enumitem}\n${setting}`)["--scient-latex-enumerate-label-1"]).toBe(
    '"\\\\labelenumi "',
  );
});

it("a later proved setting of the same reach replaces an unknown one", () => {
  expect(
    labels(
      "\\usepackage{enumitem}\n\\iffalse\\setlist[enumerate,1]{label=Q}\\fi\n\\setlist[enumerate,1]{label=\\alph*)}",
    )["--scient-latex-enumerate-label-1"],
  ).toBe('counter(list-item, lower-alpha) ") "');
});
