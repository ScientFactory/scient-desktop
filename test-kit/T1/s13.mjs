import * as L from "./lib.mjs"; const { log } = L; const src = process.argv[2]==="source";
L.reset("simple.tex"); const F=L.f("simple.tex");
await L.run({}, async ({ page }) => {
  await L.open(page, "T1-main", "simple.tex", src?"Source":"Visual");
  L.fs.chmodSync(F,0o444);L.fs.chmodSync(L.FX+"main",0o555);
  await (src?L.cmEnd:L.clickEnd)(page,"First paragraph alpha."); await page.keyboard.type(" ONE",{delay:30});
  for(let i=0;i<4;i++){ await L.sleep(900); await L.state(page,"readonly "+i); } await L.shot(page,"13-fail-"+(src?"src":"vis")); log("mode",(L.fs.statSync(L.FX+"main").mode&0o777).toString(8),L.d("simple.tex"));
  if (process.argv[3]!=="nokey") { await page.keyboard.press("Meta+s"); await L.sleep(1200); await L.state(page,"Meta+s 1"); await page.keyboard.press("Meta+s"); await L.sleep(1200); await L.state(page,"Meta+s 2"); }
  if (src) { await page.keyboard.press("Meta+z"); await L.sleep(700); log("after undo in Source:",(await L.stext(page)).split("\n")[7]); await L.state(page,"undo"); await page.keyboard.press("Meta+Shift+z"); await L.sleep(500); log("after redo:",(await L.stext(page)).split("\n")[7]); }
  L.fs.chmodSync(L.FX+"main",0o755);L.fs.chmodSync(F,0o644); const w=await L.until(()=>L.disk(F).includes("ONE"),18000); log("writable again; saved by itself after ms:",w); await L.state(page,"writable"); 
  if (w<0) { await page.keyboard.press("Meta+s"); await L.sleep(1500); log("Meta+s now:",L.disk(F).includes("ONE")); await L.state(page,"x"); await page.keyboard.type("Z"); await L.sleep(2500); log("after another key:",L.d("simple.tex")); await L.state(page,"y"); await L.shot(page,"13-stuck-"+(src?"src":"vis")); }
}, 60000); L.fs.chmodSync(L.FX+"main",0o755);L.fs.chmodSync(F,0o644);
