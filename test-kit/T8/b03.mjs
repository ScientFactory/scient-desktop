import * as X from "./x.mjs"; const { log } = X; let k = 0;
await X.run({}, async ({ page }) => { let first = true;
 for (const [c, ins, wait, at] of [["menu, pause, end", "Display math", 1500, "Closing paragraph here."], ["Alt+= at once, end", "alt", 0, "Closing paragraph here."], ["Alt+= pause, end", "alt", 1500, "Closing paragraph here."], ["menu, pause, middle", "Display math", 1500, "continues on a second line."], ["Alt+= pause, middle", "alt", 1500, "continues on a second line."], ["aligned, pause", "Aligned equations", 1500, "continues on a second line."]]) { const n = "eq" + ++k + ".tex";
  await X.next(page, n, "Visual"); if (first) { await X.big(page); await X.tools(page); first = false; }
  await X.click(page, at, { end: true }); const a = X.disk(X.f(n)); if (ins === "alt") await X.key(page, "Alt+="); else await X.menu(page, "Math", new RegExp("^" + ins)); await X.sleep(150 + wait); const mid = X.disk(X.f(n));
  await X.type(page, "z+1"); await X.settle(page, n, 1100); log(c, "| before typing", X.delta(a, mid), "| typed", X.delta(mid, X.disk(X.f(n)))); }
}, 85000);
