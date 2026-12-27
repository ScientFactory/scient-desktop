import * as X from "./x.mjs"; const { log } = X; const n = "TheATLASJulyPaper.tex";
await X.run({}, async ({ page }) => { await X.open(page, "T8-atlas", n, "Visual"); await X.until(() => page.evaluate(() => { const v = document.querySelector(".ProseMirror.scient-latex-visual-document"); return v?.isContentEditable && !v.closest("[inert]") && v.innerText.length > 3000; }), 30000); await X.big(page); await X.sleep(1500);
  const p = await X.pt(page, "For the VBF process", { end: true }); log("target", JSON.stringify(p)); await X.click(page, "For the VBF process", { end: true }); const path = []; let last; const b = X.disk(X.f(n));
  for (let i = 0; i < 160; i++) { await page.keyboard.type("lorem ipsum "[i % 12]); await X.sleep(12); const c = await X.caret(page); if (last && c?.x != null && (Math.abs(c.y - last.y) > 40 || Math.abs(c.x - last.x) > 150)) path.push([i, last.x, last.y, "->", c.x, c.y]); if (c?.x != null) last = c; }
  log("jumps", JSON.stringify(path)); await X.sleep(1800); log(X.delta(b, X.disk(X.f(n))), await X.status(page)); await X.shot(page, "m04-atlas"); await X.key(page, "Meta+z", 12); await X.sleep(1800); log("undo", X.disk(X.f(n)) === b);
}, 80000);
