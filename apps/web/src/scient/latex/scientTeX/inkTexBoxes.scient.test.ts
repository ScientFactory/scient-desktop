import { createScientexSession } from "@scientfactory/scientex";
import { parseLine } from "@scientfactory/scientex/compiler/inkParse";
import { latexDocumentMathSetup } from "@scientfactory/scientex/latexDocumentMacros";
import { expect, it } from "vite-plus/test";
import type { InkNode } from "./view";

const raw = String.raw;

/** What a formula prints, with the boxes, glue and spacing that place its parts. */
function print(node: InkNode): string {
  switch (node.kind) {
    case "run":
      return node.text ? `"${node.text.replace(/\s/gu, "")}"` : "";
    case "symbol": {
      if (node.chip) return "<chip>";
      if (!node.space) return node.text;
      const { width, unit, text } = node.space;
      return width ? `<${Number(width.toFixed(3))}${text ? "text " : ""}${unit}>` : "";
    }
    case "row": {
      const body = node.items.map(print).join("");
      const { raise, lap, mathClass } = node;
      const place = raise ? `raise ${Number(raise.width.toFixed(3))}${raise.unit}` : lap;
      // A box keeps the text size only where a formula, and not text, contains it.
      const name = (node.mathStyle === "text" ? "text " : "") + (place ?? "");
      return [name.trim(), mathClass, node.presentation].reduce<string>(
        (inner, wrapper) => (wrapper ? `${wrapper}(${inner})` : inner),
        body,
      );
    }
    case "frac":
      return `frac(${print(node.top)})(${print(node.bottom)})`;
    case "script":
      return (
        `[${print(node.base)}]` +
        (node.sub ? `_(${print(node.sub)})` : "") +
        (node.sup ? `^(${print(node.sup)})` : "")
      );
    default:
      return `<${node.kind}>`;
  }
}

function math(formula: string, preamble = "") {
  const { macros } = latexDocumentMathSetup(
    `\\documentclass{article}\n${preamble}\n\\begin{document}\n\\end{document}`,
  );
  const tree = parseLine(`\\(${formula}\\)`, macros);
  if (tree.kind !== "row") throw new Error("Expected a row");
  return tree.items.every((item) => item.kind === "run" && !item.math)
    ? "unread"
    : tree.items.map(print).join("");
}

const deeq = raw`\newcommand{\deeq}{\mathbin{\hbox{$=$ \lower 1.7pt\rlap{\hskip -8.5pt .}}}}`;

it.each([
  [deeq, raw`A\deeq B`, `"A"binary(text(=\u00a0raise -1.7pt(right(<-8.5pt>.))))"B"`],
  // Four ways in which papers build the same relation.
  [
    raw`\def\lsim{\mathrel{\rlap{\lower4pt\hbox{\hskip1pt$\sim$}}\raise1pt\hbox{$<$}}}`,
    raw`x\lsim y`,
    `"x"relation(text right(raise -4pt(<1pt>∼))text raise 1pt(<))"y"`,
  ],
  [
    raw`\def\la{\mathrel{\hbox{\rlap{\hbox{\lower4pt\hbox{$\sim$}}}{\raise2pt\hbox{$<$}}}}}`,
    raw`x\la y`,
    `"x"relation(text(right(raise -4pt(∼))raise 2pt(<)))"y"`,
  ],
  [
    raw`\def\gsim{{~\raise.15em\hbox{$>$}\kern-.85em \lower.35em\hbox{$\sim$}~}}`,
    raw`x\gsim y`,
    `"x"<0.333em>text raise 0.15em(>)<-0.85text em>text raise -0.35em(∼)<0.333em>"y"`,
  ],
  [
    raw`\def\spose#1{\hbox to 0pt{#1\hss}}` +
      raw`\def\lt{\mathrel{\spose{\lower 3pt\hbox{$\sim$}} \raise 2.0pt\hbox{$<$}}}`,
    raw`x\lt y`,
    `"x"relation(text right(raise -3pt(∼))text raise 2pt(<))"y"`,
  ],
  ["", raw`\rlap/D`, `text right("/")"D"`],
  ["", raw`D\llap{/}`, `"D"text left("/")`],
  ["", raw`a\hbox to 0pt{\hss o\hss}b`, `"a"text center("o")"b"`],
  ["", raw`a\raisebox{-.4ex}{$y$}`, `"a"text raise -0.4ex("y")`],
  ["", raw`\sum_{\mathclap{i<n}}x`, `[∑]_(center("i<n"))"x"`],
])("places the boxes of %s in %s", (preamble, source, expected) => {
  expect(math(source, preamble)).toBe(expected);
});

