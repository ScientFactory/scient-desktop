// drag the panel divider: narrowest the app allows; zoom steps + caret landing
const sep=async()=>page.evaluate(()=>[...document.querySelectorAll("[role=separator]")].map(e=>e.getBoundingClientRect()).filter(r=>r.height>500).map(r=>Math.round(r.left+r.width/2)).pop());
await page.setViewportSize({width:1500,height:950}); await settle(page);
for (const target of [1200,1450,700]) { const x=await sep(); await page.mouse.move(x,500); await page.mouse.down(); await page.mouse.move(target,500,{steps:6}); await page.mouse.up(); await settle(page); log("divider to",target,"->",await sep(), JSON.stringify(await textSize(page,"Second paragraph mentions").catch(e=>String(e).slice(0,60)))); await shot(page,"13-divider-"+target); }
