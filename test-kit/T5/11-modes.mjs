// 11-modes.mjs <paper...>: Visual > Source > Split > Visual > PDF > Visual, wait, hash of every source
import * as L from "./lib.mjs";
const { browser, page, errors } = await L.openApp();
for (const k of process.argv.slice(2)) {
  const [title, rel, d] = L.PAPERS[k]; L.restoreAll(d); const b = L.snap(`${L.FX}/${d}`);
  await L.open(page, title, rel, 25000); const st = [];
  for (const m of ["Source", "Split", "Visual", "PDF", "Visual"]) { const t = Date.now(); await L.setMode(page, m).catch((e) => st.push(m + " CLICK FAILED")); st.push(`${m} ${Date.now() - t}`); if (m === "PDF") { await page.waitForTimeout(3000); await L.shot(page, `modes-${k}-pdf`); st.push(await page.evaluate(() => { const t = document.body.innerText; return (/(Build failed|could not[^\n]{0,80}|not built[^\n]{0,60}|Rebuild[^\n]{0,30})/i.exec(t) ?? ["-"])[0]; })); } }
  await page.waitForTimeout(9000); console.log(k, st.join(" | "), "| changed:", L.changes(b, L.snap(`${L.FX}/${d}`)).join(";;") || "none", "|", await L.fileStatus(page));
}
await page.waitForTimeout(3000); console.log(JSON.stringify(L.errs(errors))); await L.close(browser);
