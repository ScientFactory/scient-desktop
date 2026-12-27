await reset(page,state,"structure");
log(await page.evaluate(()=>[...document.querySelectorAll(".scient-latex-visual-document .node-latexDisplayMath")].map((e,i)=>{const b=e.getBoundingClientRect();return i+" parent="+e.parentElement.className.slice(0,50)+" h="+Math.round(b.height)+" "+(e.querySelector("[data-latex],math-field,annotation")?.outerHTML||e.innerHTML).slice(0,140)})));
await clickEq(page,0); await keys(page,"Escape"); await wait(page,200); await type(page,"T"); log("notices",await notices(page), "saved?", await page.evaluate(()=>document.querySelector("[aria-label^='File status']")?.getAttribute("aria-label")));
for(const ms of [100,500,1500,3000]){await wait(page,ms); log(ms, brief(await sel(page)), change("structure","e-list-long"));}
log(await notices(page)); await type(page,"he end"); log(await saved(page,"structure"),change("structure","e-list-the")); await shot(page,"e-list-the");
