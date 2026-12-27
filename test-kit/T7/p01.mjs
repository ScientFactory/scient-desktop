// outside edit while Visual holds unsaved typing: every way out. arg: which exit
import * as L from "./lib.mjs"; const { log } = L; let N=+process.argv[2], n; 

const st=async(p,t)=>{ log(t,"|",await L.status(p),"| editable",JSON.stringify(await L.vstate(p)),"| rec",await L.rec(p),"|",JSON.stringify(await L.notices(p))); log("   disk",L.d(n)); };
await L.run({}, async ({ page }) => {
  page.on("dialog",d=>{log("DIALOG",d.type(),d.message());d.accept();});
  let first=true; for(const how of process.argv.slice(3)){ n=`a${String(N++).padStart(2,"0")}.tex`; L.reset(n); log("=====",how); await L.next(page,n,"Visual"); first=false; await L.clickEnd(page,"First paragraph alpha.");
  await page.keyboard.type(" ONE",{delay:30}); L.outside(n,"paragraph omega.","paragraph omega. OUTSIDE");
  await L.sleep(2500); await st(page,"after outside"); await L.shot(page,"p01-"+how+"-1");
  if(how==="look"){ // hover & open every message
    for(const t of ["Save failed","The source changed elsewhere"]) { const e=page.getByText(t).first(); if(await e.isVisible().catch(()=>false)){ await e.click(); await L.sleep(700); await L.shot(page,"p01-look-"+t.slice(0,4)); log("popup",await page.evaluate(()=>[...document.querySelectorAll("[role=dialog],[role=menu],[role=tooltip],[data-slot*=popup]")].map(e=>e.innerText.slice(0,500)))); await page.keyboard.press("Escape"); await L.sleep(300);} }
    log((await L.buttons(page)).join(" ; "));
    await L.sleep(8000); await st(page,"8 s later");
  }
  if(how==="keys"){ for(const k of ["Meta+z","Meta+s"]){ await page.locator(".ProseMirror.scient-latex-visual-document").getByText("First paragraph").first().click(); await page.keyboard.press(k); await L.sleep(1500); await st(page,k);} await page.keyboard.type(" TWO",{delay:30}); await L.sleep(1500); await st(page,"typed TWO"); log("composer:",await L.composer(page),"| focus",await L.active(page)); await L.shot(page,"p01-keys-2"); }
  if(how==="source"){ await L.mode(page,"Source"); await st(page,"Source"); log("source shows ONE",(await L.stext(page)).includes("ONE"),"OUTSIDE",(await L.stext(page)).includes("OUTSIDE")); await L.shot(page,"p01-source-2"); await L.cmEnd(page,"Fourth paragraph delta."); await page.keyboard.type(" SRC",{delay:30}); await L.sleep(2500); await st(page,"typed in Source"); await L.mode(page,"Visual"); await st(page,"back in Visual"); log("Visual text SRC",(await L.vtext(page)).includes("SRC"),"ONE",(await L.vtext(page)).includes("ONE")); await L.shot(page,"p01-source-3"); await L.mode(page,"Source"); await L.mode(page,"PDF"); await L.mode(page,"Visual"); await st(page,"after PDF round trip"); }
  if(how==="reload"||how==="close"||how==="switch"){
    if(how==="reload"){ const b=(await L.buttons(page)).filter(x=>/reload/i.test(x)); log("reload-like buttons",b.join(";")); await page.getByRole("button",{name:/^Reload/}).first().click({timeout:3000}).catch(()=>log("no Reload button")); await L.sleep(2000); await st(page,"in-app Reload"); await page.reload(); await L.sleep(5000); await L.ready(page,"Visual"); await st(page,"page reload"); }
    if(how==="close"){ await page.getByRole("button",{name:"Close "+n}).click(); await L.sleep(500); await L.open(page,"T7-main",n,"Visual"); await st(page,"closed + reopened"); }
    if(how==="switch"){ await L.another(page,"other.tex","Visual"); await L.sleep(500); await L.another(page,n,"Visual"); await st(page,"other file and back"); }
    await L.shot(page,"p01-"+how+"-2"); log("Visual text ONE",(await L.vtext(page))?.includes("ONE"),"OUTSIDE",(await L.vtext(page))?.includes("OUTSIDE"));
    if(await L.rec(page)){ await page.locator(".scient-latex-visual-recovery button:visible").first().click(); await L.sleep(600); await L.shot(page,"p01-"+how+"-3cmp"); log("panel",await page.locator(".scient-latex-visual-recovery-panel").innerText().catch(()=>null)); await page.getByRole("button",{name:"Use recovered"}).click(); await L.sleep(2500); await st(page,"Use recovered"); await L.shot(page,"p01-"+how+"-4used"); await page.keyboard.press("Meta+z"); await L.sleep(1500); await st(page,"Cmd+Z after it"); }
  }
 }
}, 85000);
