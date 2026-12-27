import * as L from "./lib.mjs"; const { log } = L; L.reset("simple.tex","other.tex","structure.tex","nonl.tex");
const has=(n,w)=>L.disk(L.f(n)).includes(w);
await L.run({}, async ({ page }) => { page.on("dialog",d=>{log("dialog",d.message());d.accept();});
  await L.open(page,"T1-main","simple.tex","Visual"); await page.getByRole("button",{name:"Show files"}).first().click(); await L.sleep(500);
  const item=(n)=>page.locator(`[role="treeitem"][data-item-path="${n}"]`).first();
  // switch at once after typing, Visual then Source
  await L.clickEnd(page,"First paragraph alpha."); await page.keyboard.type(" SW1",{delay:10}); await item("other.tex").click(); log("switch 0 ms: saved in background after",await L.until(()=>has("simple.tex","SW1"),6000),L.dn("simple.tex"));
  await L.ready(page,"Visual"); await L.clickEnd(page,"First paragraph alpha."); await page.keyboard.type(" SW2",{delay:10}); await item("simple.tex").click(); await L.sleep(150); await item("other.tex").click(); await L.sleep(150); await item("nonl.tex").click(); log("rapid switching: SW2 on disk after",await L.until(()=>has("other.tex","SW2"),6000));
  await L.ready(page,"Visual"); await L.mode(page,"Source"); await L.cmEnd(page,"First paragraph alpha."); await page.keyboard.type(" SW3",{delay:10}); await item("simple.tex").click(); log("Source switch: SW3 after",await L.until(()=>has("nonl.tex","SW3"),6000));
  // close the tab with unsaved text
  await L.ready(page); await L.mode(page,"Visual"); await L.clickEnd(page,"Fourth paragraph delta."); await page.keyboard.type(" CL1",{delay:10}); await page.getByRole("button",{name:/^Close .*\.tex$/}).last().click(); log("close tab: CL1 after",await L.until(()=>has("simple.tex","CL1"),6000)); await L.shot(page,"32-closed");
  // hide whole panel with unsaved text
  await L.open(page,"T1-main","other.tex","Visual"); await L.clickEnd(page,"Fourth paragraph delta."); await page.keyboard.type(" CL2",{delay:10}); await page.getByRole("button",{name:"Toggle right panel"}).click(); log("hide panel: CL2 after",await L.until(()=>has("other.tex","CL2"),6000)); 
  // fast mode switches with unsaved text
  await page.getByRole("button",{name:"Toggle right panel"}).click(); await L.sleep(800); await L.ready(page,"Visual"); await L.clickEnd(page,"Closing paragraph omega."); for(const m of ["Source","Visual","Split","PDF","Visual"]){ await page.keyboard.type(" "+m[0],{delay:10}); await page.getByRole("button",{name:m,exact:true}).first().click(); await L.sleep(120); if(m!=="PDF"&&m!=="Source"&&m!=="Split") await L.clickEnd(page,"Closing paragraph omega."); } await L.sleep(1500); await L.saved(page); log("mode flips",L.dn("other.tex"),await L.status(page)); await L.shot(page,"32-flips");
}, 80000);
