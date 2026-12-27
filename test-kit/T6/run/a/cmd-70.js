await esc(page,2); reset("edge/fmt.tex","fmt.tex"); await sleep(700); await saved(page);
await selectPhrase(page,"alpha0"); await sub(page,"Text","Formatting",/^Bold/); await esc(page,2); await selectPhrase(page,"alpha1"); await sub(page,"Text","Formatting",/^Italic/); await esc(page,2);
await clickAt(page,"beta6",2); await sub(page,"Text","Formatting",/^Bold/); await esc(page,2); await page.keyboard.type("Z");
const st=async(p,o)=>{ await clickAt(page,p,o); await sub(page,"Text","Formatting"); await sleep(100); const r=await page.evaluate(()=>[...document.querySelectorAll("[role=menuitemcheckbox]")].filter(e=>e.getAttribute("aria-checked")==="true").map(e=>e.innerText.split("\n")[0]).join(",")||"none"); await esc(page,3); return r; };
log("caret in bold:",await st("alpha0",2),"| italic:",await st("alpha1",2),"| plain:",await st("gamma0",2));
await clickAt(page,"alpha0",2); await sub(page,"Text","Formatting",/^Copy bold/); await esc(page,2); await selectPhrase(page,"gamma11"); await sub(page,"Text","Formatting",/^Apply copied/); await esc(page,2); await sleep(300); await saved(page); log(rows("edge/fmt.tex",/Row(0|1|6|11)x/));
await page.screenshot({path:SH+"80-fmt-zoom.png",clip:{x:1090,y:275,width:150,height:150}});
