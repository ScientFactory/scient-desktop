// 13-peek.mjs <file...> of T5-edge: opens each, reports what is shown, screenshot, hash
import * as L from "./lib.mjs";
const { browser, page, errors } = await L.openApp();
for (const f of process.argv.slice(2)) {
  await L.toFiles(page, "T5-edge"); await L.clickLeaf(page, f); const r = await L.waitReady(page, 9000); await page.waitForTimeout(1200);
  const i = await page.evaluate(() => { const pm = document.querySelector(".ProseMirror.scient-latex-visual-document"); const vis = (e) => e.getBoundingClientRect().width > 0; const right = [...document.querySelectorAll("button")].filter((b) => vis(b) && b.getBoundingClientRect().left > 950).map((b) => (b.getAttribute("aria-label") || b.innerText).trim()); return { visual: pm ? pm.innerText.replace(/\s+/g, " ").slice(0, 260) : null, editable: pm?.contentEditable, source: document.querySelector(".cm-content")?.innerText.slice(0, 60) ?? null, modes: right.filter((x) => /^(Source|Split|Visual|PDF|Open Source|Retry.*)$/.test(x)).join(","), foot: [...document.querySelectorAll("div,p,span")].filter((e) => !e.children.length && vis(e) && e.getBoundingClientRect().left > 950 && /could not|cannot|too large|read-only|truncat|empty|unavailable|error|preparing/i.test(e.textContent) && e.textContent.length < 220).map((e) => e.textContent.trim()).slice(0, 4) }; });
  console.log(f, "| ready", r, "|", JSON.stringify(i), "| same", L.sha(`${L.FX}/edge/${f}`) === L.sha(`${L.FX}/_pristine/edge/${f}`)); await L.shot(page, "peek-" + f.replace(/\W/g, "-"));
}
console.log(JSON.stringify(L.errs(errors))); await L.close(browser);
