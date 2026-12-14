import { describe, expect, it } from "vite-plus/test";
import { latexLabelInventory, latexRepeatedLabels, latexRepeatsLabel } from "./latexLabelAuthoring";

const document = (body: string) =>
  `\\documentclass{article}\n\\usepackage{listings}\n\\begin{document}\n${body}\n\\end{document}\n`;

describe("the label inventory", () => {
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

  it("sees a new key as no repeat, and an unfollowed input as incomplete", () => {
    const before = document(String.raw`\input{chapters/missing}\section{A}\label{s}`);
    expect(
      latexRepeatsLabel(before, before.replace("\\end{document}", "\\label{t}\n\\end{document}")),
    ).toBe(false);
    expect(latexLabelInventory(before).unfollowed).toBe(true);
    expect(latexLabelInventory(document(String.raw`\label{s}`)).unfollowed).toBe(false);
  });
});
