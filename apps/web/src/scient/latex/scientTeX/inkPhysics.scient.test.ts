import { createScientexSession } from "@scientfactory/scientex";
import { withBodyMathNames } from "@scientfactory/scientex/compiler/inkMathExpansion";
import { parseLine } from "@scientfactory/scientex/compiler/inkParse";
import { visualSetup } from "@scientfactory/scientex/compiler/setup";
import { expect, it } from "vite-plus/test";
import type { InkNode } from "./view";

const raw = String.raw;
const physics = raw`\usepackage{physics}`;

function document(body: string, preamble = physics) {
  return `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}`;
}

/** What a formula prints. Editable text is in quotes, and fences that grow are in « ». */
function print(node: InkNode): string {
  switch (node.kind) {
    case "run":
      return node.text ? `"${node.text.replace(/\s/gu, "")}"` : "";
    case "symbol":
      return node.chip ? "<chip>" : node.space ? "" : node.text;
    case "row": {
      const body = node.items.map(print).join("");
      return node.stretchFences ? `«${body}»` : body;
    }
    case "frac":
      return `frac(${print(node.top)})(${print(node.bottom)})`;
    case "root":
      return `root(${print(node.body)})`;
    case "script":
      return (
        print(node.base) +
        (node.sub ? `_(${print(node.sub)})` : "") +
        (node.sup ? `^(${print(node.sup)})` : "")
      );
    case "grid":
      return node.rows.map((cells) => cells.map(print).join(" & ")).join(" ; ");
    case "block":
      return "<block>";
  }
}

function math(formula: string, preamble = physics) {
  const source = document(`$${formula}$`, preamble);
  const { macros } = withBodyMathNames(visualSetup(source), source).math;
  const tree = parseLine(`$${formula}$`, macros);
  if (tree.kind !== "row") throw new Error("Expected a row");
  return tree.items.every((item) => item.kind === "run" && !item.math)
    ? "unread"
    : tree.items.map(print).join("");
}

// Each printed form was compared with the box pdfTeX sets for the same call.
it.each([
  [raw`\ket{\psi}`, `«|ψ⟩»`],
  [raw`\ket x`, `«|"x"⟩»`],
  [raw`\ket*{a}`, `|"a"⟩`],
  [raw`\bra{a}H\ket{b}`, `«⟨"a"|»"H"«|"b"⟩»`],
  // A bra and the ket right after it share one bar.
  [raw`\bra{a} \ket{b}`, `«⟨"a"|"b"⟩»`],
  [raw`\braket{a}{b}`, `«⟨"a"|"b"⟩»`],
  // One argument is an inner product with itself, so neither copy is the place to edit.
  [raw`\braket{a}`, `«⟨a|a⟩»`],
  [raw`\ketbra{a}{b}`, `«|"a"⟩⟨"b"|»`],
  [raw`\dyad{a}`, `«|a⟩⟨a|»`],
  [raw`\expval{r^2}_D`, `«⟨"r"^("2")⟩»_("D")`],
  [raw`\ev{H}{p}`, `⟨p|"H"|p⟩`],
  [raw`\mel{a}{H}{b}`, `⟨"a"|"H"|"b"⟩`],
  [raw`\mel**{a}{H}{b}`, `«⟨"a"|"H"|"b"⟩»`],
])("reads the states and operators in %s", (formula, expected) => {
  expect(math(formula)).toBe(expected);
});

it.each([
  [raw`\int\dd x f`, `∫d"xf"`],
  [raw`\dd{x}\dd[3]{y}`, `d"x"d^("3")"y"`],
  [raw`\dd{a\over b}`, `frac(d"a")("b")`],
  [raw`\dd^4 x`, `d^("4")"x"`],
  [raw`\dv{x}`, `frac(d)(d"x")`],
  // With both arguments TeX consumes (t) without printing it.
  [raw`\dv{f}{x}(t)`, "unread"],
  [raw`\pdv*{f}{x}{y} (t)`, "unread"],
  [raw`\dv{x}(t)`, `frac(d)(d"x")"(t)"`],
  [raw`\abs\big{a\over b}`, `|frac("a")("b")|`],
  [raw`\ket*{a\over b}`, `|frac("a")("b")⟩`],
  [raw`\mel{a}{H\over 2}{b}`, `⟨"a"|frac("H")("2")|"b"⟩`],
  [raw`\dv[2]{f}{x}`, `frac(d^(2)"f")(d"x"^(2))`],
  [raw`\dv*{f}{x}`, `d"f"/d"x"`],
  [raw`\pdv{f}{x}{y}`, `frac(∂^(2)"f")(∂"x"∂"y")`],
  [raw`\qty(a(b)c)^2`, `«("a(b)c")»^("2")`],
  [raw`\qty [a[b]]`, `«["a[b]"]»`],
  [raw`\qty{a}(b)`, `«{"a"}»"(b)"`],
  [raw`\qty|a|`, `«|"a"|»`],
  [raw`\qty\big(a)`, `("a")`],
  // Braces hide a delimiter, as in TeX.
  [raw`\qty[0,{]}]`, `«["0,""]"]»`],
  [raw`\abs{x}+\norm*{y}`, `«|"x"|»"+"\u2016"y"\u2016`],
  [raw`\comm{A}{B}`, `«["A","B"]»`],
  [raw`\order{x}`, `O«("x")»`],
  [raw`\Tr[\rho]`, `Tr«[ρ]»`],
  [raw`\Tr_A\rho`, `Tr_("A")ρ`],
  // The package prints the braces of an operator's argument.
  [raw`\Tr{a}`, `Tr«{"a"}»`],
  [raw`\exp{a}+\exp(a)`, `exp«{"a"}»"+"exp"(a)"`],
  [raw`\Re z+\Im{z}`, `Re"z+"Im«{"z"}»`],
  [raw`\sin[2](x)+\sin[x]`, `sin^("2")«("x")»"+"sin"[x]"`],
])("reads the calculus and delimiters in %s", (formula, expected) => {
  expect(math(formula)).toBe(expected);
});

