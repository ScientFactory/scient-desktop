import * as L from "./lib.mjs"; const { log } = L;
L.reset("simple.tex");
await L.run({}, async ({ page }) => {
  await L.open(page, "T1-main", "simple.tex", "Source");
  await L.cmEnd(page,"Fourth paragraph delta."); log("focus", await L.active(page));
  await page.keyboard.type(" A1",{delay:20}); await L.saved(page); log("after save focus", await L.active(page));
  L.outside("simple.tex","First paragraph alpha.","First paragraph alpha.\n% outside 1");
  await L.until(async()=>(await L.stext(page)).includes("outside 1")); await L.sleep(500); log("after outside focus", await L.active(page));
  await page.keyboard.type(" B2",{delay:20}); await L.sleep(1500); log(L.d("simple.tex")); log("composer:",await L.composer(page),"focus",await L.active(page)); await L.state(page,"typed"); await L.shot(page,"10-src-focus");
  // same line count change below caret
  await L.cmEnd(page,"Third paragraph gamma."); await L.sleep(200);
  L.outside("simple.tex","Closing paragraph omega.","Closing paragraph omega. outside2");
  await L.until(async()=>(await L.stext(page)).includes("outside2")); await L.sleep(500); log("focus", await L.active(page));
  await page.keyboard.type(" C3",{delay:20}); await L.sleep(1500); log(L.d("simple.tex")); log("composer:",await L.composer(page)); await L.shot(page,"10-src-focus2");
}, 50000);
