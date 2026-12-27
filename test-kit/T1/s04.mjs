import * as L from "./lib.mjs"; const { log } = L;
L.reset("simple.tex");
await L.run({}, async ({ page }) => {
  await L.open(page, "T1-main", "simple.tex", "Visual");
  await L.clickEnd(page, "First paragraph alpha.");
  await page.keyboard.type(" ONE", { delay: 30 });
  L.outside("simple.tex","paragraph omega.","paragraph omega. OUTSIDE");
  await L.sleep(1500); await L.state(page,"held");
  await page.keyboard.press("Meta+z"); await L.sleep(1200); await L.state(page,"after Meta+z"); log((await L.vtext(page)).slice(0,50), await L.vstate(page));
  await page.getByRole("button",{name:"Reload file from disk"}).click(); await L.sleep(2000); await L.state(page,"after Reload"); await L.shot(page,"04-reload"); log(await L.vstate(page), await page.evaluate(()=>[...document.querySelectorAll("[role=dialog],[role=alertdialog],[role=menu]")].map(e=>e.innerText.slice(0,300))));
  await page.keyboard.press("Escape");
  await page.getByRole("button",{name:"Close simple.tex"}).click(); await L.sleep(1500); await L.shot(page,"04-close"); log(await page.evaluate(()=>[...document.querySelectorAll("[role=dialog],[role=alertdialog]")].map(e=>e.innerText.slice(0,400))));
  await L.state(page,"after close click");
}, 60000);
