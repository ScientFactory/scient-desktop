// each of the unclear ViT edits alone, in a fresh file state, with whole-project comparison
import * as L from "./lib.mjs";
const [title, rel, d] = L.PAPERS.vit; const D = `${L.FX}/${d}`; L.restoreAll(d);
const { browser, page, errors } = await L.openApp({ width: 1700, height: 1000 });
await L.open(page, title, rel, 25000);
const spot = (t) => page.evaluate((t) => { const pm = document.querySelector(".ProseMirror.scient-latex-visual-document"); const p = [...pm.querySelectorAll("p")].find((x) => x.textContent.includes(t)); p.scrollIntoView({ block: "center" }); const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT); while (w.nextNode()) { const i = w.currentNode.data.indexOf(t); if (i >= 0) { const r = document.createRange(); r.setStart(w.currentNode, i); r.setEnd(w.currentNode, i + t.length); const b = r.getClientRects()[0]; return { x: b.left, r: b.right, y: b.top + b.height / 2 }; } } }, t);
async function step(name, act) { const b = L.snap(D); await act(); await page.waitForTimeout(3500); const c = L.changes(b, L.snap(D)); console.log(name, "|", c.join(" ;; ") || "NO CHANGE", "|", await L.fileStatus(page), "|", await L.notice(page), "| on page:", await page.evaluate(() => /Added sentence/.test(document.querySelector(".ProseMirror.scient-latex-visual-document").textContent))); }
await step("add sentence", async () => { const s = await spot("larger datasets"); await page.mouse.click(s.r - 1, s.y); await page.keyboard.press("End"); await page.keyboard.type(" Added sentence.", { delay: 15 }); });
await step("bold alone", async () => { const s = await spot("dominant"); await page.mouse.dblclick((s.x + s.r) / 2, s.y); await page.keyboard.press("Meta+b"); });
await step("delete 2 words", async () => { const s = await spot("Inspired by the Transformer"); await page.mouse.click(s.x + 1, s.y); for (let i = 0; i < 2; i++) await page.keyboard.press("Alt+Shift+ArrowRight"); await page.keyboard.press("Backspace"); });
await L.shot(page, "vit-retest"); console.log(JSON.stringify(L.errs(errors))); await L.close(browser);
