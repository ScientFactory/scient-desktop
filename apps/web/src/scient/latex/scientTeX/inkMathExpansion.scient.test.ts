import { createScientexSession } from "@scientfactory/scientex";
import { parseLine } from "@scientfactory/scientex/compiler/inkParse";
import { latexDocumentMathSetup } from "@scientfactory/scientex/latexDocumentMacros";
import { visualSetup } from "@scientfactory/scientex/compiler/setup";
import {
  expandMathMacro,
  withBodyMathNames,
} from "@scientfactory/scientex/compiler/inkMathExpansion";
import { expect, it } from "vite-plus/test";
import type { InkNode } from "./view";

const raw = String.raw;

function setup(preamble: string) {
  return latexDocumentMathSetup(
    `\\documentclass{article}\n${preamble}\n\\begin{document}\n\\end{document}`,
  );
}

/** What a formula prints, with its structure. Editable text is in quotes. */
function print(node: InkNode): string {
  switch (node.kind) {
    case "run":
      return node.text ? `"${node.text.replace(/\s/gu, "")}"` : "";
    case "symbol":
      return node.chip ? "<chip>" : node.space ? " " : node.text;
    case "row": {
      const body = node.items.map(print).join("");
      const face = node.presentation ?? node.mathGroup;
      const accent = node.annotation ? `,${print(node.annotation)}` : "";
      return face ? `${face}(${body}${accent})` : body;
    }
    case "frac":
      return `${node.binom ? "binom" : "frac"}(${print(node.top)})(${print(node.bottom)})`;
    case "root":
      return `root(${print(node.body)})`;
    case "script":
      return (
        `[${print(node.base)}]` +
        (node.sub ? `_${node.placement ?? ""}(${print(node.sub)})` : "") +
        (node.sup ? `^(${print(node.sup)})` : "")
      );
    case "grid":
      return `grid(${node.rows.map((cells) => cells.map(print).join(" & ")).join(" ; ")})`;
    case "block":
      return "<block>";
  }
}

function math(source: string, preamble = "") {
  const tree = parseLine(source, setup(preamble));
  if (tree.kind !== "row") throw new Error("Expected a row");
  // An unread formula stays one literal run with its delimiters.
  return tree.items.every((item) => item.kind === "run" && !item.math)
    ? "unread"
    : tree.items.map(print).join("");
}

it.each([
  // Arguments are tokens: a script or radical in the definition takes only the nearest one.
  [raw`\newcommand{\sq}[1]{#1^2}`, raw`$\sq{a+b}$`, `"a+"["b"]^(2)`],
  [raw`\newcommand{\sq}[1]{{#1}^2}`, raw`$\sq{a+b}$`, `["a+b"]^(2)`],
  [raw`\newcommand{\rt}[1]{\sqrt#1}`, raw`$\rt{ab}$`, `root("a")"b"`],
  // A letter after a control word never joins its name.
  [raw`\newcommand{\av}[1]{\alpha#1\beta}`, raw`$\av{x}$`, `α"x"β`],
  [raw`\newcommand{\av}[1]{#1x}`, raw`$\av\alpha$`, `αx`],
  [raw`\newcommand{\half}[2]{\frac{#2}{2}+#1}`, raw`$\half{x}{y}$`, `frac("y")(2)+"x"`],
  // Definitions may call one another, and wrap several parameters.
  [
    raw`\newcommand{\vv}[1]{\mathbf{#1}}\newcommand{\ip}[2]{\langle\vv{#1},\vv{#2}\rangle}`,
    raw`$\ip{u}{v}$`,
    `⟨vector("u"),vector("v")⟩`,
  ],
  [raw`\newcommand{\Lag}{\ensuremath{\mathcal{L}}\xspace}`, raw`$\Lag$`, `calligraphic(L)`],
  // Drawn outside an editable run, a typed hyphen must already be a minus sign.
  [raw`\newcommand{\inv}{^{-1}}`, raw`$x\inv$`, `"x"[]^(\u22121)`],
  [raw`\def\l{\left}\def\r{\right}`, raw`$\l(\frac{x}{y}\r)^2$`, `["("frac("x")("y")")"]^("2")`],
  [raw`\newcommand{\bs}{\boldsymbol}`, raw`$\bs{x}+\bs y$`, `vector("x")"+"vector("y")`],
])("expands %s in %s as TeX reads it", (preamble, source, expected) => {
  expect(math(source, preamble)).toBe(expected);
});

