import { createScientexSession } from "@scientfactory/scientex";
import { expect, it } from "vite-plus/test";

it.each([
  [1, "heading1"],
  [0, "heading1Unnumbered"],
  [2, "heading2"],
] as const)("refreshes every label after changing block %i to %s", (block, action) => {
  const source = [
    "\\documentclass{article}",
    "\\usepackage{hyperref,cleveref}",
    "\\newcommand{\\secref}[1]{Section~\\ref{#1}}",
    "\\begin{document}",
    "\\section{A}\\label{a}",
    "Between.",
    "\\section{B}\\label{b}",
    ...["ref", "cref", "autoref", "Cref", "secref"].map((name) => "See \\" + name + "{b}."),
    "See \\cref{a,b,missing}.",
    "See $x_{\\ref{b}}$.",
    "See \\secref{a}.",
    "\\end{document}",
  ].join("\n\n");
  const session = createScientexSession(source);
  const { paper } = session;
  const sameTarget = paper.block(paper.length - 1);
  const check = () => {
    const fresh = createScientexSession(session.source()).paper;
    expect(paper.length).toBe(fresh.length);
    for (let i = 3; i < fresh.length; i++) expect(paper.block(i).tree).toEqual(fresh.block(i).tree);
    // Inserting a heading after A does not change the last paragraph's only dependency.
    if (block === 1) expect(paper.block(paper.length - 1)).toBe(sameTarget);
  };
  expect(paper.transform!(paper.revision, { block, field: 0, caret: 0 }, 0, action)).toBe(true);
  check();
  expect(paper.history(false)).toBe(true);
  expect(session.source()).toBe(source);
  check();
  expect(paper.history(true)).toBe(true);
  check();
});
