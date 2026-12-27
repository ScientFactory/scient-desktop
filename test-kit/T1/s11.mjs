import * as L from "./lib.mjs"; const { log } = L;
L.resetMulti(); const ch=L.FX+"multi/chapters/intro.tex", P=L.FX+"pristine/multi/chapters/";
const dd=()=>log("intro",JSON.stringify(L.lineDiff(L.disk(P+"intro.tex"),L.disk(ch))));
await L.run({}, async ({ page }) => {
  await L.open(page, "T1-multi", "main.tex", "Visual");
  await L.clickEnd(page,"and a second citation"); await page.keyboard.type(" ONE",{delay:30});
  L.fs.writeFileSync(ch, L.disk(ch).replace("Opening text","OUTSIDE Opening text"));
  await L.sleep(1500); await L.state(page,"conflict"); await page.getByText("Save failed").first().hover(); await L.sleep(700); await L.shot(page,"11-hover"); log(await page.evaluate(()=>[...document.querySelectorAll("[role=tooltip],[data-slot*=popup],[data-slot*=tooltip]")].map(e=>e.innerText)));
  await L.another(page,"chapters/intro.tex","Source"); await L.state(page,"chapter tab"); await L.shot(page,"11-chapter-tab"); log((await L.stext(page))?.slice(0,230));
  const s = page.getByText("File changed on disk. Compare versions").first();
  if (await s.isVisible().catch(()=>false)) { await s.click(); await L.sleep(300); await L.shot(page,"11-chapter-compare"); await page.getByText("Save my draft over this version").first().click({timeout:3000}).catch(e=>log("keep mine click failed",String(e).slice(0,200))); await L.sleep(1500); await L.state(page,"kept mine"); dd(); }
  await page.getByRole("button",{name:"main.tex",exact:true}).last().click().catch(e=>log(String(e).slice(0,200))); await L.sleep(1500); await L.state(page,"back at root"); log(await L.vstate(page)); await L.shot(page,"11-root-after");
}, 60000);
