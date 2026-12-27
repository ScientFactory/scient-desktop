// math_0211159: what is shown where formulas are missing, then edits in formulas that are shown
import * as X from "./x.mjs"; import * as M from "./m.mjs"; const { fs, log, sleep } = X; const t = String.raw; const file = X.FX + "math0211159/main.tex";
await X.run({}, async ({ page }) => {
  fs.copyFileSync(X.FX.replace("/T9/", "/_arxiv/") + "math_0211159/main.tex", file); await X.open(page, "T9-math0211159", "main.tex", "Visual"); await X.until(async () => (await M.maths(page).catch(() => [])).length > 20, 40000); await X.big(page); await sleep(1500);
  const all = await M.maths(page); log("formulas", all.length, "display", all.filter((m) => m.kind === "D").length);
  log("kinds of blocks:", JSON.stringify(await page.evaluate(() => { const o = {}; for (const c of document.querySelector(".ProseMirror.scient-latex-visual-document").children) { const k = c.tagName + "." + String(c.className).split(" ").slice(0, 2).join("."); o[k] = (o[k] ?? 0) + 1; } return o; })));
  const raw = await page.evaluate(() => { const v = document.querySelector(".ProseMirror.scient-latex-visual-document"); return [...v.children].filter((e) => /\\(frac|int|nabla|cF|triangle|begin)/.test(e.innerText)).map((e) => [e.className.slice(0, 60), e.innerText.length, e.innerText.replace(/\s+/g, " ").slice(0, 110)]); }); log("blocks with raw LaTeX visible:", raw.length, JSON.stringify(raw.slice(0, 8)));
  const p = await M.X_pt?.(page) ?? null; const i = all.findIndex((m) => /g_\{ij\}/.test(m.src ?? "")); if (i >= 0) { await M.scrollM(page, i); await sleep(800); await X.shot(page, "r2-a"); }
  await page.evaluate(() => { const v = document.querySelector(".ProseMirror.scient-latex-visual-document"); [...v.children].find((e) => /\\(frac|int|nabla|cF)/.test(e.innerText))?.scrollIntoView({ block: "start" }); }); await sleep(900); await X.shot(page, "r2-raw");
  log(JSON.stringify(all.filter((m) => (m.src ?? "").length > 12).slice(20, 80).map((m) => m.kind + ":" + m.src.replace(/\s+/g, " ").slice(0, 60))));
}, 90000);
