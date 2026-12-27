import * as L from "./lib.mjs"; const { log } = L;
L.resetMulti(); const ch=L.FX+"multi/chapters/intro.tex", m=L.FX+"multi/chapters/methods.tex", P=L.FX+"pristine/multi/chapters/";
const dd=()=>log("intro",JSON.stringify(L.lineDiff(L.disk(P+"intro.tex"),L.disk(ch))),"methods",JSON.stringify(L.lineDiff(L.disk(P+"methods.tex"),L.disk(m))));
await L.run({}, async ({ page }) => {
  await L.open(page, "T7-multi", "main.tex", "Visual");
  await L.clickEnd(page,"Opening text citing"); await page.keyboard.type(" ONE",{delay:30});
  if (process.argv[2]==="late") { await L.until(async()=>!(await L.status(page)).includes("has input"),3000); log("status at write", await L.status(page), L.disk(ch).includes("ONE")); }
  L.fs.writeFileSync(ch, L.disk(ch).replace("Text with","OUTSIDE Text with"));
  await L.sleep(2000); await L.state(page,"chapter outside"); log(await L.vstate(page)); await L.shot(page,"08-conflict"+(process.argv[2]||"")); dd();
  // try to edit another chapter
  await page.locator(".ProseMirror.scient-latex-visual-document").getByText("We integrate").first().click(); await page.keyboard.press("Home"); await page.keyboard.type("METH ",{delay:30}); await L.sleep(2500); await L.state(page,"typed in methods"); dd();
  await page.keyboard.press("Meta+s"); await L.sleep(1500); await L.state(page,"Meta+s"); dd();
  await L.mode(page,"Source"); await L.state(page,"root source"); await L.shot(page,"08-root-source"+(process.argv[2]||"")); log("root src first lines",(await L.stext(page))?.slice(0,120));
  await L.open(page,"T7-multi","chapters/intro.tex","Source").catch(e=>log("open chapter",String(e).slice(0,200))); await L.state(page,"chapter tab"); await L.shot(page,"08-chapter-source"+(process.argv[2]||"")); log((await L.stext(page))?.slice(0,200));
}, 70000);
