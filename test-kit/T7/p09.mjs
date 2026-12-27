// the whole browser ends N ms after the last key. args: view how(quit|sigkill) first delays...
import * as L from "./lib.mjs"; import { execFileSync } from "node:child_process"; const { log } = L; const [view,how,from,...ds]=process.argv.slice(2);
const T=process.env.T7T||" abcdefghijklmnopqrstuvwxyz0123", KD=+(process.env.T7D||30); const kept=(s)=>{ let k=0; for(let i=1;i<=T.length;i++) if((s||"").includes("alpha."+T.slice(0,i))) k=i; return k; };
const profile="/private/tmp/sclx/T7-profile-q"+process.pid; const hard=setTimeout(()=>{log("TIME LIMIT");process.exit(2);},100000);
let app=await L.fastApp({profile}); let i=+from;
try { for(const w of ds.map(Number)){ const n=`a${String(i++).padStart(2,"0")}.tex`; let p=app.page; p.setDefaultTimeout(8000); 
  await L.next(p,n,view); await L.edEnd(p,view,"First paragraph alpha."); await p.keyboard.type(T,{delay:KD}); if(w) await L.sleep(w); const url=p.url();
  if(how==="quit") await app.browser.close(); else { const pid=execFileSync("pgrep",["-f",`chrome-headless-shell.*--user-data-dir=${profile}`],{encoding:"utf8"}).trim().split("\n")[0]; process.kill(+pid,"SIGKILL"); await app.browser.close().catch(()=>{}); await L.sleep(500); }
  const dAt=kept(L.disk(L.f(n))); app=await L.fastApp({profile}); const q=app.page; q.setDefaultTimeout(8000); await q.goto(url); 
  const back=await L.until(async()=>(await q.getByRole("button",{name:"Rename "+n}).isVisible().catch(()=>false)),6000); if(back<0){ await L.open(q,"T7-"+L.PROJ,n,view); log("  (opened by hand)"); }
  await L.until(async()=>((view==="Visual"?await L.vtext(q):await L.stext(q))||"").length>20,6000); await L.sleep(1200); q.__opened=true;
  const shown=kept(view==="Visual"?await L.vtext(q):await L.stext(q)); const bar=await L.rec(q); let off=0; if(bar){ await q.locator(".scient-latex-visual-recovery button:visible").first().click().catch(()=>{}); await L.sleep(400); off=kept(await q.locator(".scient-latex-visual-recovery-panel").innerText().catch(()=>"")); }
  await L.shot(q,`p09-${view}-${how}-${w}`);
  log(`${view} ${how} wait ${w} ms | on disk at end ${dAt} | after reopen: shown ${shown}, offered ${off}, disk ${kept(L.disk(L.f(n)))} | LOST ${T.length-Math.max(shown,off,kept(L.disk(L.f(n))))} of ${T.length} | ${(await L.status(q)).slice(13,40)}`);
} } catch(e){ log("ERR",String(e).slice(0,300)); } finally { clearTimeout(hard); await app.browser.close().catch(()=>{}); L.fs.rmSync(profile,{recursive:true,force:true}); }
