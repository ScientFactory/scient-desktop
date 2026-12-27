// other macro shapes + display: edit, open 8 others, return, edit
import * as M from "./m.mjs"; const { log, fs, t } = M;
const pre = t`\usepackage{amsmath}` + "\n" + t`\newcommand{\pair}[2]{({#1, #2})}` + "\n" + t`\newcommand{\ratio}[2]{\frac{#1}{#2}}` + "\n" + t`\newcommand{\tri}[3]{({#1, #2, #3})}` + "\n" + t`\newcommand{\sq}[1]{\sqrt{#1}}` + "\n" + t`\newcommand{\pairb}[2]{(#1, #2)}` + "\n" + t`\newcommand{\nrm}[1]{\left\lVert #1 \right\rVert}`+ "\n" + t`\newcommand{\inn}[2]{\langle #1, #2\rangle}`;
const list = [["$" + t`\ratio{a}{b}` + "$", "a"], ["$" + t`\tri{a}{b}{c}` + "$", "a"], ["$" + t`\pairb{a}{b}` + "$", "a"], ["$" + t`\sq{a}` + "$", "a"], ["$" + t`\nrm{a}` + "$", "a"], ["$" + t`\inn{a}{b}` + "$", "a"], [t`\[ z=\pair{a}{b} \]`, "a"], [t`\begin{equation}\label{e} z=\pair{a}{b}+\ratio{p}{q} \end{equation}`, "a"], ["$" + t`w+\pair{a}{b}` + "$", "a"]];
const n = "shapes.tex"; M.mk(n, pre, [...list.map(([x], i) => "Case " + i + ": formula " + x + " here."), "Fillers " + Array.from({ length: 9 }, (_, i) => `$u_${i}+v$`).join(", ") + "."]);
await M.run({}, async ({ page }) => { await M.start(page, n); const lines = () => M.disk(n).split("\n");
 const first = {}; const sel = (process.argv[2] ?? "0,1,2,3,4,5,6,7,8").split(",").map(Number); 
 for (const i of sel) { await M.clickM(page, i, list[i][1], 450); const a = M.spell(await M.foc(page)); await M.type(page, "7"); first[i] = a; await M.sleep(250); }
 await M.settleD(n, 1000, 3000); const a1 = lines(); const N = (await M.maths(page)).length;
 for (let j = N - 9; j < N; j++) await M.clickM(page, j, 0.5, 250); await M.sleep(900);
 for (const i of sel) { await M.clickM(page, i, list[i][1], 500); const a = M.spell(await M.foc(page)); await M.type(page, "8"); const now = await M.settleD(n, 1100, 2600); const q = await M.foc(page); const row = (L) => { const s = L.join("\n"); const p = s.indexOf("Case " + i + ":"); return s.slice(p + 7, s.indexOf("\n\n", p)).replace("formula ", "").slice(0, 80); };
  log(i, "1st at", first[i], "→", row(a1), "| 2nd at", a, "→", row(now.split("\n")), "| field", q.live, "|", await M.status(page), JSON.stringify(await M.msgs(page))); await M.cropM(page, i, "b2-" + i); }
}, 90000);
