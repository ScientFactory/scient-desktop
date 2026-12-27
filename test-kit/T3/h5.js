const ta=page.locator('textarea[aria-label="Table caption"]').first();
const go=async(id,label,ks)=>{ await reset(page,state,"text"); await rect(page,"Romeo"); await wait(page,300); const b=await ta.boundingBox(); await page.mouse.click(b.x+60,b.y+b.height/2); await wait(page,300); const q=()=>page.evaluate(()=>{const a=document.activeElement;return a.tagName+" "+(a.selectionStart??"")+"/"+(a.value?.length??"")}); const s0=await q(); await keys(page,...ks); await wait(page,200); const s1=await q(); await type(page,"x"); const st=await saved(page,"text"); log(`${label}: ${s0} -> ${s1}${change("text",id)} | ${st} | ${await note(page)}`); };
await go("h-cap-up","caption Meta+Up",["Meta+ArrowUp"]);
await go("h-cap-cend","caption Ctrl+End",["Control+End"]);
await go("h-cap-end","caption End",["End"]);
await go("h-cap-right","caption Meta+Right",["Meta+ArrowRight"]);
