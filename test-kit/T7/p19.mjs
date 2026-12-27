// leave the editor within N ms of the last key. args: act:view:wait:file  (act: file | tab | panel | mode)
import * as L from "./lib.mjs"; const { log } = L; 
await L.run({}, async ({ page }) => { page.on("dialog",d=>{log("dialog");d.accept();}); let i=0; for(const a of process.argv.slice(2)){ const [act,view,wait,n]=a.split(":"), F=L.f(n), w="K"+(++i); await L.next(page,n,view); await L.edEnd(page,view,"Fourth paragraph delta."); 
  if(act==="file"&&!(await page.locator(`[role="treeitem"]`).first().isVisible().catch(()=>false))){ await page.getByRole("button",{name:"Show files"}).first().click(); await L.sleep(400); await L.edEnd(page,view,"Fourth paragraph delta."); }
  await page.keyboard.type(" "+w,{delay:15}); if(+wait) await L.sleep(+wait); const st=(await L.status(page)).slice(13,45);
  if(act==="file") await page.locator('[role="treeitem"][data-item-path="mixed.tex"]').first().click(); else if(act==="tab") await page.getByRole("button",{name:"Close "+n}).last().click(); else if(act==="panel") await page.getByRole("button",{name:"Toggle right panel"}).click(); else await page.getByRole("button",{name:view==="Visual"?"Source":"Visual",exact:true}).first().click();
  const t=await L.until(()=>L.disk(F).includes(w),5000); if(act==="mode"){ await L.sleep(800); const s=view==="Visual"?await L.stext(page):await L.vtext(page); log(a,"| before:",st,"| on disk after",t,"ms | other view shows it",s.includes(w),"|",await L.status(page)); await page.keyboard.press("Meta+z"); await L.sleep(100); }
  else { log(a,"| before:",st,"| on disk after",t,"ms |",L.d(n)); if(t<0) await L.shot(page,"p19-"+a.replace(/:/g,"-")); if(act==="panel"){ await page.getByRole("button",{name:"Toggle right panel"}).click(); await L.sleep(700); } }
 } }, 88000);
