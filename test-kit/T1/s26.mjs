import * as L from "./lib.mjs"; const { log } = L; // user-like window close (runs beforeunload/pagehide), then a new window in the same browser
await L.run({}, async ({ page, context }) => { let p=page;
  for (const [n,view,wait] of [["simple.tex","Visual",0],["simple.tex","Visual",400],["note.md",null,0]]) { const F=L.f(n); L.reset(n);
    if(p!==page||(await L.status(p))==="") log(n,await L.reopen(p,"T1-main",n,view)); if(!(await p.getByText(n).first().isVisible())) await L.another(p,n,view); 
    if(view){ const b=await L.rec(p); if(b){ await p.locator(".scient-latex-visual-recovery button:visible").first().click(); await p.getByRole("button",{name:"Discard"}).filter({visible:true}).first().click(); await L.sleep(500); log("discarded; bar now",await L.rec(p)); } await L.clickEnd(p,"First paragraph alpha."); }
    else { if((await p.getByRole("button",{name:"note.md",exact:true}).count())===0) await L.another(p,n); await L.sleep(1000); await p.locator(".ProseMirror:not(.composer-tiptap)").getByText("First paragraph alpha.").first().click(); await p.keyboard.press("End"); }
    await p.keyboard.type(" zzq closing text",{delay:15}); await L.sleep(wait); log(n,wait,"status",await L.status(p)); let dlg=0; p.on("dialog",d=>{dlg++; d.accept();}); 
    const url=p.url(); await p.close({runBeforeUnload:true}); await L.sleep(1500); log("closed?",p.isClosed(),"asked before closing:",dlg,"on disk:",L.disk(F).includes("zzq"));
    p=await context.newPage(); await p.goto(url); await L.sleep(1500); log(await L.reopen(p,"T1-main",n,view)); await L.sleep(1000);
    const t=await p.evaluate(()=>[...document.querySelectorAll(".ProseMirror:not(.composer-tiptap)")].map(e=>e.innerText).join("\n")); log(n,wait,"reopened: text shown",t.includes("zzq"),"offered",await L.rec(p),"disk",L.disk(F).includes("zzq"),await L.status(p)); await L.shot(p,"26-"+n+"-"+wait); }
}, 85000);
