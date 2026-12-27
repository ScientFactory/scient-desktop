// Types one letter inside bra/ket-like macros and compares screen with disk.
import * as M from "./m.mjs"; const { t, log } = M; const v = process.argv[2], n = "a_ket" + v + ".tex";
const user = [t`\newcommand{\ket}[1]{|#1\rangle}`, t`\newcommand{\bra}[1]{\langle #1|}`, t`\newcommand{\braket}[2]{\langle #1|#2\rangle}`, t`\newcommand{\set}[1]{\{#1\}}`, t`\newcommand{\abs}[1]{|#1|}`, t`\newcommand{\norm}[1]{\|#1\|}`, t`\newcommand{\Ket}[1]{\left|#1\right\rangle}`].join("\n");
const pre = { phys: t`\usepackage{amsmath,physics}`, user: t`\usepackage{amsmath}` + "\n" + user, brak: t`\usepackage{amsmath,braket}`, pmod: t`\usepackage{amsmath}` }[v];
const L = {
  phys: [t`\ket{a}`, t`\bra{a}`, t`\braket{a}{b}`, t`\abs{a}`, t`\norm{a}`, t`c+\ket{a}`, t`\expval{a}`, t`\pdv{a}{b}`, t`\grad a`],
  user: [t`\ket{a}`, t`\bra{a}`, t`\braket{a}{b}`, t`\set{a}`, t`\abs{a}`, t`\norm{a}`, t`c+\ket{a}`, t`\Ket{a}`],
  brak: [t`\ket{a}`, t`\bra{a}`, t`\braket{a|b}`, t`\set{a}`, t`\Set{a|b}`],
  pmod: [t`x\equiv a \pmod{n}`, t`x \equiv 1 \pmod n`, t`a \bmod n`],
}[v];
M.mk(n, pre, L.map((x, i) => `Case ${i}: formula $${x}$ in text.`));
await M.run({}, async ({ page }) => {
  await M.start(page, n); await M.shot(page, "k2" + v + "-start");
  for (let i = 0; i < L.length; i++) {
    const j = await M.ci(page, i); const src = (await M.maths(page))[j]?.src;
    if (src !== L[i]) { log(L[i], "is not a formula on the page (found", src, ")"); continue; }
    try { await M.clickM(page, j, v === "pmod" ? "n" : "a", 500); } catch (e) { log(L[i], String(e).slice(0, 60)); continue; }
    const a = M.spell(await M.foc(page)); await M.type(page, "Z"); await M.settleD(n, 1300);
    const row = M.disk(n).split("\n").find((l) => l.startsWith(`Case ${i}:`));
    log(L[i], "| at", a, "| disk", row?.slice(row.indexOf("formula") + 8), "| field", (await M.foc(page)).live, "|", (await M.status(page)).slice(13, 40), JSON.stringify(await M.msgs(page)));
    await M.key(page, "Escape");
  }
  await M.shot(page, "k2" + v);
}, 80000);
