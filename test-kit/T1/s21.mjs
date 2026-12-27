import * as L from "./lib.mjs"; const { log } = L; const n="simple.tex",F=L.f(n);
const keys=(page)=>page.evaluate(()=>Object.entries(localStorage).filter(([k,v])=>/simple\.tex/.test(k)||/crash|qzq/.test(v)).map(([k,v])=>k.slice(0,60)+"…="+v.length+(/qzq/.test(v)?" HAS TEXT":"")));
const rec=(page)=>page.evaluate(()=>{const e=document.querySelector(".scient-latex-visual-recovery");return e?e.innerText.replace(/\s+/g," "):null;});
await L.run({}, async ({ page }) => { page.on("dialog",d=>{log("DIALOG",d.type());d.accept();}); 
  for (const wait of process.argv.slice(2).map(Number)) { L.reset(n);
    if(!(await L.status(page))) await L.open(page, "T1-main", n, "Visual"); else await L.ready(page,"Visual"); await L.sleep(600);
    await L.clickEnd(page,"First paragraph alpha."); await page.keyboard.type(" qzq crash text",{delay:15}); await L.sleep(wait);
    log(wait,"before reload:",await L.status(page),await keys(page),"disk has",L.disk(F).includes("qzq"));
    await page.reload(); await L.until(async()=>(await L.status(page))!=="",9000); await L.ready(page,"Visual"); await L.sleep(800);
    log(wait,"after reload: shown",(await L.vtext(page)).includes("qzq"),"bar",await rec(page),"status",await L.status(page),await keys(page),"disk has",L.disk(F).includes("qzq"));
    await L.sleep(1200); log(wait,"disk later",L.disk(F).includes("qzq")); await L.shot(page,"21-"+wait); const b=page.getByRole("button",{name:"Discard"}); 
  }
}, 80000);
