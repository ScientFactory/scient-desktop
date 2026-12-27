// Right-edge click zone: which pixels at the right of a formula put the caret at its start?
import { run, open, F, log, wait, focused, shot, P, fs } from "./lib.mjs";
import { mk, caseIndex } from "./cases.mjs";
const t = String.raw;
mk("edge.tex", t`\usepackage{amsmath}`, [t`$E=mc^2$ and`, t`$a+b$ and`, t`$x$ and`, t`$\frac{a}{b}$ and`, t`$f(x)$ and`, t`$\alpha+\beta_1$ and`].map((x, i) => "Case " + i + ": formula " + x + " words."));
const max = process.argv[2] === "max";
await run({}, async ({ page }) => {
  await open(page, "T4-main", "edge.tex", 3000);
  if (max) { await page.getByRole("button", { name: "Maximize panel" }).first().click(); await wait(page, 2500); }
  const box = (i) => page.evaluate((i) => { const V=".node-latexInlineMath, .node-latexDisplayMath"; const root=document.querySelector(".ProseMirror.scient-latex-visual-document"); const e=[...root.querySelectorAll(V)].filter((e)=>!e.parentElement.closest(V))[i]; const r=e.getBoundingClientRect(); return {x:r.x,y:r.y,w:r.width,h:r.height}; }, i);
  for (let n = 0; n < 6; n++) {
    const i = await caseIndex(page, n); let b = await box(i); const out = [];
    for (const dx of max ? [-6, -4, -3, -2, -1, 0.5] : [-4, -3, -2, -1, 0.5]) {
      await page.getByText("words.").nth(n).click(); await wait(page, 250); b = await box(i);
      await page.mouse.click(b.x + b.w + dx, b.y + b.h / 2); await wait(page, 450); const q = await focused(page); out.push(dx + "px:" + (q.before === undefined ? "text" : q.before + "‸" + q.after)); }
    log(n, "w=" + b.w.toFixed(1), out.join("   "));
  }
  await shot(page, "edge" + (max ? "-max" : ""));
}, 70000);
