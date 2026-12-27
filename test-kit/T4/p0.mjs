import { run, open, fileStatus, shot, wait, log } from "./lib.mjs";
await run({}, async ({ page }) => {
  await open(page, "T4-main", "macros.tex");
  await shot(page, "p0-open");
  log(await fileStatus(page));
  log(await page.evaluate(() => { const r=document.querySelector(".ProseMirror.scient-latex-visual-document"); return r.outerHTML.replace(/<svg.*?<\/svg>/gs,"<svg/>").replace(/style="[^"]*"/g,"").slice(0,5000); }));
  log(await page.evaluate(() => [...document.querySelectorAll("math-field")].length+" "+[...document.querySelectorAll("[data-math-reading-view],.scient-latex-visual-inline-math,.scient-latex-visual-display-math")].map(e=>e.className+"|"+(e.getAttribute("aria-label")||"")+"|"+JSON.stringify(Object.assign({},e.dataset))).slice(0,8).join("\n")));
}, 70000);
