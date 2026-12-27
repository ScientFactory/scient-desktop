import * as L from "./lib.mjs"; const { log } = L; const n="simple.tex",F=L.f(n);
// two windows typing at once; then try to get window 2 going; args: retry | close
L.reset(n); const how=process.argv[2];
await L.run({}, async ({ page, context }) => {
  await L.open(page, "T1-main", n, "Visual"); const p2=await context.newPage(); await p2.goto(page.url()); await L.sleep(1500); log(await L.reopen(p2,"T1-main",n,"Visual"));
  await Promise.all([L.clickEnd(page,"First paragraph alpha."),L.clickEnd(p2,"Fourth paragraph delta.")]);
  await Promise.all([page.keyboard.type(" both1",{delay:40}),p2.keyboard.type(" both2",{delay:40})]); await L.sleep(2500);
  let lost=page; for(const p of [page,p2]) if((await L.status(p))!=="File status: Saved") lost=p; const win=lost===page?p2:page; log("losing window:",lost===page?1:2,await L.status(lost),"shows its text",/both[12]/.test(await L.vtext(lost)),"composer",await L.composer(lost)); log(L.dn(n)); await L.shot(lost,"27-lost");
  if(how==="retry"){ for(let i=0;i<3;i++){ await lost.getByRole("button",{name:"Retry"}).first().click({timeout:2000}).catch(()=>log("no Retry")); await L.sleep(1500); await L.state(lost,"retry "+i); } log(L.dn(n)); const s=lost.getByText("File changed on disk. Compare versions").first(); log("compare offered",await s.isVisible().catch(()=>false)); await L.shot(lost,"27-retry"); log("win rec",await L.rec(win),await L.status(win)); }
  else { let dlg=0; lost.on("dialog",d=>{dlg++;log(d.message());d.accept();}); const url=lost.url(); await lost.close({runBeforeUnload:true}); await L.sleep(1000); log("asked",dlg); const p=await context.newPage(); await p.goto(url); await L.sleep(1500); log(await L.reopen(p,"T1-main",n,"Visual")); await L.sleep(1000); log("after reopen: shown",(await L.vtext(p)).includes(lost===page?"both1":"both2"),"offered",await L.rec(p),await L.status(p)); log(L.dn(n)); await L.shot(p,"27-reopen"); }
}, 60000);
