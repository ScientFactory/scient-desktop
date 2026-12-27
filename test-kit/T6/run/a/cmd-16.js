const step=async(n)=>{ await page.getByRole("button",{name:n}).first().click(); };
const run=async(n)=>{ const s=[]; for (let i=0;i<110;i++){ const b=page.getByRole("button",{name:n}).first(); if(await b.isDisabled()) { s.push("(disabled)"); break;} await b.click(); const l=(await zl(page)).replace(/.*zoom /,""); if(s.at(-1)===l) break; s.push(l);} return s.join(" "); };
const T="Second paragraph mentions turtles"; const res=async()=>log(await zl(page), "caret:", await clickAt(page,T,17), JSON.stringify(await textSize(page,"Second paragraph")));
log("out:", await run(/^Zoom out/)); await settle(page); await res(); await shot(page,"14-zoom-min");
for (let k=0;k<4;k++){ for (let i=0;i<6;i++) await step(/^Zoom in/); await settle(page); await res(); }
log("in:", await run(/^Zoom in/)); await settle(page); await res(); await shot(page,"14-zoom-max");
await page.getByRole("button",{name:/^Fit width/}).first().click(); await settle(page); await res();
