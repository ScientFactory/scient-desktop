// outside edit to an included chapter while the root's Visual holds typing in it. args: wait-ms
import * as L from "./lib.mjs"; const { log } = L; const wait=+process.argv[2]; const tag="p06-"+wait;
const M=L.FX+"multi/", P=L.FX+"pristine/multi/", I="chapters/intro.tex"; L.fs.cpSync(P,M,{recursive:true,force:true});
const dd=(t)=>{ const o={}; for(const x of ["main.tex",I,"chapters/methods.tex"]){ const q=L.lineDiff(L.disk(P+x),L.disk(M+x)); if(q.length) o[x]=q.map(e=>e.line+": "+e.after); } log("  disk",t,JSON.stringify(o)); };
const S=async(p,t)=>{ log(t,"|",await L.status(p),"| editable",(await L.vstate(p))?.editable,"| rec",await L.rec(p),"|",JSON.stringify(await L.notices(p))); dd(t); };
await L.run({}, async ({ page }) => { page.on("dialog",d=>d.accept());
  await L.open(page,"T7-multi","main.tex","Visual"); await L.sleep(800); await L.clickEnd(page,"and a second citation"); await page.keyboard.type(" ONE",{delay:30}); await L.sleep(wait);
  L.fs.writeFileSync(M+I,L.disk(M+I).replace("Opening text","OUTSIDE Opening text")); await L.sleep(2200); await S(page,"after outside"); await L.shot(page,tag+"-1");
  await page.locator(".ProseMirror.scient-latex-visual-document").getByText("We integrate").first().click(); await page.keyboard.type("METH",{delay:30}); await L.sleep(1200); await S(page,"typed in another chapter"); log("  composer",JSON.stringify(await L.composer(page)));
  await L.mode(page,"Source"); await S(page,"root Source"); await L.shot(page,tag+"-2");
  await page.getByRole("button",{name:"New tab"}).first().click(); await L.sleep(500); const files=page.getByRole("button",{name:"Files",exact:true}).first(); if(await files.isVisible().catch(()=>false)) await files.click(); else log("  New tab did nothing"); await L.sleep(600);
  if(!(await page.locator(`[role="treeitem"]`).first().isVisible().catch(()=>false))) await page.getByRole("button",{name:"Show files"}).first().click(); await L.sleep(400);
  const dir=page.locator(`[role="treeitem"][data-item-path="chapters"], [role="treeitem"][data-item-path="chapters/"]`).first(); if((await dir.getAttribute("aria-expanded"))!=="true") await dir.click(); await L.sleep(300);
  await page.locator(`[role="treeitem"][data-item-path="${I}"]`).first().click(); await L.sleep(2500); await S(page,"chapter tab"); await L.shot(page,tag+"-3"); const r=await L.choose(page,"local"); log("  choose my draft:",r); if(r==="clicked"){ await L.sleep(800); await S(page,"chosen"); }
  else { const src=await L.stext(page); log("  chapter source shows ONE",src.includes("ONE"),"OUTSIDE",src.includes("OUTSIDE")); }
  await page.getByRole("button",{name:"main.tex",exact:true}).last().click().catch(()=>log("  no main tab")); await L.sleep(800); await L.mode(page,"Visual"); await S(page,"back at root Visual"); await L.shot(page,tag+"-4");
}, 75000);
