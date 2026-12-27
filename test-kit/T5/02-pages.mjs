// 02-pages.mjs <paperKey> p1 p2 ... : maximised panel, screenshots of the given Visual pages plus an inventory
import * as L from "./lib.mjs";
const [k, ...pages] = process.argv.slice(2);
const [title, rel] = L.PAPERS[k];
const { browser, page, errors } = await L.openApp({ height: 1250 });
const T=Date.now(); const lg=(x)=>console.log(((Date.now()-T)/1000).toFixed(1)+"s", x);
lg("ready " + (await L.open(page, title, rel, 25000)));
await page.getByRole("button", { name: "Maximize panel" }).first().click().catch(() => {});
await page.waitForTimeout(1500); lg("maximised");
const inv = await page.evaluate(() => {
  const pm = document.querySelector(".ProseMirror.scient-latex-visual-document");
  const raws = [...pm.querySelectorAll(".scient-latex-visual-raw")].map((e) => ({ t: e.textContent.replace(/\s+/g, " ").slice(0, 70), clipped: e.scrollHeight - e.clientHeight, n: e.textContent.length }));
  const un = [...pm.querySelectorAll('[data-latex-preview-state="unavailable"]')].map((e) => e.textContent.slice(0, 80));
  const heads = [...pm.querySelectorAll("h1,h2,h3")].map((e) => e.textContent.replace(/\s+/g, " ").slice(0, 60));
  return { raws, un, heads: heads.slice(0, 60) };
});
console.log(k, "raw blocks", inv.raws.length, "raw chars", inv.raws.reduce((a, r) => a + r.n, 0));
const seen = {}; for (const r of inv.raws) { const c = r.t.slice(0, 40); seen[c] = (seen[c] ?? 0) + 1; }
console.log(Object.entries(seen).slice(0, 45).map(([t, n]) => `${n}x ${t}`).join("\n"));
console.log("unavailable", JSON.stringify(inv.un), "\nheads", JSON.stringify(inv.heads));
console.log("notices", await page.evaluate(() => [...document.querySelectorAll("[role=status],[role=alert]")].map((e) => e.innerText.trim()).filter(Boolean).join(" | ").slice(0, 600)));
lg("inventory");
const box = page.locator('input[aria-label*="age"]').first();
for (const p of pages) {
  await box.fill(p); await box.press("Enter"); await page.waitForTimeout(1500);
  await L.shot(page, `page-${k}-${p.padStart(3, "0")}`); lg("page " + p);
}
console.log("errors", JSON.stringify(L.errs(errors)));
await browser.close();
