import * as L from "./lib.mjs";
await L.run({}, async ({ page }) => {
  for (const n of ["hebrew-long.tex", "hebrew.tex"]) {
    await L.next(page, n, "Visual"); await L.sleep(3000);
    await L.shot(page, "a01-" + n); L.log(n, await L.status(page), L.d(n));
    L.log(await page.evaluate(() => { const v = document.querySelector(".ProseMirror.scient-latex-visual-document"); return JSON.stringify([...v.querySelectorAll("p,h1,h2,h3,li,td,th,figcaption,.math-node,table")].slice(0, 30).map((e) => { const c = getComputedStyle(e), r = e.getBoundingClientRect(); return [e.tagName, String(e.className).slice(0, 40), c.direction, c.textAlign, Math.round(r.left), Math.round(r.right), e.textContent.slice(0, 24)]; }), null, 0); }));
  }
});
