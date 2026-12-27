import * as L from "./lib.mjs"; const { log } = L; const n="simple.tex",F=L.f(n);
L.reset(n);
await L.run({}, async ({ page, context }) => {
  await L.open(page, "T1-main", n, "Visual"); const p2=await context.newPage(); await p2.goto(page.url()); await L.sleep(3000); log("w2",await L.reopen(p2,"T1-main",n,"Visual"));
  await L.clickEnd(page,"First paragraph alpha."); await page.keyboard.type(" WIN1",{delay:20}); await L.saved(page); log("1 typed; window 2 sees it after",await L.until(async()=>(await L.vtext(p2)).includes("WIN1"),5000));
  await p2.bringToFront(); await L.clickEnd(p2,"Closing paragraph omega."); await p2.keyboard.type(" WIN2",{delay:20}); await L.saved(p2); log("2 typed; window 1 sees it after",await L.until(async()=>(await L.vtext(page)).includes("WIN2"),5000)); log(L.dn(n));
  await Promise.all([L.clickEnd(page,"Third paragraph gamma."),L.clickEnd(p2,"Fourth paragraph delta.")]);
  await Promise.all([page.keyboard.type(" both1",{delay:40}),p2.keyboard.type(" both2",{delay:40})]); await L.sleep(3000); log("both at once:",L.dn(n)); await L.state(page,"w1"); await L.state(p2,"w2"); log(await L.vstate(page),await L.vstate(p2),"w1 rec",await L.rec(page),"w2 rec",await L.rec(p2)); await L.shot(page,"23-w1"); await L.shot(p2,"23-w2");
}, 75000);