it("lets a project definition replace a built-in command, and refuses one it cannot read", () => {
  expect(math(raw`$\vec{x}$`)).toBe(`accent("x")`);
  expect(math(raw`$\vec{x}$`, raw`\renewcommand{\vec}[1]{\mathbf{#1}}`)).toBe(`vector("x")`);
  expect(math(raw`$\phi$`, raw`\renewcommand{\phi}{\varphi}`)).toBe("φ");
  expect(math(raw`$\phi$`, raw`\renewcommand{\phi}{\ifmmode\varphi\else x\fi}`)).toBe("unread");
});

it("copies a symbol with let only while its meaning is known", () => {
  expect(math(raw`$\eps$`, raw`\let\eps\varepsilon`)).toBe("ε");
  const swapped = raw`\let\old\phi\let\older\old\renewcommand{\phi}{\varphi}`;
  expect(math(raw`$\phi$`, swapped)).toBe("φ");
  expect(math(raw`$\old$`, swapped)).toBe("unread");
  expect(math(raw`$\older$`, swapped)).toBe("unread");
});

it("sets the limits of a starred operator and joins its words into one name", () => {
  const preamble = raw`\DeclareMathOperator*{\argmax}{arg\,max}\DeclareMathOperator{\Tr}{Tr}`;
  expect(math(raw`$\argmax_x f$`, preamble)).toBe(`[arg\u2009max]_auto("x")"f"`);
  expect(math(raw`$\Tr_x f$`, preamble)).toBe(`[Tr]_("x")"f"`);
});

it.each([
  [raw`$1+{a+b \over c}$`, `"1+"frac("a+b")("c")`],
  [raw`$\left(a \over b\right)x$`, `"("frac("a")("b")")""x"`],
  [raw`$a+b \over c$`, `frac("a+b")("c")`],
  [raw`\({n \choose k}\)`, `binom("n")("k")`],
  // The font declaration ends with the numerator.
  [raw`\({\rm d \over x}\)`, `frac(roman("d"))("x")`],
  [
    raw`$\begin{matrix}a \over b & c\cr d & e\end{matrix}$`,
    `grid(frac("a")("b") & "c" ; "d" & "e")`,
  ],
  [raw`$a \over b \over c$`, "unread"],
])("reads the infix fraction in %s", (source, expected) => {
  expect(math(source)).toBe(expected);
});

it("edits the corners of a sideset in reading order and restores their exact arguments", () => {
  const source = raw`\documentclass{article}
\usepackage{amsmath}
\begin{document}
\[\sideset{_a^b}{_c^d}{\prod}_{i}^N\]
\end{document}`;
  const s = createScientexSession(source);
  const p = s.paper;
  const fields = p.block(0).fields.map((f) => f.text);
  expect(fields).toEqual(["a", "b", "c", "d", "i", "N"]);
  for (const [field, argument] of ["_a", "^b", "_c", "^d", "_{i}", "^N"].entries()) {
    expect(p.replace(p.revision, { block: 0, field, caret: 1 }, "Z")).toBe(true);
    expect(s.source()).toBe(source.replace(argument, argument.replace(fields[field]!, "Z")));
    expect(p.history(false)).toBe(true);
    expect(s.source()).toBe(source);
  }
});

it("keeps layout commands out of the printed formula", () => {
  expect(math(raw`$\text{a\,b}$`)).toBe(`roman("a" "b")`);
  expect(math(raw`$x\phantom{yz}w$`)).toBe(`"x" "w"`);
  expect(math("$$a \\\n= b\\eqno(2.1)$$")).toBe(`"a" "=b"`);
  expect(parseLine(raw`$$a\eqno(2.1)$$`, setup(""))).toMatchObject({ equationNumber: "(2.1)" });
  expect(math(raw`$\left.x\right\vert_0$`)).toBe(`["x"|]_("0")`);
});

it("reads the bra-ket commands as the loaded package defines them", () => {
  const overlap = raw`$\bra{\psi_{1}}\ket{b}$`;
  expect(math(overlap)).toBe("unread");
  expect(math(overlap, raw`\usepackage{braket}`)).toBe(`⟨[ψ]_("1")||"b"⟩`);
  // physics joins the two into one inner product.
  expect(math(overlap, raw`\usepackage{physics}`)).toBe(`⟨[ψ]_("1")|"b"⟩`);
  expect(math(raw`$\div x$`, raw`\usepackage{physics}`)).toBe("unread");
});

