import * as X from "./x.mjs"; const { log } = X; const dark = process.argv[2] === "dark"; const n = "structure.tex";
await X.run({ dark }, async ({ page }) => { X.reset(n); await X.next(page, n, "Visual"); await X.sleep(2500); log("overlaps default", JSON.stringify(await X.overlaps(page))); await X.big(page); await X.sleep(1500); log("overlaps max", JSON.stringify(await X.overlaps(page)));
  let i = 0; for (const y of [0, 700, 1400, 2100, 2800, 3500]) { await X.scrollTo(page, y); await X.sleep(700); await X.crop(page, "d05" + (dark ? "-dark-" : "-") + i++, { x: 400, y: 160, width: 960, height: 760 }); }
  log("same", X.hash(X.f(n)) === X.hash(X.pris(n)));
  if (!dark) { await X.step(page, n, "edit", async () => { await X.click(page, "Paragraph before the first display", { end: true }); await X.type(page, " zz"); }); log("overlaps after an edit", JSON.stringify(await X.overlaps(page))); }
}, 60000);
