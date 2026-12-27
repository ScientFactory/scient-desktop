import * as X from "./x.mjs"; const { log } = X; const n = "hebrew-long.tex";
await X.run({}, async ({ page }) => { await X.next(page, n, "Visual"); await X.big(page); await X.sleep(800); await X.shot(page, "a02-max");
  // arrows across a line with Hebrew, English, number, math
  await X.click(page, "פסקה קצרה", { end: true }); const c0 = await X.caret(page); await X.key(page, "ArrowLeft"); const c1 = await X.caret(page); await X.key(page, "ArrowRight", 2); const c2 = await X.caret(page); log("short para: start", c0, "Left", c1, "Right x2", c2);
  await X.key(page, "Home"); log("Home", await X.caret(page)); await X.key(page, "End"); log("End", await X.caret(page));
  await X.click(page, "מילה ", { end: false }); const tr = []; for (let i = 0; i < 24; i++) { const c = await X.caret(page); tr.push([c.x, c.ctx]); await X.key(page, "ArrowLeft"); } log("Left through 'Transformer'", JSON.stringify(tr));
  await X.click(page, "סוגריים ", { end: false }); const tm = []; for (let i = 0; i < 26; i++) { const c = await X.caret(page); tm.push([c.x, c.y, c.ctx]); await X.key(page, "ArrowLeft"); } log("Left through (כך) and math", JSON.stringify(tm)); log(X.d(n));
}, 80000);
