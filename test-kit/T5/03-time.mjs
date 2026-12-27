// 03-time.mjs <paper>: cold open, first accepted key, idle work, reopen
import * as L from "./lib.mjs";
const k = process.argv[2]; const [title, rel] = L.PAPERS[k]; L.restore(k);
const { browser, page, errors } = await L.openApp();
await L.toFiles(page, title); await L.clickLeaf(page, rel);
const ready = await L.waitReady(page, 25000);
let p = await L.para(page), hops = 0;
while (!p && hops++ < 6) { await page.mouse.move(1200, 600); await page.mouse.wheel(0, 500); await page.waitForTimeout(250); p = await L.para(page); }
let typed = null, at = null;
if (p) {
  await page.mouse.click(p.x, p.y); const t = Date.now(); await page.keyboard.type("Q7Q");
  await page.waitForFunction(() => document.querySelector(".ProseMirror.scient-latex-visual-document").textContent.includes("Q7Q"), null, { timeout: 6000 }).then(() => { typed = Date.now() - t; }).catch(() => {});
  at = await page.evaluate(() => +((performance.now() - window.__w.t0) / 1000).toFixed(2));
  for (let i = 0; i < 3; i++) await page.keyboard.press("Backspace");
}
await page.waitForFunction(() => window.__w.ev.settled !== undefined, null, { timeout: 9000 }).catch(() => {});
const m = await L.marks(page);
const cdp = await page.context().newCDPSession(page); await cdp.send("Performance.enable");
const met = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((x) => [x.name, x.value]));
const a = await met(); await page.waitForTimeout(3000); const b = await met();
console.log(k, "load", L.load(), "ready", ready, JSON.stringify(m.ev), "blocked", m.blockedMs, "longest", m.longest, "| typed", typed, "ms, done at", at, "| idle task s/3s", (b.TaskDuration - a.TaskDuration).toFixed(2), "layouts", b.LayoutCount - a.LayoutCount);
await L.toFiles(page, title); await L.clickLeaf(page, rel);
const r2 = await L.waitReady(page, 20000);
console.log("  reopen ready", r2, "| status", await L.fileStatus(page), "| same", L.sha(L.paperPath(k)) === L.sha(L.pristine(k)), JSON.stringify(L.errs(errors)));
await L.close(browser);
