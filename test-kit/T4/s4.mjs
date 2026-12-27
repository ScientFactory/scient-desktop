// More cases on the priority formulas. s4.mjs <set> [mode]
import { run, open, F } from "./lib.mjs";
import { mk, cases } from "./cases.mjs";
const t = String.raw;
const preamble = [t`\usepackage{amsmath,amssymb,siunitx}`, t`\newcommand{\ratio}[2]{\frac{#1}{#2}}`, t`\newcommand{\pair}[2]{({#1, #2})}`, t`\newcommand{\sq}[1]{\sqrt{#1}}`, t`\newcommand{\vect}[1]{\mathbf{#1}}`].join("\n");
const sets = {
  A: [[t`\frac{1}{2}mv^2`, 0.8, ["@End", "@Backspace"]], [t`\frac{1}{2}mv^2`, 0.5, ["@Backspace", "n"]], [t`\frac{1}{2}mv^2`, [0.12, 0.85], ["3"]], [t`\SI{300}{\kelvin}`, 0.5, ["@ArrowRight", "@ArrowRight", "+x"]], [t`\SI{4.3}{\kelvin}`, 0.5, ["@Backspace", "~2500", "5"]], [t`\ratio{x}{y}`, [0.5, 0.85], ["@Backspace", "w"]]],
  B: [[t`\ratio{x}{y}`, [0.5, 0.85], ["@ArrowRight", "+z"]], [t`\sq{2}`, 0.8, ["3"]], [t`\vect{v}`, 0.5, ["_1"]], [t`\vect{v}`, 0.5, ["@ArrowRight", "_1"]], [t`\frac{1}{2}mv^2`, [0.12, 0.85], ["@Backspace", "3"]], [t`\vect{v}`, 0.5, ["x", "@ArrowRight", "+1"]]],
};
const [set = "A", mode = "default"] = process.argv.slice(2);
const flags = { "scient.compiler": "off" };
if (mode === "compact1") flags["scient.compactMath"] = "1";
if (mode === "live") flags["scient.live"] = "on";
const name = "p" + set + "-" + mode + ".tex", list = sets[set];
mk(name, preamble, list.map(([x], i) => "Case " + i + ": formula $" + x + "$ in a sentence."));
await run({ flags }, async ({ page }) => {
  await open(page, "T4-main", name, 3500);
  await cases(page, F(name), list.map(([, at, steps], i) => [set + i, i, at, steps]), { prefix: mode, ms: 2300 });
}, 75000);
