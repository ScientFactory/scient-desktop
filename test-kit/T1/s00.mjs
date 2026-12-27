import * as L from "./lib.mjs"; const { log } = L;
await L.run({}, async ({ page }) => { page.setDefaultTimeout(5000);
  const nm = await page.evaluate(() => [...document.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") || "").find((a) => a.startsWith("New thread in "))?.slice(14)); log(nm);
  await page.locator(`span[aria-label="${nm}"]`).filter({ visible: true }).last().click(); await L.sleep(700); log(await page.getByRole("option").allTextContents()); await L.shot(page,"00-picker"); }, 40000);
