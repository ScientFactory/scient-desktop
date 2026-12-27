const dd=async(a,b,steps=12)=>{ await wait(page,700); const p=await rect(page,a), q=await rect(page,b); await page.mouse.move(p.x,p.y); await page.mouse.down({clickCount:1}); await page.mouse.up({clickCount:1}); await page.mouse.down({clickCount:2}); await page.mouse.move(q.x,q.y,{steps}); await wait(page,100); const mid=(await sel(page)).text; await page.mouse.up({clickCount:2}); await wait(page,250); log(`dbl+drag ${a}->${b}: while held ${JSON.stringify(mid)} after ${JSON.stringify((await sel(page)).text)}`); };
const tri=async(a)=>{ await wait(page,700); const r=await rect(page,a); await page.mouse.click(r.x,r.y,{clickCount:3}); await wait(page,250); log(`triple ${a}: ${JSON.stringify((await sel(page)).text)}`); };
await reset(page,state,"text");
await dd("echo","bravo"); await dd("bravo","golf"); await dd("golf","delta"); await dd("target","plain"); await dd("juliet","lima"); await dd("lima","india"); await dd("Paragraph three","text."); 
await tri("three is plain"); await tri("three is plain"); await tri("Second item"); await tri("Second heading"); await tri("Romeo");
await reset(page,state,"hebrew"); await shot(page,"hebrew"); log(await visual(page).innerText());