it.each([
  // A top-level \over takes the caller's formula too: TeX prints (a+1)/2 here.
  [raw`\newcommand{\half}{1\over2}`, raw`$a+\half$`, "unread"],
  [raw`\newcommand{\half}{1\over2}`, raw`$\half x$`, "unread"],
  [raw`\newcommand{\half}{1\over2}`, raw`$x^\half$`, "unread"],
  [raw`\newcommand{\half}{1\over2}\newcommand{\h}{\half}`, raw`$a\h$`, "unread"],
  [raw`\newcommand{\half}{1\over2}`, raw`\(a+{\half}x\)`, `"a+"frac(1)(2)"x"`],
  [raw`\newcommand{\half}{1\over2}`, raw`$\half$`, `frac(1)(2)`],
  [raw`\newcommand{\half}{{1\over2}}`, raw`$a+\half$`, `"a+"frac(1)(2)`],
  // A font declaration or a size acts on what follows the call.
  [raw`\newcommand{\B}{a\bf}`, raw`$\B x$`, "unread"],
  [raw`\newcommand{\B}{\bf x}`, raw`$\B y$`, "unread"],
  [raw`\newcommand{\B}{\bf x}`, raw`\({\B}y\)`, `vector(x)"y"`],
  [raw`\newcommand{\B}{a\big}`, raw`$\B($`, "unread"],
  [raw`\newcommand{\B}{\bf}`, raw`\({\B x}y\)`, `vector("x")"y"`],
  // A script takes one atom.
  [raw`\newcommand{\ie}{i\epsilon}`, raw`$x^\ie$`, "unread"],
  [raw`\newcommand{\ie}{i\epsilon}`, raw`$x^{\ie}$`, `["x"]^(iϵ)`],
])("keeps what %s does to %s beyond its call", (preamble, source, expected) => {
  expect(math(source, preamble)).toBe(expected);
});

it.each([
  [raw`\DeclareMathOperator*{\E}{\mathbb{E}}`, raw`\[\E_x f\]`, `[𝔼]_auto("x")"f"`],
  [raw`\newcommand{\dsum}{\displaystyle\sum}`, raw`$\dsum_i$`, `[∑]_stacked("i")`],
  [raw`\newcommand{\I}{\int\limits}`, raw`\[\I_0 x\]`, `[∫]_stacked("0")"x"`],
  ["", raw`\[\mathop{\mathbb{E}}_x\]`, `[blackboard("E")]_stacked("x")`],
  ["", raw`\[\operatorname*{argmax}_x\]`, `[roman("argmax")]_stacked("x")`],
  // Limits move beside the operator in running text and in a fraction.
  ["", raw`$\operatorname*{argmax}_x$`, `[roman("argmax")]_("x")`],
  ["", raw`\[\frac{\operatorname*{argmax}_x}{2}\]`, `frac([roman("argmax")]_("x"))("2")`],
])("places limits with %s in %s", (preamble, source, expected) => {
  expect(math(source, preamble)).toBe(expected);
});

it("draws no preamble meaning for a name the body redefines", () => {
  const source = [
    raw`\documentclass{article}\newcommand{\av}{a}\newcommand{\w}{\av c}\newcommand{\ok}{b}`,
    raw`\begin{document}\renewcommand{\av}{b}\renewcommand{\phi}{x}`,
    raw`\end{document}`,
  ].join("\n");
  const scope = withBodyMathNames(visualSetup(source), source).math;
  for (const formula of [raw`$\av$`, raw`$\w$`, raw`$\phi$`])
    expect(print(parseLine(formula, scope))).toBe(`"${formula.replace(/\s/gu, "")}"`);
  expect(print(parseLine(raw`$\ok$`, scope))).toBe("b");
  // The cached preamble setup still serves a document that redefines nothing.
  expect(visualSetup(source).math.macros.av).toBeDefined();
});

it("owns only the outer argument when a macro defines another macro", () => {
  const args = [{ from: 0, to: 3, bare: false }];
  const result = expandMathMacro(raw`#1\def\inside##1{##1\#}`, "abc", args, 128);
  expect(result?.text).toBe(raw`abc\def\inside#1{#1\#}`);
  expect(result?.segments).toEqual([{ ...args[0], start: 0, end: 3 }]);
});

it("refuses one oversized expansion by its computed length", () => {
  const source = "x".repeat(5000);
  const args = [{ from: 0, to: source.length, bare: false }];
  expect(expandMathMacro("#1".repeat(1000), source, args, 65_536)).toBeUndefined();
  expect(expandMathMacro("#1".repeat(8), source, args, 65_536)?.text).toHaveLength(40_000);
});

