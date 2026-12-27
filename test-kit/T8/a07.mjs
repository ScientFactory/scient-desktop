import * as X from "./x.mjs"; const { log } = X; const n = "hebrew-long.tex";
const rects = (page) => page.evaluate(() => { const s = getSelection(); return s.rangeCount ? [...s.getRangeAt(0).getClientRects()].filter(r => r.width > 1).map((r) => [Math.round(r.left), Math.round(r.right), Math.round(r.top)]).slice(0, 12) : []; });
await X.run({}, async ({ page }) => { await X.next(page, n, "Visual"); await X.big(page); await X.sleep(400);
  const grab = async (name) => { const s = await X.sel(page); await X.key(page, "Meta+c"); await X.sleep(200); log(name, "| sel", JSON.stringify(s), "| clip", JSON.stringify(await X.clip(page)), "| highlight", JSON.stringify(await rects(page))); };
  await X.click(page, "כוללת מי", { end: true }); for (let i = 0; i < 22; i++) await X.key(page, "Shift+ArrowLeft", 1, 30); await grab("Shift+Left 22 from מי|לה over Transformer"); await X.shot(page, "a07-sel1");
  await X.click(page, "סוגר"); for (let i = 0; i < 24; i++) await X.key(page, "Shift+ArrowLeft", 1, 30); await grab("Shift+Left over ( ) and math"); await X.shot(page, "a07-sel2");
  await X.click(page, "קצרה", { count: 2 }); await grab("double-click"); await X.click(page, "Transf", { count: 2 }); await grab("double-click English");
  await X.click(page, "המשפט.", { end: false, nth: 2 }); await X.key(page, "Shift+Meta+ArrowLeft"); await grab("Shift+Cmd+Left"); await X.click(page, "קצרה"); await X.key(page, "Shift+ArrowDown"); await grab("Shift+Down into the list");
  // mouse drag from Hebrew over English
  const a = await X.pt(page, "מילה", { end: false }), b = await X.pt(page, "באנגלית", { end: true }); await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 12 }); await page.mouse.up(); await grab("mouse drag מילה..באנגלית");
  const S = (name, fn) => X.step(page, n, name, fn, 1000);
  const cap = page.locator(X.V + " figcaption").first(); await cap.scrollIntoViewIfNeeded(); log("caption html", (await cap.innerHTML()).replace(/\s+/g, " ").slice(0, 500));
  await S("caption: click, Cmd+Left, type", async () => { const bb = await cap.boundingBox(); const t = await page.evaluate(() => { const w = document.createTreeWalker(document.querySelector("figcaption"), 4); while (w.nextNode()) { const i = w.currentNode.data.indexOf("לדוגמה"); if (i >= 0) { const r = document.createRange(); r.setStart(w.currentNode, i); r.setEnd(w.currentNode, i + 6); const b = r.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; } } }); await page.mouse.click(t.x, t.y); await X.sleep(250); await X.key(page, "Meta+ArrowLeft"); await X.type(page, " טובה"); });
  await S("numeric cell: click end, type", async () => { await X.click(page, "1.0"); await X.key(page, "Meta+ArrowLeft"); const c = await X.caret(page); await X.type(page, " מטר"); return c.ctx; });
  await S("cell: Tab then type Hebrew", async () => { await X.key(page, "Tab"); await X.type(page, "גמא"); }); await X.shot(page, "a07-table");
}, 80000);
