import { createScientexSession, type InkNode } from "@scientfactory/scientex";
import { expect, it } from "vite-plus/test";
import { latexDocumentMathSetup } from "../latexDocumentMacros";

const raw = String.raw;
const unicodeMath = raw`\usepackage{unicode-math}`;
const bm = raw`\usepackage{amsmath,bm}`;

it("bounds the definitions inspected when capturing a bold name", () => {
  let preamble = bm + raw`\def\A{x}`;
  for (let i = 1; i < 100; i++) {
    const previous = "A".repeat(i);
    preamble += `\\def\\${previous}A{\\${previous}}`;
  }
  const { macros } = latexDocumentMathSetup(
    preamble + `\\bmdefine\\Deep{\\${"A".repeat(100)}}\\bmdefine\\Short{\\A}`,
  );
  expect(macros.Short?.def).toBe(raw`\bm{\A}`);
  expect(macros.Deep).toBeUndefined();
});

function open(preamble: string, body: string) {
  const source = `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}`;
  const session = createScientexSession(source);
  return { source, session, block: session.paper.block(0) };
}

/** What a formula prints. Editable text is in quotes. */
function print(node: InkNode | null): string {
  if (!node) return "source";
  switch (node.kind) {
    case "run":
      return node.text.trim() && `"${node.text.replace(/\s/gu, "")}"`;
    case "symbol":
      return node.chip ? "<chip>" : node.text;
    case "row": {
      const body = node.items.map(print).join("");
      const face = node.alphabet ?? node.presentation;
      return face ? `${face}(${body})` : body;
    }
    case "script":
      return (
        print(node.base) +
        (node.sub ? `_(${print(node.sub)})` : "") +
        (node.sup ? `^(${print(node.sup)})` : "")
      );
    default:
      return `<${node.kind}>`;
  }
}
const display = (preamble: string, formula: string) =>
  print(open(preamble, `\\[${formula}\\]`).block.tree);

it.each([
  // A script outside the argument keeps the ordinary face, as the printed formula does.
  [raw`\symbfit{r}_{1}^{N}`, `bfit("r")_("1")^("N")`],
  [raw`\symbfit r^2`, `bfit("r")^("2")`],
  [raw`\symbfit{x_1+\alpha}`, `bfit("x"_("1")"+"α)`],
  [raw`\symbf{\alpha}\symbfup{\alpha}`, `bf(α)bfup(α)`],
  [raw`\symsfit{T}\symbfsfup{1}\symtt{x}\symup{e}`, `sfit("T")bfsf("1")tt("x")up("e")`],
  [raw`\mathbfcal{A}\symbffrak{g}`, `bfcal("A")bffrak("g")`],
  [raw`\symbb{R}^{d}\symfrak{g}`, `bb("R")^("d")fraktur("g")`],
  [raw`\symscr{S}\symcal{L}`, `script("S")calligraphic("L")`],
  [raw`\symbb{1}_{A}+\symbb k\symbbit{d}x`, `bb("1")_("A")"+"bb("k")bbit("d")"x"`],
])("draws %s with its alphabet", (formula, expected) => {
  expect(display(unicodeMath, formula)).toBe(expected);
});

it.each([
  ["", `bf("x0")`, `sf("x")`, `bfsf("x")`],
  ["[bold-style=ISO]", `bfup(bfit("x0"))`, `sf("x")`, `bfsf("x")`],
  ["[math-style=ISO]", `bfup(bfit("x0"))`, `sf(sfit("x"))`, `bfsf(bfsfit("x"))`],
  ["[math-style=ISO,bold-style=TeX]", `bf("x0")`, `sf(sfit("x"))`, `bfsf(bfsfit("x"))`],
  ["[math-style=french]", `bfup("x0")`, `sf("x")`, `bfsf("x")`],
  ["[math-style=literal]", "source", "source", "source"],
])("slants letters as unicode-math%s does", (options, bold, sans, boldSans) => {
  const preamble = raw`\usepackage${options}{unicode-math}`;
  expect(display(preamble, raw`\symbf{x0}`)).toBe(bold);
  expect(display(preamble, raw`\symsf{x}`)).toBe(sans);
  expect(display(preamble, raw`\symbfsf{x}`)).toBe(boldSans);
});

it("follows a later \\unimathsetup, and a document's own definition of a name", () => {
  const later = raw`\unimathsetup{bold-style=ISO}`;
  expect(display(unicodeMath + later, raw`\symbf{x}`)).toBe(`bfup(bfit("x"))`);
  expect(display(unicodeMath + `% ${later}\n`, raw`\symbf{x}`)).toBe(`bf("x")`);
  const own = raw`\newcommand{\symbf}[1]{\mathbf{#1}}`;
  expect(display(own, raw`\symbf{x}`)).toBe(`vector("x")`);
  const kept = raw`\providecommand{\symbfit}[1]{#1}`;
  expect(display(kept, raw`\symbfit{x}`)).toBe(`"x"`);
  expect(display(unicodeMath + kept, raw`\symbfit{x}`)).toBe(`bfit("x")`);
});

