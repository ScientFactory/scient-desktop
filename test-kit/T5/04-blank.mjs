// blank page census: for each block, height vs own text; pages with no text at all
import * as L from "./lib.mjs";
const k = process.argv[2]; const [title, rel] = L.PAPERS[k];
const { browser, page } = await L.openApp({ width: 1700, height: 1000 });
await L.open(page, title, rel, 25000);
const box = page.locator('input[aria-label*="age"]').first();
const r = await page.evaluate(() => {
  const pm = document.querySelector(".ProseMirror.scient-latex-visual-document");
  const o = pm.getBoundingClientRect(); const z = o.height / pm.scrollHeight;
  const bl = [...pm.children].map((e, i) => { const b = e.getBoundingClientRect(); return { i, top: (b.top - o.top) / z, h: b.height / z, cls: e.className?.toString().slice(0, 60), tag: e.tagName, t: e.textContent.replace(/\s+/g, " ").slice(0, 70), n: e.textContent.length }; });
  const gaps = [];
  for (let i = 1; i < bl.length; i++) { const g = bl[i].top - (bl[i - 1].top + bl[i - 1].h); if (g > 1500) gaps.push({ gap: Math.round(g), after: bl[i - 1], before: bl[i] }); }
  return { H: pm.scrollHeight, tall: bl.filter((b) => b.h > 2500).map((b) => ({ ...b, h: Math.round(b.h), top: Math.round(b.top) })).slice(0, 12), gaps: gaps.slice(0, 5) };
});
console.log(k, JSON.stringify(r, null, 0));
const find = []; for (const p of (process.argv[3] ?? "").split(",").filter(Boolean)) { await box.fill(p); await box.press("Enter"); await page.waitForTimeout(700);
  find.push([p, await page.evaluate(() => { const s = new Set(); for (let y = 200; y < innerHeight - 50; y += 25) for (const x of [0.55, 0.7, 0.85]) { const r = document.caretRangeFromPoint(innerWidth * x, y); const e = r?.startContainer; if (e?.nodeType === 3 && e.parentElement.closest(".ProseMirror")) { const q = e.parentElement.getBoundingClientRect(); if (q.top < y + 30 && q.bottom > y - 30) s.add(e.textContent.slice(0, 20)); } } return [...s].slice(0, 2); })]); }
console.log(find.map((f) => f[0] + ":" + (f[1].length ? f[1][0] : "BLANK")).join(" | "));
await L.close(browser);
