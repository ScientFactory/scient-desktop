// two windows on one file. args: file
import * as L from "./lib.mjs"; const { log } = L; const [n,n2]=process.argv.slice(2);
await L.run({}, async ({ page, context }) => { await L.next(page,n,"Visual"); const p2=await context.newPage(); p2.setDefaultTimeout(8000); await p2.goto(page.url()); await L.sleep(1500); log("window 2:",await L.reopen(p2,"T7-"+L.PROJ,n,"Visual"));
  await page.bringToFront(); await L.clickEnd(page,"First paragraph alpha."); await page.keyboard.type(" WIN1",{delay:20}); await L.saved(page,4000); log("1 typed; window 2 shows it after",await L.until(async()=>(await L.vtext(p2)).includes("WIN1"),5000),"ms");
  await p2.bringToFront(); await L.clickEnd(p2,"Closing paragraph omega."); await p2.keyboard.type(" WIN2",{delay:20}); await L.saved(p2,4000); log("2 typed; window 1 shows it after",await L.until(async()=>(await L.vtext(page)).includes("WIN2"),5000),"ms |",L.d(n));
  await page.bringToFront(); await page.keyboard.press("Meta+z"); await L.sleep(1200); log("Cmd+Z in window 1:",L.d(n),await L.status(page));
  // quick alternation: type in 1, at once in 2
  await L.clickEnd(page,"Third paragraph gamma."); await page.keyboard.type(" A1",{delay:15}); await p2.bringToFront(); await L.clickEnd(p2,"Fourth paragraph delta."); await p2.keyboard.type(" A2",{delay:15}); await L.sleep(2500); log("alternated within",L.d(n)); 
  for(const [w,p] of [["w1",page],["w2",p2]]){ log(w,await L.status(p),"editable",(await L.vstate(p))?.editable,"rec",await L.rec(p),JSON.stringify(await L.notices(p)),"| shows A1",(await L.vtext(p)).includes("A1"),"A2",(await L.vtext(p)).includes("A2")); await L.shot(p,"p17-"+w); }
}, 80000);
