import * as L from "./lib.mjs"; const { log } = L;
L.reset("simple.tex");
await L.run({}, async ({ page }) => {
  await L.open(page, "T1-main", "simple.tex", "Source");
  log(await page.evaluate(() => { const out=[]; const walk=(r,p)=>{ for(const e of r.querySelectorAll("*")){ if(e.shadowRoot) {out.push("shadow "+p+e.tagName); walk(e.shadowRoot,p+e.tagName+">");} if((e.isContentEditable&&!e.parentElement?.isContentEditable)||e.tagName==="TEXTAREA") out.push(p+e.tagName+"."+String(e.className).slice(0,80)+" ce="+e.getAttribute("contenteditable")+" role="+e.getAttribute("role")+" "+(e.textContent||"").slice(0,50)); } }; walk(document,""); return out; }));
  log(await page.getByText("Fourth paragraph delta.").evaluateAll(es=>es.map(e=>e.outerHTML.slice(0,200)+" <<< "+e.parentElement?.outerHTML.slice(0,200))));
}, 60000);
