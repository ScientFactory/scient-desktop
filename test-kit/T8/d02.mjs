import * as X from "./x.mjs"; const { log } = X; const n = "fig.tex";
const geo = (page) => page.evaluate(() => JSON.stringify([...document.querySelectorAll(".ProseMirror.scient-latex-visual-document figure")].map((f) => { const r = f.getBoundingClientRect(), c = f.querySelector("figcaption")?.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom), c && Math.round(c.top)]; })));
await X.run({}, async ({ page }) => { await X.next(page, n, "Visual"); await X.sleep(3000); log("default panel", await geo(page)); await X.shot(page, "d02-default"); await X.big(page); await X.sleep(2500); log("max", await geo(page));
  await X.click(page, "Figures", { end: true }); await X.sleep(1500); log("after a click", await geo(page)); const h = await page.evaluate(() => document.querySelector(".ProseMirror.scient-latex-visual-document figure").outerHTML.replace(/\s+/g, " ").slice(0, 900)); log(h);
  await X.step(page, n, "type in heading", async () => { await X.type(page, " X"); }); log("after an edit", await geo(page)); await X.shot(page, "d02-edit");
  await X.step(page, n, "undo", async () => { await X.key(page, "Meta+z", 4); });
  await page.getByRole("button", { name: "PDF", exact: true }).first().click(); await X.sleep(8000); log("PDF", JSON.stringify(await X.notices(page))); await X.shot(page, "d02-pdf"); await X.mode(page, "Visual"); await X.sleep(3000); log("back", await geo(page)); await X.shot(page, "d02-back");
}, 80000);
