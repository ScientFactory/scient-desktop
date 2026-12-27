import * as L from "./lib.mjs"; const { log } = L; const n="other.tex",F=L.f(n),R=L.f("renamed.tex"); const act=process.argv[2]; // delete|rename, clean|dirty
const dirty=process.argv[3]==="dirty"; L.reset(n); try{L.fs.unlinkSync(R);}catch{}
await L.run({}, async ({ page }) => {
  await L.open(page, "T7-main", n, "Visual"); await L.clickEnd(page,"First paragraph alpha."); if(dirty) await page.keyboard.type(" KEEP",{delay:15});
  act==="delete"?L.fs.unlinkSync(F):L.fs.renameSync(F,R); for(let i=0;i<3;i++){await L.sleep(1000); await L.state(page,act+i);} await L.shot(page,`24-${act}-${process.argv[3]}`); log("exists again?",L.fs.existsSync(F),await L.vstate(page));
  await page.keyboard.type(" MORE",{delay:20}); await L.sleep(2500); await L.state(page,"typed on"); log("exists?",L.fs.existsSync(F),L.fs.existsSync(F)?L.dn(n):"","visual has MORE",(await L.vtext(page))?.includes("MORE"),"composer",await L.composer(page)); await L.shot(page,`24-${act}-${process.argv[3]}-typed`);
  log((await L.buttons(page)).slice(9).join(" ; "));
  if(!L.fs.existsSync(F)){ if(act==="rename") L.fs.renameSync(R,F); else L.fs.copyFileSync(L.pris(n),F); await L.sleep(3000); await L.state(page,"file back"); log(L.dn(n),await L.vstate(page)); await L.shot(page,`24-${act}-${process.argv[3]}-back`); }
}, 50000);
