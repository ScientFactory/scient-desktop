import * as L from "./lib.mjs"; const { log } = L; const n="structure.tex",F=L.f(n);
await L.run({}, async ({ page }) => { const k=(x)=>page.keyboard.press(x); L.reset(n);
  await L.open(page, "T1-main", n, "Visual"); const V=page.locator(".ProseMirror.scient-latex-visual-document");
  const tail=async()=>JSON.stringify((await L.vtext(page)).split("Run-in heading")[1]?.slice(0,200)); const sel=()=>page.evaluate(()=>{const s=getSelection();const n=s.anchorNode;return [n?.nodeName,(n?.textContent||"").slice(0,60),s.anchorOffset,n?.parentElement?.outerHTML.slice(0,160)]});
  await V.getByText("Text after a run-in").first().click(); await k("End"); log("sel",await sel());
  await page.keyboard.type(" w20",{delay:10}); await L.sleep(100); log(await tail(), await L.status(page)); await L.sleep(1500); log("later",await tail(),await L.status(page)); log(L.dn(n)); await L.shot(page,"19-a");
  await page.keyboard.type(" w21",{delay:10}); await L.sleep(1500); log(await tail(),await L.status(page),L.dn(n)); log("composer",await L.composer(page), await L.state(page,"s"));
  await k("Enter"); await page.keyboard.type("next",{delay:10}); await L.sleep(1500); log(await tail(),await L.status(page),L.dn(n)); await L.shot(page,"19-b");
}, 45000);
