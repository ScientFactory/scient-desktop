const st=async(p,o)=>{ await clickAt(page,p,o); await sub(page,"Text","Formatting"); await sleep(100); const r=await page.evaluate(()=>[...document.querySelectorAll("[role=menuitemcheckbox]")].filter(e=>e.getAttribute("aria-checked")==="true").map(e=>e.innerText.split("\n")[0]).join(",")||"none"); await esc(page,3); return r; };
log("caret in bold:",await st("alpha0",2),"| in plain:",await st("gamma0",2),"| in code:",await st("alpha4",2)); 
// shortcuts with selection, and undo back to the bytes
await selectPhrase(page,"gamma9"); await page.keyboard.press("Meta+b"); await page.keyboard.press("Meta+i"); await sleep(300); await saved(page); log("⌘B⌘I:",rows("edge/fmt.tex",/Row9x/)); await page.keyboard.press("Meta+z"); await page.keyboard.press("Meta+z"); await sleep(300); await saved(page); log("undo2:",rows("edge/fmt.tex",/Row9x/));
// leader chord
await selectPhrase(page,"gamma10"); await page.keyboard.press("Alt+c"); await sleep(100); await page.keyboard.press("b"); await sleep(300); await saved(page); log("⌥C B:",rows("edge/fmt.tex",/Row10x/));
// copy/apply bold & italic
await clickAt(page,"alpha0",2); await sub(page,"Text","Formatting","Copy bold"); await esc(page,2); await selectPhrase(page,"gamma11"); await sub(page,"Text","Formatting","Apply copied"); await esc(page,2); await saved(page); log("apply copied:",rows("edge/fmt.tex",/Row11x/));
// word count
const wc=()=>page.evaluate(()=>[...document.querySelectorAll("*")].filter(e=>!e.children.length&&/words?$/.test(e.textContent)).pop()?.textContent); log("wc",await wc()); await clickAt(page,"beta12",2); await page.keyboard.press("Meta+ArrowRight"); await page.keyboard.type(" one two three"); await sleep(500); log("wc after +3",await wc());
