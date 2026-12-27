// LaTeX typed literally, slash fractions, script triggers, first-click accuracy.
import * as M from "./m.mjs"; const { t, log, sleep } = M; const v = process.argv[2], n = "a_s2" + v + ".tex";
const D = (x) => "$" + x + "$";
const S = {
  typ: [[D("a"), "a", ["+\\frac{b}{c}+d"]], [D("a"), "a", ["+\\sqrt{x}+1"]], [D("a"), "a", ["+\\mathrm{d}x"]], [D("a"), "a", ["=\\{b\\}"]], [D("a"), "a", ["+\\alpha_1^2+b"]], [D("a"), "a", ["=\\int_0^1f"]], [D("a"), "a", ["\\in\\mathbb{R}"]]],
  sl: [[D("a"), "a", ["/2"]], [D("a"), "a", ["+x/y", "@ArrowRight", "+1"]], [D("a+b"), "b", ["/2"]], [D(t`\int_0 f`), "0", ["@ArrowRight", "^1"]], [D(t`x_1+y`), "1", ["@ArrowRight", "^2"]], [D(t`x_1+y`), "1", ["@ArrowRight", "^2", "@ArrowRight", "~600", "z"]], [D(t`x^2+y`), "2", ["@ArrowRight", "_1"]], [D(t`x+y`), "x", ["_1^2"]]],
  new: [["", null, ["@Alt+=", "\\frac{b}{c}+d"]], ["", null, ["@Alt+=", "x_1^2+y"]], ["", null, ["@Alt+=", "\\int_0^1f(x)dx"]], ["", null, ["@Alt+=", "\\sum_{i=1}^n a_i"]]],
}[v];
if (S) M.mk(n, t`\usepackage{amsmath,amssymb}`, S.map(([x], i) => `Case ${i}: formula ${x || "here"} end.`));
await M.run({}, async ({ page }) => {
  if (v === "typ" || v === "sl") { await M.start(page, n); await M.cases(page, n, S.map(([x, a, s], i) => [v + i + " " + x, i, a, s]), { pre: "s2", min: 1000 }); await M.shot(page, "s2-" + v); }
  if (v === "new") { await M.start(page, n); let b = M.disk(n); for (let i = 0; i < S.length; i++) { const p = await M.pt(page, `Case ${i}: formula here`, { end: true }); await page.mouse.click(p.x, p.y); const tr = await M.act(page, S[i][2], 0); await M.settleD(n, 1100); log(JSON.stringify(S[i][2]), "|", M.spell(await M.foc(page)), "|", (await M.status(page)).slice(13, 40), JSON.stringify(await M.msgs(page)), "\n   " + M.ud(b, M.disk(n)).replace(/\n/g, "\n   ")); if (i === 0) await M.shot(page, "s2-new0"); b = M.disk(n); await M.click(page, "Case 3", { end: false }); await sleep(200); } await M.shot(page, "s2-new"); }
  if (v === "clk") { // the first click on an unopened formula: x fraction of the last glyph versus caret
    const F = [["f(x)", ")"], ["a+b", "b"], ["E=mc^2", "2"], ["\\alpha+\\beta_1", "1"], ["\\frac{a}{b}", "b"], ["x", "x"], ["a+b=c", "+"]]; const fr = [0.55, 0.75, 0.88, 0.97];
    M.mk(n, t`\usepackage{amsmath}`, F.flatMap(([f], i) => fr.map((_, k) => `Case ${i * 4 + k}: formula $${f}$ end.`))); await M.start(page, n); let bad = 0;
    for (let i = 0; i < F.length; i++) { const r = []; for (let k = 0; k < fr.length; k++) { const j = await M.ci(page, i * 4 + k); await M.scrollM(page, j); const b = await M.box(page, j, F[i][1]); await page.mouse.click(b.x + b.w * fr[k], b.y + b.h / 2); await sleep(350); const q = await M.foc(page); r.push(fr[k] + ": " + M.spell(q)); } log(F[i][0], F[i][1], "|", r.join("   ")); } }
}, 80000);
