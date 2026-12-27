page.setDefaultTimeout(8000);
await open(page,"text.tex"); const dir=page.locator('[role="treeitem"][data-item-path="umap"], [role="treeitem"][data-item-path="umap/"]').first();
if(!(await dir.count())) { await page.getByRole("button",{name:"Show files"}).first().click(); await wait(page,800); }
await dir.click(); await wait(page,600); const t=Date.now(); await page.locator('[role="treeitem"][data-item-path="umap/main.tex"]').first().click(); await wait(page,500); await ready(page); log("umap ready after",Date.now()-t,"ms");
if(await page.getByRole("button",{name:"Maximize panel"}).count()) await page.getByRole("button",{name:"Maximize panel"}).first().click(); await wait(page,800); state.doc=null; await shot(page,"umap-dark");
log((await visual(page).locator(":scope > p").evaluateAll(ps=>ps.slice(0,14).map((p,i)=>i+": "+p.innerText.slice(0,70)))));
