// Where do clicks land? Clicks each formula at several x fractions and prints the caret.
import { run, open, F, log, wait, focused } from "./lib.mjs";
import { caseIndex } from "./cases.mjs";
await run({}, async ({ page }) => {
  await open(page, "T4-main", process.argv[2], 4000);
  const box = (i) => page.evaluate((i) => { const V=".node-latexInlineMath, .node-latexDisplayMath"; const root=document.querySelector(".ProseMirror.scient-latex-visual-document"); const e=[...root.querySelectorAll(V)].filter((e)=>!e.parentElement.closest(V))[i]; e.scrollIntoView({block:"center"}); const q=(s,r=e)=>{const x=r.querySelector(s)?.getBoundingClientRect(); return x&&[x.x,x.y,x.width,x.height].map(v=>+v.toFixed(1))}; const r=e.getBoundingClientRect(); return {node:[r.x,r.y,r.width,r.height].map(v=>+v.toFixed(1)), preview:q(".scient-latex-math-preview"), svg:q(".scient-latex-math-preview svg"), mf:q("math-field"), html:e.querySelector(".scient-latex-math-preview")?.innerHTML.slice(0,160), sr: !!e.querySelector(".scient-latex-math-preview")?.shadowRoot}; }, i);
  for (const n of process.argv[3].split(",").map(Number)) {
    const i = await caseIndex(page, n); let b = await box(i); log(n, JSON.stringify(b));
    for (const fx of [0.05, 0.5, 0.8, 0.95, 1.05]) { await page.mouse.click(b.node[0]+b.node[2]*fx, b.node[1]+b.node[3]/2); await wait(page,600); const q=await focused(page); console.log("  ", fx, q.before===undefined?"text "+q.active:q.before+"‸"+q.after); b=await box(i); }
    await page.keyboard.press("Escape"); await wait(page,200);
  }
}, 60000);
