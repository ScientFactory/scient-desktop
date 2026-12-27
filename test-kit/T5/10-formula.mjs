// one formula edit alone per listed formula, fresh window; then what Source shows
import * as L from "./lib.mjs";
const [k, ...ns] = process.argv.slice(2); const [title, rel, d] = L.PAPERS[k]; const D = `${L.FX}/${d}`; L.restoreAll(d);
const { browser, page, errors } = await L.openApp({ width: 1700, height: 1000 });
await L.open(page, title, rel, 25000); let last;
for (const n of ns) {
  const b = L.snap(D);
  const r = await page.evaluate((n) => { const m = [...document.querySelectorAll(".ProseMirror.scient-latex-visual-document p .scient-latex-math-preview")].filter((e) => !e.closest(".scient-latex-visual-raw"))[n]; if (!m) return null; m.scrollIntoView({ block: "center" }); const b = m.getBoundingClientRect(); return { x: b.right - 2, y: b.top + b.height / 2, around: m.closest("p").textContent.slice(0, 50) }; }, +n);
  if (!r) { console.log(k, n, "none"); continue; }
  await page.waitForTimeout(500); await page.mouse.click(r.x, r.y); await page.waitForTimeout(500); await page.keyboard.press("End"); await page.keyboard.type("+9"); await page.waitForTimeout(3000);
  console.log(k, "formula", n, "|", r.around, "|", L.changes(b, L.snap(D)).join(" ;; ") || "NO CHANGE", "|", await L.fileStatus(page), "|", (await L.notice(page)).slice(0, 160)); last = n;
  if (/not reached/.test(await L.fileStatus(page))) {
    await page.keyboard.press("Escape"); await page.waitForTimeout(1500); console.log("  after Escape:", await L.fileStatus(page));
    await L.setMode(page, "Source"); await page.waitForTimeout(1500); await L.shot(page, `formula-${k}-${n}-source`); console.log("  in Source:", await L.fileStatus(page), "|", (await L.notice(page)).slice(0, 200));
    await L.setMode(page, "Visual"); await page.waitForTimeout(4000); console.log("  back in Visual:", await L.fileStatus(page), "| +9 on page:", await page.evaluate(() => /\+\s*9/.test(document.querySelector(".ProseMirror.scient-latex-visual-document")?.textContent ?? ""))); await L.shot(page, `formula-${k}-${n}-back`); break;
  }
}
console.log(JSON.stringify(L.errs(errors))); await L.close(browser);
