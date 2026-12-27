// incidental: a citation chip is clicked, then End, then typing
import * as L from "./lib.mjs"; const { log } = L; const M=L.FX+"multi/", P=L.FX+"pristine/multi/", I="chapters/intro.tex"; 
const df=()=>JSON.stringify(L.lineDiff(L.disk(P+I),L.disk(M+I)).map(e=>e.line+": "+e.after));
await L.run({}, async ({ page }) => { L.fs.cpSync(P,M,{recursive:true,force:true}); await L.open(page,"T7-multi","main.tex","Visual"); await L.sleep(800);
  const V=page.locator(".ProseMirror.scient-latex-visual-document"); const para=V.locator("p").filter({hasText:"and a second citation"}).first();
  const sel=()=>page.evaluate(()=>{const s=getSelection(); return {type:s.type, text:s.toString().slice(0,60), picked:[...document.querySelectorAll(".ProseMirror-selectednode")].map(e=>e.textContent.slice(0,40))};});
  await V.getByText("and a second citation").first().click(); log("after the harness click",JSON.stringify(await sel())); await page.keyboard.press("End"); log("after End",JSON.stringify(await sel())); await page.keyboard.type(" ONE",{delay:30}); await L.sleep(2500); log("typed after End:",df()); await L.shot(page,"p07-1");
  await page.keyboard.press("Meta+z"); await L.sleep(1500); log("Cmd+Z:",df());
  // plain route: click at the first word of the paragraph
  const b=await para.boundingBox(); await page.mouse.click(b.x+30,b.y+b.height/2); log("click in the words",JSON.stringify(await sel())); await page.keyboard.press("End"); await page.keyboard.type(" TWO",{delay:30}); await L.sleep(2500); log("typed after End:",df());
  // chip text of a chapter conflict
  await page.keyboard.type(" X"); L.fs.writeFileSync(M+I,L.disk(M+I).replace("Opening text","OUTSIDE Opening text")); await L.sleep(1800); const c=page.getByText("Save failed").first(); if(await c.isVisible().catch(()=>false)){ await c.hover(); await L.sleep(800); log("hover on Save failed:",await page.evaluate(()=>[...document.querySelectorAll("[role=tooltip],[data-slot*=tooltip],[data-slot*=popup]")].map(e=>e.innerText).filter(Boolean))); await L.shot(page,"p07-hover"); } else log("no chip",await L.status(page));
}, 60000);
