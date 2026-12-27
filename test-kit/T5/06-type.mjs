// 06-type.mjs <paper> <start|middle|end>: 200 characters at 20 ms
import * as L from "./lib.mjs";
const [k, where] = process.argv.slice(2); const [title, rel] = L.PAPERS[k]; L.restore(k); const F = L.paperPath(k);
const { browser, page, errors } = await L.openApp();
await L.open(page, title, rel, 25000);
const frac = { start: 0.02, middle: 0.5, end: 0.88 }[where];
// a plain, editable paragraph of prose near the wanted place
const target = await page.evaluate((f) => {
  const pm = document.querySelector(".ProseMirror.scient-latex-visual-document");
  const ps = [...pm.querySelectorAll("p")].filter((p) => p.textContent.length > 250 && !p.closest('[contenteditable="false"]'));
  const p = ps[Math.min(ps.length - 1, Math.floor(ps.length * f))]; p.scrollIntoView({ block: "center" }); return { n: ps.length, t: p.textContent.slice(0, 50) };
}, frac);
await page.waitForTimeout(1200);
const r = await page.evaluate((t) => { const pm = document.querySelector(".ProseMirror.scient-latex-visual-document"); const p = [...pm.querySelectorAll("p")].find((x) => x.textContent.startsWith(t)); const b = p.getBoundingClientRect(); return { x: b.left + 90, y: b.top + 6 }; }, target.t);
await page.mouse.click(r.x, r.y); await page.waitForTimeout(400);
await page.evaluate(() => {
  const pm = document.querySelector(".ProseMirror.scient-latex-visual-document"); const sc = pm.closest(".scient-latex-visual-scroll");
  const w = (window.__k = { gaps: [], jumps: [], pageSwaps: 0, last: performance.now(), caret: [] }); let top = sc.scrollTop, y0;
  const tick = () => { const n = performance.now(); w.gaps.push(n - w.last); w.last = n; if (Math.abs(sc.scrollTop - top) > 2) w.jumps.push(Math.round(sc.scrollTop - top)); top = sc.scrollTop;
    const s = getSelection(); if (s.rangeCount) { const b = s.getRangeAt(0).getBoundingClientRect(); if (b.height) { if (y0 !== undefined && Math.abs(b.top - y0) > 2) w.caret.push(Math.round(b.top - y0)); y0 = b.top; } } requestAnimationFrame(tick); }; tick();
});
const text = "Stress words typed at a steady pace in a long paper so that every line wraps again and again while the page keeps up with me ".repeat(2).slice(0, 197) + "ZQZ";
const before = L.disk(F); const t0 = Date.now();
for (let i = 0; i < 100; i++) await page.keyboard.type(text[i], { delay: 20 });
await L.shot(page, `type-${k}-${where}-mid`); const pauseAt = Date.now();
for (let i = 100; i < 200; i++) await page.keyboard.type(text[i], { delay: 20 });
const sent = Date.now();
await page.waitForFunction(() => document.querySelector(".ProseMirror.scient-latex-visual-document").textContent.includes("ZQZ"), null, { timeout: 10000 }).catch(() => console.log("NOT ON SCREEN"));
const shown = Date.now();
let on = null; while (Date.now() - sent < 12000) { if (L.disk(F).includes("ZQZ")) { on = Date.now() - sent; break; } await page.waitForTimeout(30); }
await page.waitForTimeout(700);
const w = await page.evaluate(() => { const k = window.__k; const g = k.gaps.slice(2).sort((a, b) => a - b); return { frames: g.length, p95: Math.round(g[Math.floor(g.length * 0.95)]), max: Math.round(g.at(-1)), over100: g.filter((x) => x > 100).length, jumps: k.jumps.slice(0, 12), caretMoves: k.caret.slice(0, 20) }; });
await L.shot(page, `type-${k}-${where}-after`);
const after = L.disk(F); const same = after.length === before.length + 200 && after.replace(text, "") === before;
console.log(k, where, "load", L.load(), JSON.stringify(target), "| typing took", sent - t0, "ms, screen +", shown - sent, "ms, disk +", on, "ms | exact edit", same, JSON.stringify(w));
if (!same) console.log(JSON.stringify(L.lineDiff(before, after)).slice(0, 700));
console.log("  errors", JSON.stringify(L.errs(errors)));
await L.close(browser);
