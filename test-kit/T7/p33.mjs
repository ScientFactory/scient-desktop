// review A finding 9: chapter typed in the root's Visual: type, pause, type, Cmd+S at once, then crash/reload. args: gap-before-save-ms, "dark"?
import * as L from "./lib.mjs"; const { log } = L; const [gap="60",dk]=process.argv.slice(2);
const M=L.FX+"multi/", P=L.FX+"pristine/multi/", I="chapters/intro.tex"; L.fs.cpSync(P,M,{recursive:true,force:true});
await L.run({dark:dk==="dark"}, async ({ page }) => { page.on("dialog",d=>d.accept()); await L.open(page,"T7-multi","main.tex","Visual"); await L.sleep(800);
 await L.clickEnd(page,"and a second citation"); await page.keyboard.type(" AAA",{delay:30}); await L.sleep(320); await page.keyboard.type(" BBB",{delay:20}); await L.sleep(+gap); await page.keyboard.press("Meta+s"); const w=await L.until(()=>L.disk(M+I).includes("BBB"),6000); await L.sleep(1500);
 log("saved after",w,"|",await L.status(page),"| disk",JSON.stringify(L.lineDiff(L.disk(P+I),L.disk(M+I)))); log("stored drafts",JSON.stringify(await page.evaluate(()=>Object.keys(localStorage).filter(k=>/latex-visual-draft/.test(k)&&/multi|intro|main/.test(k)).map(k=>k.replace(/\0/g,"|").slice(-60)+" AAA:"+/AAA/.test(localStorage[k])+" BBB:"+/BBB/.test(localStorage[k])))));
 await L.shot(page,"p33"+(dk?"-dark":"")); await page.reload(); await L.sleep(3500); await L.until(async()=>(await L.vtext(page))?.includes("BBB"),12000); await L.sleep(1500); log("reopened: offered",await L.rec(page),"|",await L.status(page),"|",JSON.stringify(await L.notices(page))); await L.shot(page,"p33-reopen"+(dk?"-dark":""));
}, 70000);
