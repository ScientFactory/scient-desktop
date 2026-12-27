import * as L from "./lib.mjs"; const { log, page:_ } = L;
L.reset("simple.tex","note.md");
await L.run({}, async ({ page }) => {
  await L.open(page, "T1-main", "simple.tex", "Visual");

  log(await L.buttons(page)); await L.shot(page,"01-open");
  await L.clickEnd(page, "First paragraph alpha.");
  await page.keyboard.type(" ONE", { delay: 30 });
  await L.state(page, "typed"); 
  // outside write while unsaved
  L.fs.writeFileSync(L.f("simple.tex"), L.disk(L.f("simple.tex")).replace("Closing paragraph omega.", "Closing paragraph omega. OUTSIDE"));
  for (let i=0;i<6;i++){ await L.sleep(500); await L.state(page, "after outside "+i); }
  await L.sleep(3000); log("disk", L.d("simple.tex")); await L.shot(page,"01-conflict");
  await page.keyboard.type(" TWO", { delay: 30 }); await L.sleep(4000);
  await L.state(page,"after TWO"); log("disk", L.d("simple.tex")); log("vis", (await L.vtext(page)).slice(0,300), await L.vstate(page));
  await page.keyboard.press("Meta+s"); await L.sleep(3000); await L.state(page,"after Meta+s"); log("disk", L.d("simple.tex"));
  await L.shot(page,"01-after-cmds");
  log(await L.buttons(page));
}, 80000);
