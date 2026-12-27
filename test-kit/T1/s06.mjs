import * as L from "./lib.mjs"; const { log } = L;
L.reset("simple.tex");
await L.run({}, async ({ page }) => {
  await L.open(page, "T1-main", "simple.tex", "Source");
  await L.cmEnd(page, "First paragraph alpha.");
  await page.keyboard.type(" ONE", { delay: 30 });
  L.outside("simple.tex","paragraph omega.","paragraph omega. OUTSIDE");
  log("wrote outside; disk had ONE:", L.disk(L.f("simple.tex")).includes("ONE"));
  for (let i=0;i<4;i++){ await L.sleep(600); await L.state(page,"src "+i); }
  await page.keyboard.type(" TWO", { delay: 30 }); await L.sleep(2500); await L.state(page,"after TWO"); log("disk",L.d("simple.tex")); await L.shot(page,"06-src-conflict");
  await page.keyboard.press("Meta+s"); await L.sleep(1500); log("disk after Meta+s",L.d("simple.tex"));
  const s = page.getByText("File changed on disk. Compare versions").first();
  if (await s.isVisible().catch(()=>false)) { await s.click(); await L.sleep(500); await L.shot(page,"06-src-compare"); await L.mode(page,"Visual"); await L.shot(page,"06-visual-in-conflict"); log(await L.vstate(page)); await L.state(page,"visual in conflict");
   await page.getByText("Save my draft over this version").click(); await L.sleep(2000); await L.state(page,"kept mine"); log("disk",L.d("simple.tex")); await L.shot(page,"06-kept"); }
}, 60000);
