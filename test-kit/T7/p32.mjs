// Markdown, outside rewrites of the SAME line while typing; then what brings saving back. args: file, number of rewrites
import * as L from "./lib.mjs"; const { log } = L; const [n,cnt="1"]=process.argv.slice(2), F=L.f(n); L.reset(n);
const vt=(p)=>p.evaluate(()=>[...document.querySelectorAll(".ProseMirror:not(.composer-tiptap)")].map(e=>e.innerText).join("\n")); const z=()=>(L.disk(F).match(/z/g)||[]).length;
await L.run({}, async ({ page }) => { page.on("dialog",d=>{ log("DIALOG",d.message()); d.accept(); }); await L.next(page,n,null); await L.until(async()=>(await vt(page)).includes("alpha"),6000); await page.locator(".ProseMirror:not(.composer-tiptap)").getByText("First paragraph alpha.").first().click(); await L.sleep(200);
 let k=0; const tl=[]; let lz=-1; const t0=Date.now(); const pv=setInterval(()=>{ const c=z(); if(c!==lz){ lz=c; tl.push([Date.now()-t0,c]); } },40); const iv=setInterval(()=>{ if(k<+cnt) L.fs.writeFileSync(F,L.disk(F).replace(/First paragraph( X\d+)?/,`First paragraph X${k++}`)); },700);
 await page.keyboard.type("z".repeat(60),{delay:80}); clearInterval(iv); const e=Date.now()-t0; const w=await L.until(()=>z()===60,45000); log("rewrites",k,"typing ended",e,"| all on disk after",w,"| disk letters over time [ms,count]",JSON.stringify(tl.slice(0,40)));
 const snap=async(t)=>log(t,"| on disk",z(),"| screen",((await vt(page)).match(/z/g)||[]).length,"| notices",JSON.stringify(await L.notices(page)),"|",await L.status(page)); await snap("45 s later"); await L.shot(page,"p30-"+n.slice(0,3));
 if(w<0){ await page.keyboard.type("z"); await L.sleep(3000); await snap("one more key +3 s"); if(z()<61){ await page.keyboard.press("Meta+s"); await L.sleep(3000); await snap("Cmd+S +3 s"); } }
 await page.reload(); await L.sleep(5000); await snap("window reloaded"); log("disk",JSON.stringify(L.disk(F).slice(0,200))); await L.shot(page,"p30-"+n.slice(0,3)+"-reload"); clearInterval(pv);
}, 110000);
