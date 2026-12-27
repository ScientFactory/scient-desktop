import * as L from "./lib.mjs"; const { log } = L; const n="simple.tex",F=L.f(n);
// what (closetab|hidepanel) view wait
await L.run({}, async ({ page }) => { page.on("dialog",d=>{log("dialog",d.message());d.accept();}); let i=0;
 for(const s of process.argv.slice(2)){ const [act,view,wait]=s.split(","); L.reset(n); const w="CT"+(++i);
  await L.open(page,"T7-main",n,view==="md"?undefined:view); await L.edEnd(page,view,"Fourth paragraph delta."); await page.keyboard.type(" "+w,{delay:15}); await L.sleep(+wait); const st=await L.status(page);
  if(act==="closetab") await page.getByRole("button",{name:"Close "+n}).last().click(); else await page.getByRole("button",{name:"Toggle right panel"}).click();
  const t=await L.until(()=>L.disk(F).includes(w),7000); log(s,"| status before:",st.slice(13,60),"| on disk after",t,"ms"); await L.shot(page,"33-"+act+view+wait); log("  messages:",JSON.stringify(await L.notices(page)), "toasts",await page.evaluate(()=>[...document.querySelectorAll("[data-sonner-toast],[role=alert],[data-slot*=toast]")].map(e=>e.innerText.slice(0,120))));
  if(act==="closetab") { await L.open(page,"T7-main",n,view); } else { await page.getByRole("button",{name:"Toggle right panel"}).click(); await L.sleep(600); await L.ready(page,view);} await L.sleep(1500);
  log("  back: shown",(view==="Visual"?await L.vtext(page):await L.stext(page)).includes(w),"offered",await L.rec(page),"disk",L.disk(F).includes(w),await L.status(page)); 
  if(await L.rec(page)){ await L.shot(page,"33-offer"); await page.locator(".scient-latex-visual-recovery button:visible").first().click(); await page.getByRole("button",{name:"Discard"}).filter({visible:true}).first().click(); await L.sleep(400);} await L.sleep(500); await page.getByRole("button",{name:"Close "+n}).last().click(); await L.sleep(800); }
}, 85000);
