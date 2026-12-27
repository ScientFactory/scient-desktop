// clean file: type, saved, outside edit, keep typing without clicking, then Cmd+Z / redo. args: view:file...
import * as L from "./lib.mjs"; const { log } = L;
await L.run({}, async ({ page }) => { page.on("dialog",d=>d.accept());
 for(const a of process.argv.slice(2)){ const [v,n]=a.split(":"); const T=()=>v==="Visual"?L.vtext(page):L.stext(page); log("=====",v,n); await L.next(page,n,v); await L.edEnd(page,v,"First paragraph alpha."); await page.keyboard.type(" ONE",{delay:20}); await L.sleep(500); await L.saved(page,4000);
  L.outside(n,"paragraph omega.","paragraph omega. OUT"); const seen=await L.until(async()=>(await T()).includes("OUT"),6000); await L.sleep(500); log("outside edit shown after",seen,"ms | focus",(await L.active(page)).slice(0,110)); await L.shot(page,`p12-${v}-1`);
  await page.keyboard.type(" TWO",{delay:30}); await L.sleep(1500); log("  typed on:",L.d(n),"| composer",JSON.stringify(await L.composer(page))); await L.shot(page,`p12-${v}-2`);
  if(L.disk(L.f(n)).includes("TWO")){ await page.keyboard.press("Meta+z"); await L.sleep(1200); log("  Cmd+Z (own later typing):",L.d(n)); } else { if(v==="Source") await L.cmEnd(page,"First paragraph"); else await L.clickEnd(page,"First paragraph"); await page.keyboard.press("Meta+z"); await L.sleep(1200); log("  Cmd+Z:",L.d(n)); }
  await page.keyboard.press("Meta+z"); await L.sleep(1200); log("  Cmd+Z again (typing before the outside edit):",L.d(n),"| notices",JSON.stringify(await L.notices(page))); await L.shot(page,`p12-${v}-3`);
  await page.evaluate(()=>{document.querySelector(".composer-tiptap")?.editor?.commands?.clearContent?.();}); }
}, 88000);
