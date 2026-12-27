import { run, shot, wait, log } from "./lib.mjs";
await run({}, async ({ page }) => {
  const names=(s="button,[role=button],a")=>page.evaluate((s)=>[...document.querySelectorAll(s)].map(e=>e.tagName+":"+(e.getAttribute("aria-label")||e.textContent.trim().slice(0,50))).join(" | "),s);
  await shot(page,"p1");
  const b=page.locator("button").filter({hasText:/^(T\d-|T\d[A-Za-z]|latex-smoke)/}).last();
  log(await b.count(), (await names()).slice(0,900));
  await b.click(); await wait(page,1500);
  log(await names("[role=option],[role=menuitem],[role=menuitemradio]")); await shot(page,"p1b");
}, 60000);
