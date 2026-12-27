// Display environments. env.mjs <set>
import { run, open, F, maximize, shot, log, names, wait } from "./lib.mjs";
import { mk, cases } from "./cases.mjs";
const t = String.raw;
const preamble = t`\usepackage{amsmath,amssymb}`;
const align = t`\begin{align}
  x &= y + 1 \label{eq:LAB}\\[2pt]
  z &= w - 2 \nonumber \\ % keep me
  u &= v
\end{align}`;
const sets = {
  A: [
    [align.replace("LAB", "a0"), [0.95, 0.15], ["@End", "+5"]],
    [align.replace("LAB", "a1"), [0.95, 0.9], ["@Backspace", "q"]],
    [align.replace("LAB", "a2"), [0.95, 0.9], ["@End", "@Enter", "~300", "r"]],
    [align.replace("LAB", "a3"), [0.6, 0.5], ["@Backspace", "k"]],
    [t`\begin{equation}\label{eq:e4}` + "\n" + t`  E = mc^2` + "\n" + t`\end{equation}`, 0.5, ["@End", "+1"]],
    [t`\begin{equation}` + "\n" + t`  \alpha  =  \beta   % note` + "\n" + t`  + \gamma` + "\n" + t`\end{equation}`, 0.95, ["@End", "+1"]],
  ],
  B: [
    [t`\[ \begin{pmatrix} a & b \\ c & d \end{pmatrix} \]`, [0.75, 0.25], ["x"]],
    [t`\[ \begin{pmatrix} a & b \\ c & d \end{pmatrix} \]`, [0.75, 0.75], ["@Enter", "~300", "e"]],
    [t`\[ f(x)=\begin{cases} 1 & x>0 \\ 0 & \text{otherwise} \end{cases} \]`, [0.5, 0.25], ["@Backspace", "2"]],
    [t`\[ f(x)=\begin{cases} 1 & x>0 \\ 0 & \text{otherwise} \end{cases} \]`, [0.95, 0.75], ["@Enter", "~300", "3"]],
    [t`\begin{align*}` + "\n" + t`a &= b \\` + "\n" + t`c` + "\n" + t`\end{align*}`, [0.1, 0.8], ["d"]],
    [t`\begin{gather} a=b \\ c=d \end{gather}`, [0.9, 0.8], ["+1"]],
    [t`\begin{multline} a+b+c \\ +d+e \end{multline}`, [0.05, 0.2], ["+1"]],
  ],
  C: [
    [t`\begin{equation} \begin{split} a &= b \\ &= c \end{split} \end{equation}`, [0.95, 0.8], ["+1"]],
    [t`\begin{align} a &= \frac{1}{2} b \\ c &= \sqrt{2} d \end{align}`, [0.97, 0.2], ["+1"]],
    [t`\begin{align} a &= \frac{1}{2} b \\ c &= \sqrt{2} d \end{align}`, [0.97, 0.85], ["+1"]],
    [t`\begin{align} a &= b && \text{by (1)} \\ c &= d && \text{by (2)} \end{align}`, [0.25, 0.8], ["+1"]],
    [t`\[ x = 1 \]`, 0.9, ["@End", "@Enter", "~500", "y"]],
    [t`$$ x = 1 $$`, 0.9, ["@End", "+y"]],
    [t`\begin{eqnarray} a &=& b \\ c &=& d \end{eqnarray}`, [0.95, 0.8], ["+1"]],
  ],
};
const set = process.argv[2] ?? "A", name = "env" + set + ".tex", list = sets[set];
mk(name, preamble, list.map(([x], i) => "Case " + i + ": before.\n" + x));
await run({}, async ({ page }) => {
  await open(page, "T4-main", name, 3000); await maximize(page); await shot(page, "env" + set + "-start");
  await cases(page, F(name), list.map(([, at, steps], i) => [set + i, i, at, steps]), { prefix: "env", ms: 2300 });
  await shot(page, "env" + set + "-end");
}, 85000);
