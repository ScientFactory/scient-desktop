import { historyFixture } from "../inkMultiOwnerFixture";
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

it.each([
  ["Text.\\label{old}", "Text.\\label{new}"],
  ["\\[x\\label{old}\\]", "\\[x\\label{new}\\]"],
])("agrees with a fresh reading after replacing %s", (from, to) => {
  const source = [
    "\\documentclass{article}",
    "\\begin{document}",
    "\\section{First}",
    from,
    "\\section{Next}\\label{next}",
    "\\begin{equation}z\\label{z}\\end{equation}",
    "See \\ref{next}, \\ref{z}, \\ref{old}, \\ref{new}.",
    "\\end{document}",
  ].join("\n\n");
  using f = historyFixture(source);
  const { session } = f;
  const { paper } = session;
  const check = (expected: string) => {
    expect(f.root.getSnapshot().draftSource).toBe(expected);
    using reopened = historyFixture(expected);
    const fresh = reopened.session.paper;
    expect(paper.length).toBe(fresh.length);
    expect(session.labels()).toEqual(reopened.session.labels());
    for (let j = 2; j < paper.length; j++) expect(paper.block(j).tree).toEqual(fresh.block(j).tree);
  };
  expect(session.editBlockSource(1, to, session.current())).toBe(true);
  check(source.replace(from, to));
  expect(paper.history(false)).toBe(true);
  check(source);
  expect(paper.history(true)).toBe(true);
  check(source.replace(from, to));
});

it("retains the document reading while typing beside nested formatting macros", () => {
  const source = [
    "\\documentclass{article}",
    "\\newcommand{\\en}[1]{\\innerword{#1}}",
    "\\newcommand{\\innerword}[1]{\\textit{#1}}",
    "\\begin{document}",
    "פסקה עם \\en{term} ו-$x$ ומילים.",
    "\\section{After}\\label{after}",
    "\\end{document}",
  ].join("\n\n");
  using f = historyFixture(source);
  const { session } = f;
  const { paper } = session;
  // A recount creates a new label list even if every printed number agrees.
  const labels = session.labels();
  expect(labels.length).toBe(1);
  const text = "א" + paper.block(0).fields[0]!.text;
  expect(paper.replace(paper.revision, { block: 0, field: 0, caret: 1 }, text)).toBe(true);
  expect(f.root.getSnapshot().draftSource).toBe(source.replace("פסקה", "אפסקה"));
  expect(session.labels()).toBe(labels);
  expect(paper.history(false)).toBe(true);
  expect(session.labels()).toBe(labels);
});
