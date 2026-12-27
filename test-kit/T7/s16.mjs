import * as L from "./lib.mjs"; const { log } = L; const n="structure.tex",F=L.f(n);
L.reset(n); const pr=L.disk(L.pris(n)); const same=()=>L.disk(F)===pr;
await L.run({}, async ({ page }) => {
  await L.open(page, "T7-main", n, "Visual"); const k=(x)=>page.keyboard.press(x);
  const spots=["Paragraph before the first display.","Alpha item with","Second line of the same","Obvious.","Text after a run-in","Paragraph after the table"];
  const V=page.locator(".ProseMirror.scient-latex-visual-document");
  for(let i=0;i<30;i++){ if(i%5===0){ await V.getByText(spots[i/5]).first().click(); await k("End"); }
    if(i%5===3) await k("Enter"); else if(i%5===4) { await page.keyboard.type("new $x$ 5% & more"); } else await page.keyboard.type(` w${i}`,{delay:10}); await L.sleep(i%5===1?900:120); }
  await L.saved(page,5000); const after=L.disk(F); log("after 30:",L.dn(n)); await L.shot(page,"16-after30");
  const undoAll=async(tag)=>{ let c=0; for(;c<70;c++){ await k("Meta+z"); await L.sleep(120); if(await L.crashed(page)) break; if(c%5===4){ await L.saved(page,1500); if(same()||await L.crashed(page)) break; } } await L.sleep(300); await L.saved(page,3000); log(tag,"presses",c+1,"crash",await L.crashed(page),L.dn(n)); };
  await undoAll("undo in Visual"); await L.shot(page,"16-undone");
  for(let c=0;c<60;c++){ await k("Meta+Shift+z"); await L.sleep(60); if(c%10===9&&L.disk(F)===after) break; } await L.sleep(400); await L.saved(page,3000); log("redo gives the edited text back:",L.disk(F)===after); 
  await L.mode(page,"Source"); await page.locator("diffs-container [data-line]").first().click(); await undoAll("undo in Source"); await L.state(page,"end"); await L.shot(page,"16-src-undone");
}, 85000);
