const sub=async(n,s)=>{ await tb(page,n).click(); await sleep(300); await page.locator("[role=menuitem][aria-haspopup]").filter({hasText:s}).first().click(); await sleep(450); log(">> "+n+" > "+s+"\n   "+(await items(page)).split("\n").slice(1).join("\n   ")); await pshot(page,"06-"+n+"-"+s.replace(/\W+/g,"")); await esc(page); };
await vis(page,"Second paragraph").click();
for (const s of ["Table","References","Theorems & proofs","Document blocks"]) await sub("Insert",s);
for (const s of ["Brackets","Matrix"]) await sub("Math",s);
for (const s of ["Title & authors","Document settings","Compiler","Export"]) await sub("Document",s);
