import * as L from "./lib.mjs"; const { log } = L;
L.reset("note.md");
await L.run({}, async ({ page }) => {
  await L.open(page, "T7-main", "note.md"); await L.sleep(1500);
  log((await L.buttons(page)).slice(10)); await L.shot(page,"07-md");
  const p = page.locator(".ProseMirror:not(.composer-tiptap)").getByText("First paragraph alpha.").first();
  await p.click(); await page.keyboard.press("End"); await page.keyboard.type(" ONE", { delay: 30 });
  L.outside("note.md","paragraph omega.","paragraph omega. OUTSIDE");
  log("wrote outside; disk had ONE:", L.disk(L.f("note.md")).includes("ONE"));
  for (let i=0;i<4;i++){ await L.sleep(500); await L.state(page,"md "+i); }
  await page.keyboard.type(" TWO", { delay: 30 }); await L.sleep(2000); await L.state(page,"after TWO"); log("disk",L.d("note.md")); await L.shot(page,"07-md-after");
  // continuous typing + outside appends every 400ms
  const N=120, t0=Date.now(); let k=0; const iv=setInterval(()=>{ try{ L.fs.appendFileSync(L.f("note.md"),`OUT${k++}\n`);}catch{} },400);
  const seen=new Set(); const mon=setInterval(async()=>{ try{ seen.add(((Date.now()-t0)/1000).toFixed(0)+":"+await L.status(page)); }catch{} },250);
  for(let i=0;i<N;i++){ await page.keyboard.type(String.fromCharCode(97+i%26),{delay:80}); }
  clearInterval(iv); log("typing done",(Date.now()-t0)); const w=await L.saved(page,15000); log("saved after",w); clearInterval(mon); log([...seen].join(" ; "));
  log(L.disk(L.f("note.md")).slice(0,400)); await L.state(page,"end"); await L.shot(page,"07-md-end");
}, 75000);
