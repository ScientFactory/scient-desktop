await open2(page,"T6-edge","review.tex"); await tools(page);
const W="Second paragraph mentions";
const cl=page.getByRole("button",{name:/Close (suggestions|review)$/}); 
for (const w of [1500,1300,1100,900,700]) { await page.setViewportSize({width:w,height:950}); await sleep(1500); log(w, JSON.stringify(await textSize(page,W).catch(e=>String(e).slice(0,80)))); await shot(page,"12-fit-"+w); }
const mx=page.getByRole("button",{name:/(Maximize|Restore) panel/}).first();
await page.setViewportSize({width:1500,height:950}); await sleep(600); await mx.click(); await sleep(1200);
for (const w of [1500,1100,900,700]) { await page.setViewportSize({width:w,height:950}); await sleep(1200); log("max",w, JSON.stringify(await textSize(page,W).catch(e=>String(e).slice(0,80)))); await shot(page,"12-fit-max-"+w); }
await page.setViewportSize({width:1500,height:950}); await sleep(600); await mx.click(); await sleep(600);
