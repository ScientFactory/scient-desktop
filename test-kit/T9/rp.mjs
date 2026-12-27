// Second runs of the findings that decide the verdict.
import * as M from "./m.mjs"; const { t, log } = M; const v = process.argv[2], n = "a_rp" + v + ".tex"; const J = (...a) => a.join("\n");
const al = J(t`\begin{align}`, t`  a &= b \\`, t`  c &= d`, t`\end{align}`), pm = t`\[ \begin{pmatrix} a & b \\ c & d \end{pmatrix} \]`;
const rc = (it) => async (page) => { const b = page.getByRole("button", { name: /^Rows & columns/ }).filter({ visible: true }).first(); if (!(await b.count())) return "NO BUTTON"; await b.click(); await M.sleep(300); await page.locator("[role=menuitem]:visible").filter({ hasText: it }).first().click({ timeout: 2000 }); await M.sleep(300); return M.spell(await M.foc(page)); };
const S = {
  grid: [[al, "d", ["@Tab", "=q"]], [al, "d", ["@Meta+Enter", "p", "@Tab", "=q"]], [al, "d", ["@Backspace", "@Backspace"]], [al, "d", ["@Backspace", "@Backspace", "@Backspace", "x"]], [pm, "d", ["@Backspace", "@Backspace"]], [al, "b", [rc("Remove row")]], [al, "b", [rc("Add row below"), "p", "@Tab", "=q", "~3000"]]],
  type: [["$x$", "x", ["+\\frac{b}{c}+d", "@Enter"]], ["$x$", "x", ["+\\frac{b}{c}", "@Tab", "+d"]], ["$f(x)$", "x", ["y"]], ["$" + t`x\equiv a \pmod{n}` + "$", "n", ["k"]], [t`\begin{equation} x\equiv a \pmod{n} \end{equation}`, "n", ["@Backspace", "k"]], ["$" + t`x\equiv a \pmod{n}` + "$", "a", ["k"]]],
}[v];
M.mk(n, t`\usepackage{amsmath}`, S.map(([x], i) => `Case ${i}: formula ${x} end.`));
await M.run({}, async ({ page }) => { await M.start(page, n); await M.cases(page, n, S.map(([x, a, s], i) => [v + i, i, a, s]), { pre: "rp", min: 1100 }); await M.shot(page, "rp-" + v);
  if (v === "type") { log("on screen before reload", JSON.stringify((await M.maths(page)).slice(3, 5).map((m) => [m.src, m.live]))); await page.reload(); await M.sleep(5000); await M.shot(page, "rp-type-reload"); log("after reload", JSON.stringify(await M.msgs(page)), JSON.stringify(await M.rec(page))); } }, 80000);