it.each([
  // Nothing is assumed without the package.
  [raw`\ket{a}`, "", "unread"],
  [raw`\qty(a)`, "", "unread"],
  // physics replaces an earlier definition, and the document replaces the package's.
  [raw`\Tr{a}`, raw`\newcommand{\Tr}[1]{T(#1)}${physics}`, `Tr«{"a"}»`],
  [raw`\dd x`, raw`${physics}\renewcommand{\dd}{D}`, `D"x"`],
  [raw`\ket{a}`, raw`${physics}\providecommand{\ket}[1]{K#1}`, `«|"a"⟩»`],
  [raw`\ket{a}`, raw`${physics}\RenewDocumentCommand{\ket}{m}{K#1}`, "unread"],
  [raw`\ket{a}`, raw`${physics}\AtBeginDocument{\renewcommand{\ket}[1]{K#1}}`, "unread"],
  // The package loaded last decides the names the two share.
  [raw`\braket{a|b}`, raw`${physics}\usepackage{braket}`, `⟨"a|b"⟩`],
  [raw`\braket{a|b}`, raw`\usepackage{physics,braket}`, `⟨"a|b"⟩`],
  [raw`\braket{a}{b}`, raw`\usepackage{braket,physics}`, `«⟨"a"|"b"⟩»`],
  [raw`\braket{a}{b}`, raw`\usepackage{braket,physics}\usepackage{braket}`, `«⟨"a"|"b"⟩»`],
  [raw`\braket{a}{b}`, raw`\usepackage{braket}${physics}`, `«⟨"a"|"b"⟩»`],
  [raw`\expval{a}`, raw`${physics}\usepackage{braket}`, `«⟨"a"⟩»`],
  [raw`\Ket{a}\Braket{a|b}`, raw`\usepackage{braket}`, `«|"a"⟩»«⟨"a|b"⟩»`],
  // siunitx leaves \qty to physics.
  [raw`\qty(a)`, raw`${physics}\usepackage{siunitx}`, `«("a")»`],
  [raw`\Tr{a}`, raw`\usepackage[notrig]{physics}`, `Tr"a"`],
  [raw`\sin[2](x)`, raw`\usepackage[notrig]{physics}`, `sin"[2](x)"`],
  // A call that TeX would read past the end of the formula.
  [raw`\qty(a`, physics, "unread"],
  [raw`\dd[2`, physics, "unread"],
  [raw`\qty x`, physics, "unread"],
  [raw`\div x`, physics, "unread"],
  [raw`\braket{a\over b}`, raw`\usepackage{braket}`, `⟨frac("a")("b")⟩`],
  [raw`\braket{a}{b}`, raw`\newcommand{\braket}[2]{#1+#2}\usepackage{braket}`, `⟨"a"⟩"b"`],
  [raw`\ket{a}`, raw`${physics}\renewcommand{\ket}[1]{K#1}\usepackage{braket}`, `|"a"⟩`],
  [raw`\bk{a}{b}`, raw`${physics}\let\bk\braket\usepackage{braket}`, "unread"],
  [raw`\tr(A)`, raw`${physics}\renewcommand{\trace}{\operatorname{Sp}}`, "unread"],
  [raw`\dd x`, raw`${physics}\renewcommand{\differential}{D}`, "unread"],
  [raw`\phi`, raw`\AtBeginDocument{\renewcommand{\phi}{\varphi}}`, "unread"],
  [
    raw`\abs{x}`,
    raw`\DeclarePairedDelimiter{\abs}{|}{|}\AtBeginDocument{\renewcommand{\abs}[1]{N(#1)}}`,
    "unread",
  ],
  [raw`\eval{x}`, raw`\newcommand{\eval}[1]{E(#1)}${physics}`, "unread"],
  [raw`\eval{x}`, raw`${physics}\renewcommand{\eval}[1]{E(#1)}`, `E("x")`],
  [raw`\var(X)`, raw`\DeclareMathOperator{\var}{Var}${physics}`, `δ"(X)"`],
  [raw`\cp T`, raw`\newcommand{\cp}{c_p}${physics}`, `×"T"`],
])("reads %s by the packages and definitions in %s", (formula, preamble, expected) => {
  expect(math(formula, preamble)).toBe(expected);
});

