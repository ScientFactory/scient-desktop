import * as L from "./lib.mjs"; const { log } = L;
L.reset("simple.tex"); const F=L.f("simple.tex"), D=L.FX+"main";
const lock=(v)=>{ if(v){L.fs.chmodSync(F,0o444);L.fs.chmodSync(D,0o555);} else {L.fs.chmodSync(D,0o755);L.fs.chmodSync(F,0o644);} };
await L.run({}, async ({ page }) => {
  await L.open(page, "T1-main", "simple.tex", "Visual"); lock(true);
  await L.clickEnd(page,"First paragraph alpha."); await page.keyboard.type(" ONE",{delay:30}); await L.sleep(1500);
  await page.keyboard.type(" TWO",{delay:30}); await L.sleep(1500); await L.state(page,"typing while failing (no Cmd+S)"); log(await L.vstate(page),(await L.vtext(page)).slice(14,60)); await L.shot(page,"14-failing");
  await page.keyboard.press("Meta+s"); await L.sleep(1200); await L.state(page,"Meta+s"); await page.keyboard.type(" THREE",{delay:30}); await L.sleep(600); log(await L.vstate(page),(await L.vtext(page)).slice(14,60)); await L.shot(page,"14-after-cmds");
  lock(false); await page.getByRole("button",{name:"Retry"}).first().click(); await L.sleep(2000); await L.state(page,"Retry"); log(L.d("simple.tex")); log(await L.vstate(page));
  // Undo in Visual while save fails
  await L.clickEnd(page,"Fourth paragraph delta."); lock(true); await page.keyboard.type(" FOUR",{delay:30}); await L.sleep(1200); await page.keyboard.press("Meta+z"); await L.sleep(600); log("undo in Visual while failing:",(await L.vtext(page)).includes("FOUR")); await L.state(page,"undo"); lock(false); const w=await L.saved(page,12000); log("resumed",w,L.d("simple.tex"));
}, 58000); lock(false);
