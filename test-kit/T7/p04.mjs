// steady typing (55 ms per key) with one outside edit in the middle. args: first-number view...
import * as L from "./lib.mjs"; const { log } = L; const [from,...vs]=process.argv.slice(2);
const T=" the quick brown fox jumps over the lazy dog and keeps going";
await L.run({}, async ({ page }) => { page.on("dialog",d=>d.accept()); let i=+from;
 for(const view of vs){ const n=`a${String(i++).padStart(2,"0")}.tex`; await L.next(page,n,view); await L.edEnd(page,view,"First paragraph alpha.");
  setTimeout(()=>L.outside(n,"paragraph omega.","paragraph omega. OUTSIDE"),1500); await page.keyboard.type(T,{delay:55}); await L.sleep(2000);
  log("===",view,n); await L.st(page,"after",n); const t=(view==="Visual"?await L.vtext(page):await L.stext(page)); log("   shown:",(t.match(/First paragraph[^\n]*/)||[""])[0]); log("   composer:",JSON.stringify(await L.composer(page)),"| focus",(await L.active(page)).slice(-60)); await L.shot(page,"p04-"+view+"-"+n.slice(0,3));
  const r=await L.choose(page,"local"); log("   choose local:",r); if(r==="clicked"){ await L.saved(page,3000); log("   disk",L.d(n)); }
  await page.evaluate(()=>{const c=document.querySelector(".composer-tiptap"); c?.editor?.commands?.clearContent?.();});
 }
}, 80000);