it("reads the package's commands inside the document's own", () => {
  const own = raw`${physics}\newcommand{\id}{\,\dd}\newcommand{\B}[1]{\bra{#1}}\newcommand{\av}[1]{\expval{#1}_0}`;
  expect(math(raw`\id x`, own)).toBe(`d"x"`);
  expect(math(raw`\av{a}`, own)).toBe(`«⟨"a"⟩»_(0)`);
  expect(math(raw`\B{a}H\ket{b}`, own)).toBe(`«⟨"a"|»"H"«|"b"⟩»`);
  // TeX reads on in the caller's text where the definition ends with an open call.
  expect(math(raw`\id[2] x`, own)).toBe("unread");
  expect(math(raw`\B{a}\ket{b}`, own)).toBe("unread");
  expect(math(raw`\rate{f}(t)`, raw`${physics}\newcommand{\rate}[1]{\dv{#1}{x}}`)).toBe("unread");
});

it("draws no package meaning for a name the body redefines", () => {
  const source = document(
    raw`\renewcommand{\ket}[1]{K#1}\renewcommand{\commutator}[2]{#1+#2}$\ket{a}$ and $\bra{a}$ and $\comm{x}{y}$`,
  );
  const { macros } = withBodyMathNames(visualSetup(source), source).math;
  expect(print(parseLine(raw`$\ket{a}$`, macros))).toBe(raw`"$\ket{a}$"`);
  expect(print(parseLine(raw`$\bra{a}$`, macros))).toBe(`«⟨"a"|»`);
  expect(print(parseLine(raw`$\comm{x}{y}$`, macros))).toBe(raw`"$\comm{x}{y}$"`);
});

function open(body: string) {
  const source = document(body);
  const session = createScientexSession(source);
  const { paper } = session;
  const replace = (from: string, to: string) => {
    const field = paper.block(0).fields.findIndex(({ text }) => text === from);
    expect(field).toBeGreaterThanOrEqual(0);
    return paper.replace(paper.revision, { block: 0, field, caret: to.length }, to);
  };
  return { source, session, paper, replace };
}

it.each([
  [raw`\ket{ab}`, "ab", "abc", raw`\ket{abc}`],
  [raw`\ket x`, "x", "xy", raw`\ket {xy}`],
  [raw`\bra{a}\ket{b}`, "b", "bc", raw`\bra{a}\ket{bc}`],
  [raw`\expval{H}{p}`, "H", "HK", raw`\expval{HK}{p}`],
  [raw`\int\dd{x}`, "x", "xy", raw`\int\dd{xy}`],
  [raw`\qty(a+b)^2`, "a+b", "a+(b)", raw`\qty(a+(b))^2`],
  [raw`\pdv{f}{x}`, "x", "xt", raw`\pdv{f}{xt}`],
  [raw`\Tr[ab]`, "ab", "ac", raw`\Tr[ac]`],
])("edits %s in place and restores the exact source", (formula, from, to, edited) => {
  const { source, session, paper, replace } = open(`Let $${formula}$ hold.`);
  expect(replace(from, to)).toBe(true);
  expect(session.source()).toBe(source.replace(formula, edited));
  expect(paper.history(false)).toBe(true);
  expect(session.source()).toBe(source);
  expect(paper.history(true)).toBe(true);
  expect(session.source()).toBe(source.replace(formula, edited));
});

it.each([
  // Each of these would close a call early, or leave one open to the end of the document.
  [raw`\qty(a+b)`, "a+b", "a+b)"],
  [raw`\qty(a+b)`, "a+b", "(a+b"],
  [raw`\qty|a|`, "a", "a|"],
  [raw`\dd x`, " x", " [x"],
  [raw`\Tr x`, " x", " (x"],
  [raw`\dv{f}{x}+a`, "+a", "(t)+a"],
])("refuses an edit that would break the delimiters of %s", (formula, from, to) => {
  const { source, session, paper, replace } = open(`Let $${formula}$ hold.`);
  expect(replace(from, to)).toBe(false);
  expect(session.source()).toBe(source);
  expect(paper.canUndo).toBe(false);
});

it("reads and edits physics calls in the cells of a display", () => {
  const { source, session, replace } = open(raw`\begin{align}
\bra{a}H\ket{b} &= \qty[\frac{x}{y}] \dd t\\
\norm{v} &\le \Tr(\rho)
\end{align}`);
  expect(session.paper.block(0).protectedBlock).toBeUndefined();
  expect(replace("v", "vw")).toBe(true);
  expect(session.source()).toBe(source.replace(raw`\norm{v}`, raw`\norm{vw}`));
});
