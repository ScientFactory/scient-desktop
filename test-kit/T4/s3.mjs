// Priority items 2-5. Usage: s3.mjs a|b [default|compact1|live]
import { run, open, F } from "./lib.mjs";
import { mk, cases } from "./cases.mjs";
const t = String.raw;
const preamble = [
  t`\usepackage{amsmath,amssymb,siunitx}`,
  t`\newcommand{\ratio}[2]{\frac{#1}{#2}}`,
  t`\newcommand{\sq}[1]{\sqrt{#1}}`,
  t`\newcommand{\vect}[1]{\mathbf{#1}}`,
].join("\n");
const formulas = [
  t`\ratio{x}{y}`, t`\sq{z}`, t`\sq{2}`, t`E=\sq{2} m`, t`\vect{v}`, t`\vect{v}`,
  t`\frac{1}{2}mv^2`, t`\frac{1}{2}mv^2`, t`\frac{1}{2}mv^2`, t`\SI{300}{\kelvin}`, t`\ratio{x}{y}`, t`\SI{4.3}{\kelvin}`,
];
const [part = "a", mode = "default"] = process.argv.slice(2);
const flags = { "scient.compiler": "off" };
if (mode === "compact1") flags["scient.compactMath"] = "1";
if (mode === "live") flags["scient.live"] = "on";
const name = "prio-" + mode + ".tex";
mk(name, preamble, formulas.map((x, i) => "Case " + i + ": formula $" + x + "$ in a sentence."));
const all = [
  ["ratio-den-right+z", 0, [0.5, 0.85], ["@ArrowRight", "+z"]],
  ["sq2-to-23", 2, 0.8, ["3"]],
  ["Esq2m-m-to-n", 3, 0.97, ["@Backspace", "n"]],
  ["vect-sub1", 4, 0.9, ["_1"]],
  ["vect-End-sub1", 5, 0.9, ["@End", "_1"]],
  ["sq-End+w", 1, 0.8, ["@End", "+w"]],
  ["frac-2-to-3", 6, [0.12, 0.85], ["@Backspace", "3"]],
  ["frac-addterm", 7, 0.97, ["+u"]],
  ["frac-del-exp", 8, [0.97, 0.2], ["@Backspace"]],
  ["SI-right-past-unit", 9, 0.5, ["@ArrowRight", "@ArrowRight", "@ArrowRight", "@ArrowRight", "+x"]],
  ["ratio-End+z", 10, 0.6, ["@End", "+z"]],
  ["SI-del3-then5", 11, 0.35, ["@Backspace", "~2500", "5"]],
];
await run({ flags }, async ({ page }) => {
  await open(page, "T4-main", name, 4000);
  await cases(page, F(name), part === "b" ? all.slice(6) : all.slice(0, 6), { prefix: mode });
}, 85000);
