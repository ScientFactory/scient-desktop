const x=async(id,label,n=true)=>{ const s=await sel(page); log(`${label}: sel=${JSON.stringify(s.text)} ${s.nodes.length?"NODE "+s.nodes.length:""}`); };
await reset(page,state,"text");
let r=await rect(page,"charlie"); await page.mouse.dblclick(r.x,r.y); await wait(page,150); await x("","dblclick charlie");
// double-click then drag right over 'echo', and left
const dd=async(a,b)=>{ const p=await rect(page,a), q=await rect(page,b); await page.mouse.move(p.x,p.y); await page.mouse.down({clickCount:1}); await page.mouse.up({clickCount:1}); await page.mouse.down({clickCount:2}); await page.mouse.move(q.x,q.y,{steps:12}); await wait(page,100); await page.mouse.up({clickCount:2}); await wait(page,200); };
await dd("charlie","echo"); await x("","dbl+drag charlie->echo"); await shot(page,"m-dbldrag"); await wait(page,600);
await dd("echo","bravo"); await x("","dbl+drag echo->bravo (left)"); await wait(page,600);
await dd("target","plain"); await x("","dbl+drag target->plain, p3"); await wait(page,600);
r=await rect(page,"target"); await page.mouse.click(r.x,r.y,{clickCount:3}); await wait(page,200); await x("","triple p3");
r=await rect(page,"kilo"); await page.mouse.click(r.x,r.y,{clickCount:3}); await wait(page,200); await x("","triple hotel");
r=await rect(page,"bold words"); await page.mouse.click(r.x,r.y,{clickCount:3}); await wait(page,200); await x("","triple p2 (bold, formula, refs)"); await type(page,"Z"); await saved(page,"text"); log("type over triple:",change("text","m-triple"));
await reset(page,state,"text");
await caret(page,"bravo",0); await wait(page,500); r=await rect(page,"echo",3,4); await page.keyboard.down("Shift"); await page.mouse.click(r.r-0.2,r.y); await page.keyboard.up("Shift"); await wait(page,200); await x("","shift+click bravo..echo");
await caret(page,"has ",0); await wait(page,500); r=await rect(page," inline",3,4); await page.keyboard.down("Shift"); await page.mouse.click(r.l,r.y); await page.keyboard.up("Shift"); await wait(page,200); await x("","shift+click across formula"); await keys(page,"Backspace"); await saved(page,"text"); log("backspace:",change("text","m-shiftclick"));
