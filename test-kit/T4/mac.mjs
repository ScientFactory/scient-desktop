// Macro kinds. mac.mjs <set>
import { run, open, F, P, maximize, shot, log, fs } from "./lib.mjs";
import { mk, cases } from "./cases.mjs";
const t = String.raw;
const pre = [t`\usepackage{amsmath,amssymb,physics,siunitx}`, t`\newcommand{\RR}{\mathbb{R}}`, t`\DeclareMathOperator{\argmax}{arg\,max}`, t`\DeclareMathOperator*{\argmin}{arg\,min}`,
  t`\newcommand{\lp}[2][2]{\|#2\|_{#1}}`, t`\newcommand{\eee}[1][x]{e^{#1}}`, t`\def\eps{\varepsilon}`, t`\def\inner#1#2{\langle #1, #2 \rangle}`, t`\newcommand{\nrm}[1]{\left\lVert #1 \right\rVert}`,
  t`\newcommand{\dd}{\mathrm{d}}`, t`\newcommand{\later}{\alpha}`, t`\newcommand{\twice}[1]{#1+#1}`, t`\newcommand{\pr}[1]{P(#1)}`].join("\n");
const sets = {
  A: [[t`x\in\RR^n`, 0.1, ["@End", "+1"]], [t`x\in\RR^n`, 0.05, ["@Backspace", "y"]], [t`\argmax_x f(x)`, 0.8, ["@End", "+1"]], [t`\argmin_{\theta} L`, 0.9, ["@End", "+1"]],
      [t`\lp{v}`, 0.4, ["@End", "+1"]], [t`\lp[1]{v}`, 0.4, ["w"]], [t`\eee`, 0.5, ["@End", "+1"]], [t`\eps + 1`, 0.95, ["@End", "0"]]],
  B: [[t`\inner{u}{v}`, 0.4, ["w"]], [t`\inner{u}{v}`, 0.4, ["@End", "+1"]], [t`\nrm{x}`, 0.5, ["y"]], [t`\nrm{x}`, 0.5, ["@ArrowRight", "+1"]],
      [t`\int f\,\dd x`, 0.95, ["@End", "+1"]], [t`\twice{a}`, 0.3, ["b"]], [t`\pr{A}`, 0.6, ["B"]], [t`\pr{A}`, 0.6, ["@End", "+1"]]],
  C: [[t`\boldsymbol{\beta} + \mathcal{L}`, 0.95, ["@End", "+1"]], [t`\norm{x}^2`, 0.4, ["y"]], [t`\dv{f}{x}`, 0.5, ["@End", "+1"]], [t`\SI{4.3}{\milli\meter}`, 0.2, ["@End", "+1"]],
      [t`\qty{5}{\kilo\gram}`, 0.2, ["@End", "+1"]], [t`\vect v`, 0.5, ["@End", "+1"]], [t`a+\undefinedmacro{b}`, 0.1, ["@End", "+1"]], [t`\ket{\psi}`, 0.5, ["@End", "+1"]]],
};
const set = process.argv[2] ?? "A", name = "mac" + set + ".tex", list = sets[set];
mk(name, pre + "\n" + t`\newcommand{\vect}[1]{\mathbf{#1}}`, list.map(([x], i) => "Case " + i + ": formula $" + x + "$ in text."));
await run({}, async ({ page }) => {
  await open(page, "T4-main", name, 3000); await maximize(page); await shot(page, "mac" + set + "-start");
  await cases(page, F(name), list.map(([, at, s], i) => [set + i, i, at, s]), { prefix: "mac", ms: 2000 }); await shot(page, "mac" + set + "-end");
}, 85000);
