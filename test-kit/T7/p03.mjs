// in conflict: which ways out of the file work?
import * as L from "./lib.mjs"; const { log } = L; const n=process.argv[2], m=process.argv[3]; L.reset(n,m);
await L.run({}, async ({ page }) => { page.on("dialog",d=>{log("DIALOG",d.type());d.accept();});
  await L.open(page,"T7-main",n,"Visual"); await L.clickEnd(page,"First paragraph alpha."); await page.keyboard.type(" ONE",{delay:30}); await L.sleep(100); L.outside(n,"paragraph omega.","paragraph omega. OUTSIDE"); await L.sleep(1500); await L.st(page,"conflict",n);
  const toast=()=>page.evaluate(()=>[...document.querySelectorAll("[data-sonner-toast],[role=alert],[role=alertdialog],[role=dialog],[data-slot*=toast]")].filter(e=>e.getBoundingClientRect().height>0).map(e=>e.innerText.slice(0,250)));
  const cur=()=>page.evaluate(()=>[...document.querySelectorAll("button")].map(b=>b.getAttribute("aria-label")||"").filter(a=>/^(Rename|Close) .*\.(tex|md)$/.test(a)));
  await page.getByRole("button",{name:"Show files"}).first().click(); await L.sleep(500); await page.locator(`[role="treeitem"][data-item-path="${m}"]`).first().click(); await L.sleep(1500); log("click another file ->",await cur(),"messages",await toast()); await L.shot(page,"p03-otherfile");
  await page.getByRole("button",{name:"New tab"}).first().click(); await L.sleep(1200); log("New tab ->",await cur(),"messages",await toast()); await L.shot(page,"p03-newtab");
  await page.keyboard.press("Escape"); await page.locator(`button[aria-label^="New thread in "]`).first().click({timeout:3000}).catch(()=>page.getByText("New thread").first().click({timeout:3000})); await L.sleep(1500); log("New thread ->",page.url().replace(/^.*?:\d+/,""),await cur(),"messages",await toast());
  if((await cur()).length===0){ await page.getByRole("button",{name:"Toggle right panel"}).click(); await L.sleep(1000); }
  const c=page.getByRole("button",{name:"Close "+n}); if(await c.isVisible().catch(()=>false)){ await c.click(); await L.sleep(1500); log("Close tab ->",await cur(),"messages",await toast()); await L.shot(page,"p03-close"); }
}, 60000);
