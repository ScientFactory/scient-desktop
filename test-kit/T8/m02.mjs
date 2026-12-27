import * as X from "./x.mjs"; const { log } = X; const n = "structure.tex";
await X.run({}, async ({ page }) => { await X.next(page, n, "Visual"); await X.big(page); await X.tools(page); await X.sleep(1000);
  const cap = page.locator(X.V + " figcaption"); log("captions", await cap.count()); const S = (a, f) => X.step(page, n, a, f, 900);
  await S("caption missing figure", async () => { await cap.first().scrollIntoViewIfNeeded(); await cap.first().click(); await X.key(page, "Meta+ArrowRight"); await X.type(page, " Cap"); });
  await S("label", async () => { const l = page.getByLabel("Figure reference label").first(); const v = await l.inputValue(); await l.fill("fig:two"); await X.key(page, "Enter"); return v; });
  await S("tikz click", async () => { const t = page.locator(X.V + " .scient-latex-tikz, " + X.V + " [class*=tikz]").first(); await t.scrollIntoViewIfNeeded(); await t.click(); await X.sleep(500); return page.evaluate(() => [...document.querySelectorAll("button")].filter((b) => { const r = b.getBoundingClientRect(); return r.width && r.top > 160 && r.left > 270; }).map((b) => (b.getAttribute("aria-label") || b.textContent).trim().slice(0, 40))); }); await X.shot(page, "m02-tikz");
  log(JSON.stringify(X.disk(X.f(n)).split("\n").filter((l) => /fig:/.test(l))));
}, 60000);
