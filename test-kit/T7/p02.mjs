// what the author gets, by the time between the last key and the outside write. args: view first-file-number delays...
import * as L from "./lib.mjs"; const { log } = L; const [view,from,...ds]=process.argv.slice(2);
await L.run({}, async ({ page }) => { page.on("dialog",d=>d.accept()); let i=+from;
 for(const w of ds.map(Number)){ const n=`a${String(i++).padStart(2,"0")}.tex`; await L.next(page,n,view); await L.edEnd(page,view,"First paragraph alpha."); await page.keyboard.type(" ONE",{delay:30}); await L.sleep(w);
  const had=L.disk(L.f(n)).includes("ONE"), s0=await L.status(page); L.outside(n,"paragraph omega.","paragraph omega. OUTSIDE"); await L.sleep(2000); log("=== delay",w,n,"| status at write",s0.slice(13,50),"| disk already had ONE",had); await L.st(page,"after 3 s",n); await L.shot(page,`p02-${view}-${w}`); const c=i%2?"disk":"local"; const r=await L.choose(page,c); if(r!=="no choice shown"){ await L.saved(page,3000); await L.st(page,`choose ${c}: ${r}`,n); log("   Visual/Source shows ONE",/ONE/.test(view==="Visual"?await L.vtext(page):await L.stext(page)),"OUTSIDE",/OUTSIDE/.test(view==="Visual"?await L.vtext(page):await L.stext(page))); } }
}, 85000);
