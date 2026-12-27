import * as X from "./x.mjs"; const { log } = X; const n = "crlf-umap.tex";
await X.run({}, async ({ page }) => { X.reset(n); const e = () => JSON.stringify(X.eol(X.f(n))); const t = Date.now(); await X.next(page, n, "Visual"); await X.until(() => page.evaluate(() => { const v = document.querySelector(".ProseMirror.scient-latex-visual-document"); return v?.isContentEditable && !v.closest("[inert]") && v.innerText.length > 2000; }), 20000); log("ready", Date.now() - t, e(), X.dn(n)); await X.big(page); await X.sleep(800);
  const S = async (name, fn) => { await X.step(page, n, name, fn, 900); log("    ", e()); };
  await S("type + Enter + new paragraph", async () => { await X.click(page, "Dimension reduction plays an important role", { end: true }); await X.type(page, " QQ"); });
  await S("new paragraph", async () => { await X.click(page, "comparisons in section", { end: true }).catch(() => X.click(page, "seeks to produce", { end: true })); await X.key(page, "Enter"); await X.type(page, "RR "); });
  await S("bold provide", async () => { await X.click(page, "provide", { count: 2 }); const s = await X.sel(page); await X.key(page, "Meta+b"); return s; }); await S("unbold", async () => { await X.key(page, "Meta+b"); });
  await S("undo all", async () => { await X.key(page, "Meta+z", 15); }); log("undo ->", X.dn(n)); await X.shot(page, "c02-umap");
}, 90000);