it("bounds an expansion that grows at every level", () => {
  const names = ["a", "b", "c", "d", "e", "f"].map((name) => `\\grow${name}`);
  const preamble = names
    .map((name, i) => `\\newcommand{${name}}[1]{${(names[i + 1] ?? "") + "{#1#1#1#1}"}}`)
    .join("");
  expect(math(`$\\growa{${"x".repeat(64)}}$`, preamble)).toBe("unread");
});

function open(body: string, preamble: string) {
  const source = `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}`;
  return { source, session: createScientexSession(source) };
}

it("keeps a bracket inside a label and groups only a lengthened bare operand", () => {
  const { session, source } = open(raw`\[a\xrightarrow[{]}]kz\]`, "");
  const { paper } = session;
  expect(paper.block(0).fields.map((f) => f.text)).toEqual(["a", "]", "k", "z"]);
  expect(paper.replace(paper.revision, { block: 0, field: 1, caret: 2 }, "x]")).toBe(true);
  expect(paper.replace(paper.revision, { block: 0, field: 2, caret: 2 }, "kt")).toBe(true);
  expect(session.source()).toBe(source.replace("[{]}]k", "[{x]}]{kt}"));
  expect(paper.history(false) && paper.history(false)).toBe(true);
  expect(session.source()).toBe(source);
});

it("keeps a lower arrow label editable through a macro without swallowing its delimiter", () => {
  const { session, source } = open(
    raw`\[x\xy{lo}{hi}z\]`,
    raw`\newcommand{\xy}[2]{\xrightarrow[#1]{#2}}`,
  );
  const { paper } = session;
  expect(paper.block(0).fields.map((f) => f.text)).toEqual(["x", "lo", "hi", "z"]);
  expect(paper.replace(paper.revision, { block: 0, field: 1, caret: 3 }, "lo]")).toBe(false);
  expect(session.source()).toBe(source);
  expect(paper.replace(paper.revision, { block: 0, field: 1, caret: 3 }, "low")).toBe(true);
  expect(session.source()).toBe(source.replace("{lo}", "{low}"));
});

it("shares the formula nesting limit across optional arguments", () => {
  const root = "\\sqrt[".repeat(400) + "x" + "]{x}".repeat(400);
  expect(open(`\\[${root}\\]`, "").session.paper.block(0).protectedBlock).toBeDefined();
});

it("edits an argument through the call and restores the exact source", () => {
  const { source, session } = open(
    raw`Let $\norm{x+\vv y}$ hold.`,
    raw`\newcommand{\norm}[1]{\left\|#1\right\|_2}\newcommand{\vv}[1]{\mathbf{#1}}`,
  );
  const { paper } = session;
  expect(
    paper
      .block(0)
      .fields.map((field) => field.text)
      .filter(Boolean),
  ).toEqual(["Let ", "x+", "y", " hold."]);
  const at = (text: string) => paper.block(0).fields.findIndex((field) => field.text === text);
  expect(paper.replace(paper.revision, { block: 0, field: at("x+"), caret: 3 }, "ax+")).toBe(true);
  expect(session.source()).toBe(source.replace("x+", "ax+"));
  // The argument was one bare token, so a longer one needs braces.
  expect(paper.replace(paper.revision, { block: 0, field: at("y"), caret: 2 }, "yz")).toBe(true);
  expect(session.source()).toContain(raw`\vv {yz}`);
  expect(paper.history(false) && paper.history(false)).toBe(true);
  expect(session.source()).toBe(source);
});

it("gives generated and repeated characters no editable source", () => {
  const { session } = open(raw`Let $\pair{x}{y}$ hold.`, raw`\newcommand{\pair}[2]{#1#1+#2+z}`);
  const block = session.paper.block(0);
  expect(block.protectedBlock).toBeUndefined();
  expect(block.fields.map((field) => field.text).filter(Boolean)).toEqual(["Let ", "y", " hold."]);
});

it.each([
  [raw`\[`, raw`\]`],
  ["$$", "$$"],
  [raw`\begin{equation}`, raw`\end{equation}`],
])("stacks operator limits in %s displays between prose blocks", (start, end) => {
  const expression = raw`\operatorname*{argmax}_x f`;
  const { session } = open(`Let ${start}${expression}${end} finish.`, raw`\usepackage{amsmath}`);
  expect(print(session.paper.block(1).tree!)).toContain('[roman("argmax")]_stacked("x")');
});
