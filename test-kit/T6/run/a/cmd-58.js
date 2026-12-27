const st=()=>page.evaluate(()=>{ const s=[...document.querySelectorAll("[role=status],[role=alert]")].filter(x=>x.getBoundingClientRect().width>2).map(x=>x.innerText.trim()).filter(Boolean).join("+"); const t=[...document.querySelectorAll(".textLayer")].map(e=>e.textContent).join(" "); return `[${s||"no status"}] pdf=${(t.match(/Sentence\S* marker S1P1/)||["(no text)"])[0]} pg=${document.querySelector("[aria-label='Page number']")?.value}`; });
const tl=async(ms)=>{ const t0=Date.now(); let last="",o=[]; while(Date.now()-t0<ms){ const a=await st(); if(a!==last){o.push("   "+(Date.now()-t0)+"ms "+a); last=a;} await sleep(120);} return "\n"+o.join("\n"); };
const type=async(t)=>{ await setMode(page,"Visual"); await clickAt(page,"Sentence",8); await page.keyboard.type(t,{delay:20}); await saved(page); };

await type("K2"); log("disk:",disk(FX+"edge/long.tex").match(/Sentence\S* marker S1P1/)[0]); await page.getByRole("button",{name:"PDF",exact:true}).first().click(); log("opened PDF"+await tl(7000)); await pshot(page,"55b-pdf-stale");
await page.getByRole("button",{name:/Rebuild PDF/}).click(); log("Rebuild pressed"+await tl(5000)); await pshot(page,"55b-pdf-rebuilt");
