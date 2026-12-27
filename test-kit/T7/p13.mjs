// fast typing: 2,000 characters at 15 ms, then a 500 burst at 0 ms. args: view file
import * as L from "./lib.mjs"; const { log } = L; const [view,n]=process.argv.slice(2);
let t=""; for(let i=0;t.length<2000;i++) t+=` w${i}`; t=t.slice(0,2000); let b=""; for(let i=0;b.length<500;i++) b+=` q${i}`; b=b.slice(0,500).trimEnd();
await L.run({}, async ({ page }) => { await L.next(page,n,view); const F=L.f(n); await L.edEnd(page,view,"First paragraph alpha."); const line=(i)=>L.disk(F).split("\n")[i];
  // in-page counter of typed keys, so that status, typed count and disk are compared at the same moment
  await page.evaluate(()=>{ window.__k=0; addEventListener("keydown",e=>{ if(e.key.length===1) window.__k++; },true); });
  let lie=[],n0=0,maxLag=0,go=true; const t0=Date.now(); const poll=(async()=>{ while(go){ const d=line(7).length-22; const [k,s]=await page.evaluate(()=>[window.__k,document.querySelector("[aria-label^='File status']")?.getAttribute("aria-label")]).catch(()=>[0,""]); n0++; maxLag=Math.max(maxLag,k-d); if(s==="File status: Saved"&&k-d>12) lie.push([Date.now()-t0,k,d]); await L.sleep(100); } })();
  await page.keyboard.type(t,{delay:15}); const ty=Date.now()-t0; go=false; await poll; const w=await L.until(()=>line(7)==="First paragraph alpha."+t,8000); log(view,"2000 chars in",ty,"ms (",(ty/2000).toFixed(1),"ms per key ) | on disk complete after",w,"ms | exact",line(7)==="First paragraph alpha."+t,"len",line(7).length-22,"| largest lag",maxLag,"chars | samples",n0,"| Saved shown while behind:",lie.length,JSON.stringify(lie.slice(0,6)));
  await L.shot(page,"p13-"+view); await L.sleep(500);
  await L.edEnd(page,view,"Fourth paragraph delta."); const t1=Date.now(); await page.keyboard.type(b); log("burst of",b.length,"in",Date.now()-t1,"ms"); const w2=await L.until(()=>L.disk(F).includes("Fourth paragraph delta."+b+"\n"),8000); log("burst exact after",w2,"ms | other lines untouched",L.d(n).length<6000&&L.lineDiff(L.disk(L.pris(n)),L.disk(F)).map(e=>e.line).join()); log(await L.status(page));
}, 88000);