it.each([
  [raw`a\hskip18mm b`, `"a"<51.215pt>"b"`],
  [raw`a\hskip-.5inb`, `"a"<-36.135pt>"b"`],
  [raw`a\kern- .5emb`, `"a"<-0.5text em>"b"`],
  [raw`a\mkern9mub`, `"a"<0.5em>"b"`],
  [raw`a\hspace{65536sp plus 2pt minus 1pt}b`, `"a"<1pt>"b"`],
  [raw`a\mskip 3mu plus 1pt b`, "unread"],
  [raw`a\hskip 2em plus 1mu b`, "unread"],
  // Finite stretch leaves a natural width. Math units belong to \mskip alone.
  [raw`a\hskip 1em plus 2pt minus.5pt b`, `"a"<1text em>"b"`],
  [raw`a\mskip 9mu plus 1mu b`, `"a"<0.5em>"b"`],
  [raw`a\hskip 0pt plus 1fil b`, `"a""b"`],
  [raw`a\hskip 1,5pt plus 2filll minus .5em b`, `"a"<1.5pt>"b"`],
  [raw`a\hspace*{- 1truecm}b`, `"a"<-28.453pt>"b"`],
  [raw`a\hspace{1000 pt minus 1fil}b`, `"a"<1000pt>"b"`],
  [raw`a\mskip 9mu plus 1fill b`, `"a"<0.5em>"b"`],
  [raw`a\mspace{-\thinmuskip}b`, `"a"<-0.167em>"b"`],
  [raw`a\hskip 12pt plus \unknown b`, "unread"],
  [raw`a\hskip 2\em b`, "unread"],
  [raw`a\hskip 2fil b`, "unread"],
  [raw`a\kern 7\unknown b`, "unread"],
  [raw`a\hskip 3mu b`, "unread"],
  [raw`a\mskip 1em b`, "unread"],
  [raw`a\hskip\parindent b`, "unread"],
])("gives the glue in %s its natural width", (source, expected) => {
  expect(math(source)).toBe(expected);
});

it.each([
  // These depend on the size of the box, or on a box this reader cannot set.
  raw`a\raisebox{.5\height}{b}`,
  raw`a\raisebox{1pt}[0pt][0pt]{b}`,
  raw`a\raise1pt b`,
  raw`a\raise1pt\vbox{b}`,
  raw`a\hbox to 2cm{b}`,
  raw`a\hbox to 0pt{b}`,
  raw`a\hbox to 0pt{b\hss c}`,
])("leaves %s unread", (source) => {
  expect(math(source)).toBe("unread");
});

it("follows a project definition of a box command, and draws no command it cannot read", () => {
  const source = raw`\raise1pt\rlap{x}y`;
  expect(math(source)).toBe(`text raise 1pt(right("x"))"y"`);
  expect(math(raw`\rlap{x}y`, raw`\renewcommand{\rlap}[1]{\mathbf{#1}}`)).toBe(`vector("x")"y"`);
  expect(math(source, raw`\renewcommand{\rlap}[1]{\mathbf{#1}}`)).toBe("unread");
  expect(math(source, raw`\def\raise{\ifmmode x\fi}`)).toBe("unread");
});

const vec = (command: string) =>
  raw`\DeclareRobustCommand*{${command}}[1]{\ensuremath{\mathchoice` +
  ["display", "text", "script", "scriptscript"]
    .map((style) => `{\\mbox{\\boldmath$\\${style}style#1$}}`)
    .join("\n ") +
  "}}";

it("reads a mathchoice only when it is one expression in the current style", () => {
  expect(math(raw`\frac{\vec{x}}{2}`, vec(raw`\vec`))).toBe(`frac(vector("x"))("2")`);
  expect(math(raw`\vec x_i`, vec(raw`\vec`))).toBe(`[vector("x")]_("i")`);
  for (const branches of [
    raw`{\frac{d#1}{dt}}{d#1/dt}{d#1/dt}{d#1/dt}`,
    // A box is not set in the current style, so here the named style is the only one.
    raw`{\rlap{$\displaystyle#1$}}{\rlap{$\textstyle#1$}}{\rlap{$\scriptstyle#1$}}{\rlap{$\scriptscriptstyle#1$}}`,
    raw`{\displaystyle#1}{\displaystyle#1}{\displaystyle#1}{\displaystyle#1}`,
    raw`{#1}{#1}{#1}`,
  ])
    expect(math(raw`\pick{x}+1`, raw`\newcommand{\pick}[1]{\mathchoice${branches}}`)).toBe(
      "unread",
    );
});

function open(body: string, preamble = "") {
  const source = `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}`;
  const session = createScientexSession(source);
  const { paper } = session;
  const at = (text: string) => {
    const field = paper.block(0).fields.findIndex((item) => item.text === text);
    if (field < 0) throw new Error(`No field ${text}`);
    return field;
  };
  const type = (text: string, next: string) =>
    paper.replace(paper.revision, { block: 0, field: at(text), caret: next.length }, next);
  return { source, session, paper, at, type };
}

it("measures spacing against the document and keeps custom lengths with the formula", () => {
  for (const [length, width] of [
    [raw`.5\textwidth`, "172.5"],
    [raw`0.1\linewidth`, "34.5"],
    [raw`2\baselineskip`, "24"],
    [raw`\fill`, ""],
    [raw`\mylength`, ""],
    [raw`\dimexpr3em+2pt\relax`, ""],
  ] as const) {
    const { source, session, paper, type } = open(
      raw`\begin{equation}a\hspace{${length}}b\end{equation}`,
    );
    const block = paper.block(0);
    expect(block.protectedBlock, length).toBeUndefined();
    expect(print(block.tree!), length).toEqual(`"a"${width ? `<${width}pt>` : ""}"b"`);
    expect(type("b", "bc")).toBe(true);
    expect(session.source()).toBe(source.replace("}b", "}bc"));
    expect(paper.history(false)).toBe(true);
    expect(session.source()).toBe(source);
  }
});

