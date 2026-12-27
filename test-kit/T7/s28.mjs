import * as L from "./lib.mjs"; const { log } = L; const n="note.md",F=L.f(n),D=L.FX+"main"; L.reset(n);
const P=(p,t)=>p.locator(".ProseMirror:not(.composer-tiptap)").getByText(t).first(); const end=async(p,t)=>{await P(p,t).click(); await p.keyboard.press("End");};
const vt=(p)=>p.evaluate(()=>[...document.querySelectorAll(".ProseMirror:not(.composer-tiptap)")].map(e=>e.innerText).join("\n"));
await L.run({}, async ({ page, context }) => {
  await L.open(page,"T7-main",n); await L.sleep(1000); await end(page,"First paragraph alpha."); await page.keyboard.type(" ONE",{delay:20}); await L.sleep(2000);
  L.outside(n,"paragraph omega.","paragraph omega. OUT"); await L.until(async()=>(await vt(page)).includes("OUT")); await L.sleep(300); log("md focus after outside",await L.active(page));
  await page.keyboard.press("Meta+z"); await L.sleep(2000); log("md undo after outside:",L.dn(n));
  // failing save + Cmd+S
  L.fs.chmodSync(F,0o444);L.fs.chmodSync(D,0o555); await end(page,"Second paragraph beta."); await page.keyboard.type(" FAIL",{delay:20}); await L.sleep(1500); await page.keyboard.press("Meta+s"); await L.sleep(1200); await L.state(page,"md failing + Cmd+S"); await page.keyboard.type(" MORE",{delay:20}); await L.sleep(500); log("still editable",(await vt(page)).includes("MORE"));
  L.fs.chmodSync(D,0o755);L.fs.chmodSync(F,0o644); log("md resumed by itself after",await L.until(()=>L.disk(F).includes("FAIL MORE"),12000));
  // two windows
  const p2=await context.newPage(); await p2.goto(page.url()); await L.sleep(2500); log(await L.until(async()=>(await vt(p2)).includes("alpha"),6000));
  await end(page,"First paragraph"); await end(p2,"Closing paragraph"); await Promise.all([page.keyboard.type(" both1",{delay:40}),p2.keyboard.type(" both2",{delay:40})]); await L.sleep(3000); log("md two windows:",L.dn(n)); await L.state(page,"w1"); await L.state(p2,"w2"); await L.shot(p2,"28-md-w2");
}, 60000); try{L.fs.chmodSync(D,0o755);L.fs.chmodSync(F,0o644);}catch{}
