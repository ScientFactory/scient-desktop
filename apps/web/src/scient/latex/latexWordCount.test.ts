import { describe, expect, it } from "vite-plus/test";

import { countLatexWords } from "./latexWordCount";

describe("approximate LaTeX word count", () => {
  it("counts prose and leaves out the preamble, comments and commands", () => {
    const source = [
      "\\documentclass{article}",
      "\\usepackage{amsmath}",
      "\\title{Not counted here}",
      "\\begin{document}",
      "\\section{Heat transport} % a comment with many extra words",
      "Thin \\textbf{films} appear in coatings.",
      "\\end{document}",
    ].join("\n");
    // Heat transport + Thin films appear in coatings.
    expect(countLatexWords(source)).toBe(7);
  });

  it("leaves out mathematics, labels, references and citations", () => {
    const source = [
      "\\begin{document}",
      "The flux is $q = -\\kappa \\nabla T$ and \\(x^2\\) too \\cite{smith2020}.",
      "\\begin{equation}",
      "  T(x) = T_0 + x \\label{eq:one}",
      "\\end{equation}",
      "See Section~\\ref{sec:results} and \\eqref{eq:one}.",
      "\\[ a = b \\]",
      "\\end{document}",
    ].join("\n");
    // The flux is and too. + See Section and.
    expect(countLatexWords(source)).toBe(8);
  });

  it("treats literal code as code, not as comments or prose", () => {
    // \verb|a%| is one item, and the percent sign in it starts no comment.
    expect(countLatexWords("\\verb|a%| tail words")).toBe(3);
    expect(
      countLatexWords(
        "Before.\n\\begin{lstlisting}[language=Python]\nx = 1 % not a comment\n\\end{lstlisting}\nAfter.",
      ),
    ).toBe(2);
    expect(countLatexWords("Price \\$5 and $x = \\$ + 1$ done")).toBe(4);
  });
});
