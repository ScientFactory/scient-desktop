// as p28 for Markdown, then what clears the notice. args: file
import * as L from "./lib.mjs"; const { log } = L; const [n]=process.argv.slice(2), F=L.f(n); L.reset(n);
await L.run({}, async ({ page }) => { await L.next(page,n,null); await L.sleep(2500); const base=L.disk(F); let k=0; const t0=Date.now();
 while(Date.now()-t0<4000){ const h=L.fs.openSync(F,"w"); const t=base.replace("alpha.","alpha. R"+k++); for(let i=0;i<t.length;i+=60000) L.fs.writeSync(h,t.slice(i,i+60000)); L.fs.closeSync(h); await L.sleep(3); }
 const snap=async(t,want)=>log(t,"|",JSON.stringify(await L.notices(page)),"| shows newest",await page.evaluate((w)=>[...document.querySelectorAll(".ProseMirror:not(.composer-tiptap)")].some(e=>e.innerText.slice(0,300).includes(w)),want)); await L.sleep(15000); await snap("15 s after last write","R"+(k-1));
 L.fs.writeFileSync(F,base.replace("alpha.","alpha. LATER")); await L.sleep(4000); await snap("one calm write +4 s","LATER"); const r=page.getByRole("button",{name:"Retry read"}); if(await r.isVisible().catch(()=>false)){ await r.click(); await L.sleep(3000); await snap("Retry read +3 s","LATER"); }
}, 60000);
