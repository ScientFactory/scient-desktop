import * as L from "./lib.mjs"; const { log } = L; const n="structure.tex",F=L.f(n);
import { execFileSync } from "node:child_process";
const df=()=>{ try{ execFileSync("diff",[L.pris(n),F]); return "IDENTICAL"; }catch(e){ return "\n"+e.stdout.toString(); } };
const crashed=(page)=>page.getByText("Something went wrong.").isVisible().catch(()=>false);
const spots={sec:"Second line of the same",para:"Paragraph before the first display.",proof:"Obvious.",item:"Alpha item with",abs:"An abstract with"};
await L.run({}, async ({ page }) => {
  page.on("console",m=>{ if(m.type()==="error"&&/RangeError/.test(m.text())&&!globalThis.once){ globalThis.once=1; log("ERR",m.text().slice(0,2600)); } });
  const k=(x)=>page.keyboard.press(x); L.reset(n);
  await L.open(page, "T1-main", n, "Visual"); const V=page.locator(".ProseMirror.scient-latex-visual-document");
  for (const s of process.argv.slice(2)) { const [sp,...acts]=s.split(",");
    await V.getByText(spots[sp]).first().click(); await k("End"); let shown=[];
    for(const a of acts){ if(a==="E") await k("Enter"); else if(a==="B"){ await k("Shift+Alt+ArrowLeft"); await k("Meta+b"); await k("ArrowRight"); } else if(a==="P") await L.sleep(1200); else await page.keyboard.type(a.replace("_"," "),{delay:15}); await L.sleep(150);}
    await L.saved(page,4000); log(s,"edited",df()); await L.shot(page,"17-"+sp);
    let c=0; for(;c<acts.length+14;c++){ await k("Meta+z"); await L.sleep(250); if(await crashed(page)){ log("CRASH at undo",c+1); break; } if(L.disk(F)===L.disk(L.pris(n))) break; }
    await L.sleep(500); log(s,"after",c+1,"undos",df());
    if(await crashed(page)){ await L.shot(page,"17-crash-"+sp); await page.getByRole("button",{name:"Try again"}).click(); await L.sleep(3000); await L.state(page,"after Try again"); await L.shot(page,"17-tryagain"); await V.first().click({timeout:3000}).catch(()=>log("no editor")); await k("Meta+z"); await L.sleep(800); log("undo after Try again",df()); break; }
  }
}, 60000);
