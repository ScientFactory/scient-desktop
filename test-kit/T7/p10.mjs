// failed saves in T7-lab. args: case:file ...
import * as L from "./lib.mjs"; const { log } = L; const D=L.FX+L.PROJ; const lock=(n,v)=>{ if(v){L.fs.chmodSync(L.f(n),0o444);L.fs.chmodSync(D,0o555);} else {L.fs.chmodSync(D,0o755); if(n) L.fs.chmodSync(L.f(n),0o644);} };
await L.run({}, async ({ page }) => { page.on("dialog",d=>d.accept());
 for(const a of process.argv.slice(2)){ const [c,n]=a.split(":"); lock(null,false); L.reset(n); const src=c.startsWith("src"), v=src?"Source":"Visual"; log("=====",c,n);
  await L.next(page,n,v);
  if(c==="ro"){ L.fs.chmodSync(L.f(n),0o444); await L.edEnd(page,v,"First paragraph alpha."); await page.keyboard.type(" ONE",{delay:20}); await L.sleep(2500); log("file mode now",(L.fs.statSync(L.f(n)).mode&0o777).toString(8)); await L.st(page,"0444 file, writable folder",n); await L.shot(page,"p10-ro"); L.fs.chmodSync(L.f(n),0o644); continue; }
  if(c==="srcvis"){ await L.mode(page,"Visual"); await L.mode(page,"Source"); }
  lock(n,true); await L.edEnd(page,v,"First paragraph alpha."); await page.keyboard.type(" ONE",{delay:20}); await L.sleep(1800); await L.st(page,"failing",n); await L.shot(page,"p10-"+c+"-1");
  if(c==="visout"){ await L.sleep(4500); await L.st(page,"6.5 s of failure",n); await L.shot(page,"p10-visout"); }
  if(c==="vislong"){ for(let q=0;q<4;q++){ await L.sleep(3500); log("  "+(q+1)*3.5+"s more:",await L.status(page),JSON.stringify(await L.notices(page))); } await L.shot(page,"p10-vislong-2"); }
  if(c.endsWith("cmds")||c==="srcvis"){ await page.keyboard.press("Meta+s"); await L.sleep(900); await L.st(page,"Cmd+S",n); await page.keyboard.press("Meta+s"); await L.sleep(700); await page.keyboard.type(" TWO",{delay:20}); await L.sleep(500); log("  still accepts typing",(src?await L.stext(page):await L.vtext(page)).includes("TWO"),"composer",JSON.stringify(await L.composer(page))); await L.shot(page,"p10-"+c+"-2"); }
  if(src){ const l=async()=>(await L.stext(page)).split("\n")[7]; await page.keyboard.press("Meta+z"); await L.sleep(500); log("  Cmd+Z in Source:",await l(),JSON.stringify((await L.notices(page)).filter(x=>/istory/.test(x)))); await page.keyboard.press("Meta+Shift+z"); await L.sleep(300); log("  redo:",await l()); }
  lock(n,false); const w=await L.until(()=>L.disk(L.f(n)).includes("ONE"),c.endsWith("cmds")||c==="srcvis"?12000:c==="visout"?34000:8000); await L.st(page,`writable again; saved by itself after ${w} ms`,n);
  if(w<0){ await page.keyboard.press("Meta+s"); await L.sleep(1200); log("  Cmd+S now saves:",L.disk(L.f(n)).includes("ONE")); const r=page.getByRole("button",{name:"Retry"}).first(); if(await r.isVisible().catch(()=>false)){ await r.click(); await L.sleep(1500); await L.st(page,"Retry pressed",n); } }
 }
}, 88000); lock(null,false);
