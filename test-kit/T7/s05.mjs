import * as L from "./lib.mjs"; const { log } = L;
L.reset("simple.tex");
await L.run({ width: 1700 }, async ({ page }) => {
  await L.open(page, "T7-main", "simple.tex", "Visual");
  await L.clickEnd(page, "First paragraph alpha.");
  await page.keyboard.type(" ONE", { delay: 30 });
  L.outside("simple.tex","paragraph omega.","paragraph omega. OUTSIDE");
  await L.sleep(1000); await L.state(page,"held");
  await page.getByRole("button",{name:"Close simple.tex"}).click(); await L.sleep(500);
  await L.open(page, "T7-main", "simple.tex", "Visual");
  await L.state(page,"reopened"); await L.shot(page,"05-reopened");
  const bar=page.locator(".scient-latex-visual-recovery").first(); log("bar", await bar.innerText().catch(()=>null), await bar.locator("button:visible").allInnerTexts());
  await bar.locator("button:visible").first().click(); await L.sleep(600); await L.shot(page,"05-compare");
  log(await page.locator(".scient-latex-visual-recovery-panel").innerText().catch(()=>null));
  await page.getByRole("button",{name:"Use recovered"}).click(); await L.sleep(2500); await L.state(page,"used recovered"); log("disk",L.d("simple.tex")); await L.shot(page,"05-used");
}, 55000);
