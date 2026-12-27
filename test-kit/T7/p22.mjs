// two windows, pause g ms between the last key in one and the first key in the other. args: file gaps...
import * as L from "./lib.mjs"; const { log } = L; const [n,...gs]=process.argv.slice(2);
await L.run({}, async ({ page, context }) => { await L.next(page,n,"Visual"); const p2=await context.newPage(); p2.setDefaultTimeout(8000); await p2.goto(page.url()); await L.sleep(1200); log("window 2:",await L.reopen(p2,"T7-"+L.PROJ,n,"Visual")); let i=0;
  const at=async(p,t)=>{ await p.locator(".ProseMirror.scient-latex-visual-document").getByText(t).first().click(); };
  for(const g of gs.map(Number)){ i++; await at(p2,"Fourth paragraph delta."); await at(page,"First paragraph alpha."); await page.keyboard.type(` A${i}`,{delay:15}); if(g) await L.sleep(g); await p2.keyboard.type(` B${i}`,{delay:15}); await L.sleep(2200);
   const s2=await L.status(p2), e2=(await L.vstate(p2))?.editable; log(`gap ${g} ms | w1 ${(await L.status(page)).slice(13)} | w2 ${s2.slice(13)} editable ${e2} | disk A ${L.disk(L.f(n)).includes("A"+i)} B ${L.disk(L.f(n)).includes("B"+i)}`); 
   if(e2!=="true"){ await L.shot(p2,"p22-"+g); const r=await L.choose(p2,"local"); await L.sleep(800); log("   choose my draft in w2:",r,"| disk A",L.disk(L.f(n)).includes("A"+i),"B",L.disk(L.f(n)).includes("B"+i),"| w1 shows A",(await L.vtext(page)).includes("A"+i)); if(r!=="clicked") break; } }
}, 80000);
