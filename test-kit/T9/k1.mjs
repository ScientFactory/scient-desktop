// Macro kinds: edit an argument, type after, delete. No file is removed by this script; it writes one fixture and types in the editor.
import * as M from "./m.mjs"; const { t, log } = M; const v = process.argv[2], n = "mk" + v + ".tex";
const pre = [t`\usepackage{amsmath,amssymb,physics,siunitx}`, t`\newcommand{\vv}[2][n]{#2_{#1}}`, t`\newcommand{\lp}[2][2]{\|#2\|_{#1}}`, t`\def\foo#1{\mathsf{#1}}`, t`\def\eps{\varepsilon}`, t`\newcommand{\sqd}[1]{#1\cdot #1}`, t`\newcommand{\chg}[1]{\mathbf{#1}}`, t`\renewcommand{\chg}[1]{\overline{#1}}`, t`\DeclareMathOperator{\argmax}{arg\,max}`, t`\newcommand{\avg}[1]{\langle #1\rangle}`, t`\newcommand{\pd}[2]{\frac{\partial #1}{\partial #2}}`, t`\newcommand{\RR}{\mathbb{R}}`].join("\n");
const S = {
  a: [[t`\vv{x}`, "x", ["y"]], [t`\vv{x}`, "x", ["@End", "+1"]], [t`\vv[k]{x}`, "k", ["z"]], [t`\lp{u}`, "u", ["w"]], [t`\lp[1]{u}`, "u", ["@End", "@Backspace"]], [t`\foo{g}`, "g", ["h"]], [t`\foo{g}+1`, "g", ["@ArrowRight", "+2"]], [t`\eps+1`, "1", ["0"]]],
  b: [[t`\sqd{a}`, "a", ["b"]], [t`\sqd{a}`, "a", ["@End", "+1"]], [t`\chg{x}`, "x", ["y"]], [t`\chg{x}`, "x", ["@ArrowRight", "+y"]], [t`\argmax_{x} f(x)`, "f", ["g"]], [t`\argmax_{x} f(x)`, "x", ["y"]], [t`\avg{s}`, "s", ["t"]], [t`\pd{f}{x}`, "f", ["g"]], [t`\pd{f}{x}`, "x", ["@ArrowRight", "+1"]]],
  c: [[t`x\in\mathbb{R}`, "x", ["y"]], [t`x\in\RR`, "ℝ", ["^n"]], [t`\boldsymbol{\beta}+1`, "1", ["0"]], [t`\boldsymbol{\beta}`, 0.6, ["@Backspace", "x"]], [t`\mathcal{L}(\theta)`, "L", ["@End", "+1"]], [t`\dv{f}{x}`, "f", ["g"]], [t`\dv{f}{x}`, "x", ["@End", "+1"]], [t`\bra{\phi}\ket{\psi}`, 0.4, ["x"]], [t`\ket{a}`, "a", ["b"]]],
  d: [[t`\SI{5}{\milli\meter}`, "5", ["0"]], [t`x=\SI{5}{\meter}`, "x", ["y"]], [t`\qty{5}{\kilo\gram}`, "5", ["0"]], [t`\qty(a+b)`, "a", ["c"]], [t`\vv{x}+q`, "q", ["@ArrowLeft", "@ArrowLeft", "@Backspace"]], [t`\pd{f}{x}+q`, "q", ["@Home", "@Delete"]], [t`\SI{5}{\meter}+q`, "q", ["@ArrowLeft", "@ArrowLeft", "@Backspace"]], [t`2\avg{s}`, "2", ["@End", "@Backspace"]]],
}[v];
M.mk(n, pre, S.map(([x], i) => `Case ${i}: formula $${x}$ in text.`));
await M.run({}, async ({ page }) => {
  await M.start(page, n); await M.shot(page, "mk" + v + "-start"); log(JSON.stringify((await M.maths(page)).map((m) => m.src)));
  await M.cases(page, n, S.map(([, a, s], i) => [v + i + " " + S[i][0], i, a, s]), { pre: "mk", shots: false, min: 1000 }); await M.shot(page, "mk" + v + "-end");
}, 80000);
