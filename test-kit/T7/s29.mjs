import * as L from "./lib.mjs"; const { log } = L; const n="other.tex",F=L.f(n); L.reset(n);
await L.run({}, async ({ page }) => {
  await L.open(page,"T7-main",n,"Visual"); await L.clickEnd(page,"First paragraph alpha."); await page.keyboard.type(" KEEP",{delay:15}); L.fs.unlinkSync(F); await L.sleep(2500); await L.state(page,"deleted");
  L.fs.copyFileSync(L.pris(n),F); for(let i=0;i<5;i++){ await L.sleep(2000); log("back +"+(2*(i+1))+"s",await L.status(page),L.dn(n)); if(L.dn(n)!=="IDENTICAL") break; }
  await L.clickEnd(page,"Closing paragraph omega."); await page.keyboard.type(" Z",{delay:15}); await L.sleep(2500); log("after another key",await L.status(page),L.dn(n)); await L.shot(page,"29-back");
}, 50000);
