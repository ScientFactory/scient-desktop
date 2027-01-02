import { describe, expect, it } from "vite-plus/test";
import {
  latexLabelInventory,
  latexRepeatedLabels,
  latexRepeatsLabel,
  renameLatexLabel,
} from "./latexLabelAuthoring";

const document = (body: string) =>
  `\\documentclass{article}\n\\usepackage{listings}\n\\begin{document}\n${body}\n\\end{document}\n`;

describe("the label inventory", () => {
  it("renames a grouped key as one argument in references and mathtools lists", () => {
    const source = document(String.raw`\label{pair{a,b}}\refeq{pair{a,b}}\noeqref{c, pair{a,b},d}`);
    expect(latexLabelInventory(source).targets[0]?.uses).toBe(2);
    expect(renameLatexLabel(source, "pair{a,b}", "both")).toMatchObject({
      source: source.replaceAll("pair{a,b}", "both"),
    });
  });
  it.each([
    [String.raw`\label{s}`],
    [String.raw`\label[section]{s}`],
    [String.raw`\label [section]{s}`],
    ["\\label% the type\n  [section]{s}"],
    ["\\label{s% the key\n  }"],
    [String.raw`\lstinputlisting[caption=Code,label=s]{code.py}`],
    ["\\begin{lstlisting}[label=s]\nx = 1\n\\end{lstlisting}"],
  ])("reads %j as defining s", (defining) => {
    const source = document(`\\section{A}\\label{s}\n\n${defining}`);
    expect(latexRepeatedLabels(source)).toEqual(["s"]);
    expect(latexRepeatsLabel(document(String.raw`\section{A}\label{s}`), source)).toBe(true);
  });

  it("sees a new key as no repeat and lists a reference whose label is missing", () => {
    const before = document(String.raw`\input{chapters/missing}\section{A}\label{s}`);
    expect(
      latexRepeatsLabel(before, before.replace("\\end{document}", "\\label{t}\n\\end{document}")),
    ).toBe(false);
    const cited = before.replace("\\end{document}", "\\ref{s}\\ref{missing}\n\\end{document}");
    expect(latexLabelInventory(cited).unresolved).toContain("missing");
    expect(latexLabelInventory(cited).unresolved).not.toContain("s");
  });
});
