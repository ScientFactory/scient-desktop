import * as L from "./lib.mjs"; const { log } = L; const n="simple.tex",F=L.f(n);
// args: view(Visual|Source) wait-ms outside(0|1)
const [view="Visual",wait="100",out="0"]=process.argv.slice(2); const profile="/private/tmp/sclx/T7-profile-"+process.pid; const tag=`20-${view}-${wait}-${out}`;
L.reset(n);
const rec=(page)=>page.evaluate(()=>{const e=document.querySelector(".scient-latex-visual-recovery");return e?e.innerText.replace(/\s+/g," "):null;});
await L.run({profile}, async ({ page }) => {
  await L.open(page, "T7-main", n, view); await (view==="Visual"?L.clickEnd:L.cmEnd)(page,"First paragraph alpha.");
  await page.keyboard.type(" crash text here",{delay:15}); await L.sleep(+wait); log("closing; status", await L.status(page)); 
}, 40000);
log("on disk at close:",L.dn(n)); if(out==="1") L.outside(n,"paragraph omega.","paragraph omega. OUT");
await L.run({profile}, async ({ page }) => {
  log(await L.reopen(page,"T7-main",n,view)); await L.sleep(1000);
  const txt=view==="Visual"?await L.vtext(page):await L.stext(page); log("reopened; text shown:",txt.includes("crash text here"),"| recovery bar:",await rec(page)); await L.state(page,"reopened"); await L.shot(page,tag); await L.sleep(1500); log("disk",L.dn(n));
  if(await rec(page)){ await page.locator(".scient-latex-visual-recovery button:visible").first().click(); await L.sleep(400); await L.shot(page,tag+"-cmp"); await page.getByRole("button",{name:"Use recovered"}).click(); await L.sleep(1500); await L.saved(page); log("used:",L.dn(n)); await page.reload(); await L.sleep(5000); await L.ready(page,view); log("after use + reload, offered again?",await rec(page),await L.status(page)); }
}, 60000);
