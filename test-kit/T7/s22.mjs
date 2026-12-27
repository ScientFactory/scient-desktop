import * as L from "./lib.mjs"; const { log } = L; const n="simple.tex",F=L.f(n); const view=process.argv[2]||"Visual";
L.reset(n); let t=""; for(let i=0;t.length<(+process.argv[3]||2000);i++) t+=` w${i}`; const line=()=>L.disk(F).split("\n")[7];
await L.run({}, async ({ page }) => {
  await L.open(page, "T7-main", n, view); await L.edEnd(page,view,"First paragraph alpha.");
  await L.sample(page); let lie=0,checks=0; const iv=setInterval(async()=>{ try{ const s=await L.status(page); if(s==="File status: Saved"){ checks++; const vis=view==="Visual"?await L.vtext(page):await L.stext(page); const a=(vis.match(/alpha\.[^\n]*/)||[""])[0].trimEnd(), d=line().slice(16).trimEnd(); if(d.length<a.length-24) lie++; } }catch{} },300);
  let prog=[]; const pv=setInterval(()=>prog.push(line().length),1500); const t0=Date.now(); await page.keyboard.type(t,{delay:8}); const ty=Date.now()-t0; const w=await L.saved(page,8000); await L.sleep(700); clearInterval(iv); clearInterval(pv); log("disk line length every 1.5 s while typing",prog.join(" "));
  log(view,"2000 chars typed in",ty,"ms, saved after",w,"exact:",line()==="First paragraph alpha."+t,"len",line().length,"| Saved shown while disk clearly behind:",lie,"of",checks); const s=await L.samples(page); log("status changes",s.length,JSON.stringify(s.slice(0,14)));
  await L.edEnd(page,view,"Fourth paragraph delta."); const b=t.slice(0,Math.min(1500,t.length)).replace(/w/g,"q"); const t1=Date.now(); await page.keyboard.type(b); log("burst typed in",Date.now()-t1); await L.sleep(200); await L.saved(page,8000); await L.sleep(700);
  const l2=L.disk(F).split("\n")[17]; log("burst exact:",l2==="Fourth paragraph delta."+b,l2.length); await L.shot(page,"22-"+view);
}, 75000);