it("keeps text scripts editable inside math and inside its text boxes", () => {
  for (const body of [
    raw`\begin{equation}v\textsubscript{rel}^2\end{equation}`,
    raw`Let $v\textsuperscript{rel}+1$ hold.`,
    raw`\[\text{Rate\textsubscript{rel}}\]`,
    raw`\[\text{A\textsuperscript{rel} test}\]`,
  ]) {
    const { source, session, paper, type } = open(body);
    expect(type("rel", "relative"), body).toBe(true);
    const next = body.replace("{rel}", "{relative}");
    expect(session.source()).toBe(source.replace(body, next));
    expect(paper.block(0)).toEqual(open(next).paper.block(0));
    expect(paper.history(false)).toBe(true);
    expect(session.source()).toBe(source);
  }
});

it("keeps short rules and medium-size formulas editable in documents that define them", () => {
  for (const [pkg, before, after] of [
    [
      "ushort",
      raw`\ushort x+\ushortw{a}+\ushortd{b}+\ushortdw{c}`,
      raw`\ushort {xy}+\ushortw{a}+\ushortd{b}+\ushortdw{c}`,
    ],
    [
      "nccmath",
      raw`\medmath{\begin{split}&x\\&=b\end{split}}`,
      raw`\medmath{\begin{split}&xy\\&=b\end{split}}`,
    ],
    ["nccmath", raw`\mfrac{x}{b}+\medop{\sum}_{i}`, raw`\mfrac{xy}{b}+\medop{\sum}_{i}`],
  ] as const) {
    const equation = (value: string) => raw`\begin{equation}${value}\end{equation}`;
    const preamble = raw`\usepackage{${pkg}}`;
    const { source, session, paper, type } = open(equation(before), preamble);
    expect(open(equation(before)).paper.block(0).protectedBlock, before).toBeTruthy();
    expect(type("x", "xy"), before).toBe(true);
    expect(session.source()).toBe(source.replace(before, after));
    expect(paper.block(0)).toEqual(open(equation(after), preamble).paper.block(0));
    expect(paper.history(false)).toBe(true);
    expect(session.source()).toBe(source);
  }
  expect(math(raw`\ushort{x}`, raw`\usepackage{ushort}\renewcommand{\ushort}[1]{\sqrt{#1}}`)).toBe(
    "<root>",
  );
});

it("uses the same document dimensions inside a macro and in the formula", () => {
  const { paper } = open(
    raw`Let $a\gap b\hspace{.5\textwidth}c$ hold.`,
    raw`\newcommand{\gap}{\hspace{.5\textwidth}}`,
  );
  expect(print(paper.block(0).tree!)).toContain(`"a"<172.5pt>"b"<172.5pt>"c"`);
});

it("edits the text of a box and the argument of a mathchoice, and restores the source", () => {
  const body = raw`Let $\vec{p}+a\raise .5ex\hbox{$q$}\rlap/s$ hold.`;
  const { source, session, paper, type } = open(body, vec(raw`\vec`));
  expect(paper.block(0).protectedBlock).toBeUndefined();
  expect(type("p", "pr")).toBe(true);
  expect(type("q", "qr")).toBe(true);
  // One character without braces needs them once it is two.
  expect(type("/", "//")).toBe(true);
  expect(session.source()).toBe(
    source
      .replace(raw`\vec{p}`, raw`\vec{pr}`)
      .replace("$q$", "$qr$")
      .replace(raw`\rlap/`, raw`\rlap{//}`),
  );
  for (let step = 0; step < 3; step++) expect(paper.history(false)).toBe(true);
  expect(session.source()).toBe(source);
});

it("copies a box whole, and never half of its command", () => {
  const { paper, at } = open(raw`\[x\raise1pt\hbox{$q$}z\]`);
  const copy = (from: [string, number], to: [string, number]) =>
    paper.clipboard!(
      paper.revision,
      { block: 0, field: at(from[0]), caret: from[1] },
      { block: 0, field: at(to[0]), caret: to[1] },
    );
  expect(copy(["x", 0], ["z", 1])?.markup).toContain(raw`x\raise1pt\hbox{$q$}z`);
  expect(copy(["q", 0], ["z", 1])?.markup).toBe(raw`\raise1pt\hbox{$q$}z`);
});

it("keeps a picture in a raised box as one protected object in editable text", () => {
  const { paper } = open(raw`Use $a+\raisebox{-2pt}{\includegraphics{loop}}+b$ here.`);
  const block = paper.block(0);
  expect(block.protectedBlock).toBeUndefined();
  expect(block.fields.map((field) => field.text)).toContain("Use ");
  expect(block.fields.map((field) => field.text)).toContain(" here.");
  expect(block.fields.map((field) => field.text).join("")).not.toContain("loop");
});
