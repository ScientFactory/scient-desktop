const t=Date.now(); await open(page,"T6-edge","review.tex"); log("open", Date.now()-t); await tools(page); await vis(page,"Second paragraph").click(); await sleep(300);
await tb(page,"Text").click(); await sleep(300); await page.locator("[role=menuitem]").filter({hasText:"Formatting"}).first().click(); await sleep(400); await pshot(page,"05-text-formatting"); await esc(page);
for (const n of ["Insert","Math","List: None","Document"]) { await tb(page,n).click(); await sleep(450); log("== "+n+"\n"+await items(page)); await pshot(page,"05-menu-"+n.split(":")[0]); 
 log("subs", (await page.locator("[role=menuitem][aria-haspopup]").allInnerTexts()).join(" | ")); await esc(page); log("  focus", await focus(page)); }
