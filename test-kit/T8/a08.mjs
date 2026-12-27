import * as X from "./x.mjs"; const { log } = X; const n = "hebrew-long.tex";
await X.run({}, async ({ page }) => { await X.next(page, n, "Visual"); await X.sleep(1500);
  const geo = () => page.evaluate(() => { const g = (e) => { const r = e.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom)]; }; const V = document.querySelector(".ProseMirror.scient-latex-visual-document"); return { cap: g(V.querySelector("figcaption")), table: g(V.querySelector("table")), head: g(V.querySelectorAll("h1")[1]) }; });
  log("default width", await geo()); await X.big(page); await X.sleep(1200); log("maximized", await geo());
  await X.step(page, n, "caption typed", async () => { const t = page.locator("textarea[aria-label='Table caption']").first(); await t.scrollIntoViewIfNeeded(); await t.click(); await X.key(page, "Meta+ArrowLeft"); await X.type(page, " טובה"); }, 1000); await X.shot(page, "a08-cap"); log("after caption edit", await geo());
  await X.step(page, n, "undo", async () => { await X.key(page, "Meta+z", 6); }, 1000); log(X.dn(n));
  const s = Date.now(); await page.getByRole("button", { name: "PDF", exact: true }).first().click(); await X.until(async () => page.evaluate(() => document.querySelectorAll("canvas").length > 0), 40000); await X.sleep(2500); log("PDF after", Date.now() - s, await X.status(page), JSON.stringify(await X.notices(page))); await X.shot(page, "a08-pdf");
}, 80000);
