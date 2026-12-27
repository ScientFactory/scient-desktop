// 01-load.mjs <paperKey> <shots|time> [profile]
import * as L from "./lib.mjs";
const [k, how = "shots"] = process.argv.slice(2);
const [title, rel] = L.PAPERS[k];
L.restore(k);
const { browser, page, errors } = await L.openApp();
await L.toFiles(page, title);
await L.clickLeaf(page, rel);
const t0 = Date.now();
if (how === "shots") {
  for (const s of [1, 3, 6, 12, 30]) {
    const wait = s * 1000 - (Date.now() - t0);
    if (wait > 0) await page.waitForTimeout(wait);
    if (s > 6 && (await page.evaluate(() => window.__w.ev.settled !== undefined))) { console.log("  settled before", s, "s; later shots skipped"); break; }
    await L.shot(page, `load-${k}-${String(s).padStart(2, "0")}s`);
  }
}
const ready = await L.waitReady(page, 60000 - (Date.now() - t0));
await page.waitForFunction(() => window.__w.ev.settled !== undefined, null, { timeout: 15000 }).catch(() => {});
const m = await L.marks(page);
console.log(k, how, "load", L.load(), "ready", ready, JSON.stringify(m));
const info = await page.evaluate(() => {
  const pm = document.querySelector(".ProseMirror.scient-latex-visual-document");
  const c = (s) => pm?.querySelectorAll(s).length;
  return { chars: pm?.textContent.length, blocks: pm?.childElementCount, h: pm?.scrollHeight, img: c("img"), pend: c('[data-latex-preview-state="pending"]'), states: [...(pm?.querySelectorAll("[data-latex-preview-state]") ?? [])].map((e) => e.getAttribute("data-latex-preview-state")).reduce((a, s) => (a[s] = (a[s] ?? 0) + 1, a), {}), raw: c(".scient-latex-visual-raw"), math: c(".scient-latex-math-preview"), mem: Math.round((performance.memory?.usedJSHeapSize ?? 0) / 1e6) };
});
console.log(" ", JSON.stringify(info));
// second open in the same window
if (how === "time") {
  await L.toFiles(page, title).catch(async () => {});
  await L.clickLeaf(page, rel).catch((e) => console.log("reopen click failed", String(e).slice(0, 100)));
  await L.waitReady(page, 40000);
  await page.waitForFunction(() => window.__w.ev.settled !== undefined, null, { timeout: 15000 }).catch(() => {});
  const m2 = await L.marks(page);
  console.log("  reopen", JSON.stringify(m2.ev), "longest", m2.longest);
}
await L.shot(page, `load-${k}-final-${how}`);
console.log("  status", await L.fileStatus(page), "errors", JSON.stringify(L.errs(errors)), "same", L.sha(L.paperPath(k)) === L.sha(L.pristine(k)));
await browser.close();
