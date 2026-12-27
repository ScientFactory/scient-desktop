const t=Date.now(); await open(page,"T6-um","main.tex"); log("open um ms",Date.now()-t); await pshot(page,"08-um-open"); await tools(page);
log(await page.evaluate(()=>document.querySelector(".ProseMirror.scient-latex-visual-document").innerText.slice(0,1500)));
