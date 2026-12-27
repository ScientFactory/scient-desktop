const mx=page.getByRole("button",{name:/(Maximize|Restore) panel/}).first(); log("now", await zl(page));
if ((await mx.getAttribute("aria-pressed"))!=="true") await mx.click(); await settle(page);
const step=async(n)=>page.getByRole("button",{name:n,exact:true}).first().click();
log(fmt((await controls(page,250)).filter(c=>/zoom|page|sidebar/i.test(c.n))));
const seen=[]; for (let i=0;i<40;i++){ await step("Zoom out").catch(()=>{}); const l=await zl(page); if(seen.at(-1)===l) break; seen.push(l);} log("out:",seen.join(" ").replace(/Fit width, zoom /g,"")); await settle(page);
log("caret@min", await clickAt(page,"Second paragraph mentions turtles",17), JSON.stringify(await textSize(page,"Second paragraph")));
await page.getByRole("button",{name:/^Fit width/}).first().click(); await settle(page); log("fit", await zl(page));
const up=[]; for (let i=0;i<90;i++){ await step("Zoom in").catch(()=>{}); const l=await zl(page); if(up.at(-1)===l) break; up.push(l); if(i%12===0){ await settle(page,600); log(l,"caret:",await clickAt(page,"Second paragraph mentions turtles",17)); } } log("in:",up.join(" ").replace(/Fit width, zoom /g,"")); await settle(page); await shot(page,"14-zoom-max"); log("caret@max", await clickAt(page,"Second paragraph mentions turtles",17));
await page.getByRole("button",{name:/^Fit width/}).first().click(); await settle(page); log("fit again", await zl(page));