it("reads the options of a class, and those set for a package that another one loads", () => {
  const source = raw`\documentclass[math-style=ISO]{article}\usepackage{unicode-math}
\begin{document}
\[\symbf{x}\]
\end{document}`;
  expect(print(createScientexSession(source).paper.block(0).tree)).toBe(`bfup(bfit("x"))`);
  const indirect = raw`\usepackage{fontsetup}\unimathsetup{bold-style=ISO}`;
  expect(display(indirect, raw`\symbf{x}`)).toBe(`bfup(bfit("x"))`);
});

it.each([
  [raw`\bmdefine\Bx{ x}`, raw`\Bx^2`, raw`\bm{ x}`],
  [raw`\bmdefine{\Bx}{\Delta}`, raw`\Bx_i`, raw`\bm{\Delta}`],
  [raw`\bmdefine\Bx\alpha`, raw`\Bx`, raw`\bm{\alpha}`],
  [raw`\bmdefine\Bx{{\mathcal A}}`, raw`\Bx`, raw`\bm{{\mathcal A}}`],
  [raw`\DeclareBoldMathCommand[bold]{\Bx}{1}`, raw`\Bx`, raw`\bm{1}`],
  // The declaration replaces an earlier command without an error.
  [raw`\newcommand{\Bx}{y}\bmdefine\Bx{x}`, raw`\Bx`, raw`\bm{x}`],
  [raw`\newcommand{\vx}{x}\bmdefine\Bx{\vx}`, raw`\Bx`, raw`\bm{x}`],
])("draws a name declared by %s", (declaration, call, meaning) => {
  const written = bm + raw`\newcommand{\Bx}{${meaning}}`;
  expect(display(bm + declaration, call)).toBe(display(written, call));
  expect(display(bm + declaration, call)).toMatch(/^vector/u);
});

it.each([
  // The name keeps the old meaning, which the redefined command no longer tells.
  bm + raw`\bmdefine\Bx{\phi}\renewcommand{\phi}{\varphi}`,
  bm + raw`\newcommand{\vx}{x}\bmdefine\Bx{\vx}\renewcommand{\vx}{y}`,
  bm + raw`\bmdefine\Bx{\phi}\let\By\Bx\let\Bx\By\renewcommand{\phi}{\varphi}`,
  bm + raw`\newcommand{\a}{x}\newcommand{\vx}{\a}\bmdefine\Bx{\vx}\renewcommand{\a}{y}`,
  bm + raw`\renewcommand{\bm}[1]{#1}\bmdefine\Bx{x}`,
  bm + raw`\newif\ifa\ifa\bmdefine\Bx{x}\fi`,
  bm + raw`\newcommand{\Bx}{y}\DeclareBoldMathCommand[heavy]{\Bx}{x}`,
  raw`\newcommand{\Bx}{y}\bmdefine\Bx{x}`,
])("keeps the source of a bold name it cannot tell: %s", (preamble) => {
  expect(display(preamble, raw`\Bx`)).toBe("source");
});

it("does not draw a bold name the body declares again", () => {
  const { block } = open(bm + raw`\bmdefine\Bx{x}`, raw`\[\Bx\]` + "\n\n" + raw`\bmdefine\Bx{y}`);
  expect(print(block.tree)).toBe("source");
});

it.each([
  raw`Let $\symbfit{abc}_{1}^{N}$ hold.`,
  raw`\[\symbfit{abc}_{1}^{N}\]`,
  raw`\begin{align}u&=\symbfit{abc}\\v&=\symbb{1}\end{align}`,
])("edits the argument in %s and restores the exact source", (body) => {
  const { source, session, block } = open(unicodeMath, body);
  const { paper } = session;
  const field = block.fields.findIndex(({ text }) => text === "abc");
  expect(paper.replace(paper.revision, { block: 0, field, caret: 2 }, "abxc")).toBe(true);
  expect(session.source()).toBe(source.replace("abc", "abxc"));
  expect(paper.block(0).fields[field]!.text).toBe("abxc");
  expect(paper.history(false)).toBe(true);
  expect(session.source()).toBe(source);
});

it("keeps double-struck letters and digits editable with source offsets", () => {
  const { source, session } = open(unicodeMath, raw`\[\symbb{R}_{A}\]`);
  const { paper } = session;
  const point = { block: 0, field: 0, caret: 2 };
  expect(paper.replace(paper.revision, point, "k1")).toBe(true);
  expect(session.source()).toBe(source.replace("{R}", "{k1}"));
  expect(paper.history(false)).toBe(true);
  expect(session.source()).toBe(source);
  expect(display(unicodeMath, raw`\symbb{R_1}`)).toBe(`bb("R"_("1"))`);
  expect(display(raw`\newcommand{\symbb}[1]{\mathbf{#1}}`, raw`\symbb{x}`)).toBe(`vector("x")`);
});

it("edits beside a declared bold name without touching its call", () => {
  const { source, session, block } = open(bm + raw`\bmdefine\Bx{ x}`, raw`\[\Bx^{n}+y\]`);
  const { paper } = session;
  const field = block.fields.findIndex(({ text }) => text === "n");
  expect(paper.replace(paper.revision, { block: 0, field, caret: 2 }, "nk")).toBe(true);
  expect(session.source()).toBe(source.replace("{n}", "{nk}"));
  // The bold letter belongs to the declaration, so no field offers it.
  expect(block.fields.some(({ text }) => text.includes("x"))).toBe(false);
});
