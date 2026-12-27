// just under 2 MiB: reach Source (direct DOM click, long limits), type, time the save. args: file
import * as L from "./lib.mjs"; const { log } = L; const [n]=process.argv.slice(2);
await L.run({}, async ({ page }) => { L.reset(n); await L.next(page,n,null).catch(e=>log("open:",String(e).slice(0,120))); page.setDefaultTimeout(100000); const t=Date.now(); const s=()=>((Date.now()-t)/1000).toFixed(1)+"s";
 await page.evaluate(()=>[...document.querySelectorAll("button")].filter(b=>b.textContent.trim()==="Source"&&b.getBoundingClientRect().width>0)[0]?.click()); log("Source clicked",s()); const w=await L.until(async()=>(await L.stext(page).catch(()=>"")).length>20,100000); log("Source text shown after",w,s(),"|",await L.status(page),JSON.stringify(await L.notices(page))); await L.shot(page,"p35-1"); if(w<0) return;
 await page.locator("diffs-container [data-line]").filter({hasText:"First paragraph alpha."}).first().click(); await page.keyboard.press("Meta+ArrowRight");
 for(const x of ["ONE","TWO"]){ const k=Date.now(); await page.keyboard.type(" S"+x,{delay:15}); const e=Date.now(); const d=await L.until(()=>L.disk(L.f(n)).includes(" S"+x),40000); log(x,"typing took",e-k,"| on disk",d,"ms after |",await L.status(page),JSON.stringify(await L.notices(page))); if(d<0) break; await L.sleep(800); } log("diff",L.d(n)); await L.shot(page,"p35-2");
}, 200000);
