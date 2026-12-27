const ta=page.locator('textarea[aria-label="Table caption"]').first();
const go=async(id,label,ks)=>{ await reset(page,state,"text"); await rect(page,"Romeo"); await wait(page,150); const b=await ta.boundingBox(); await page.mouse.click(b.x+60,b.y+b.height/2); await wait(page,300); const q=()=>page.evaluate(()=>{const a=document.activeElement;return a.tagName+" "+(a.selectionStart??"")+"/"+(a.value?.length??"")}); const s0=await q(); await keys(page,...ks); await wait(page,200); const s1=await q(); const m=brief(await sel(page)).slice(0,110); await type(page,"x"); await saved(page,"text"); log(`${label}: ${s0} -> ${s1} | ${m}${change("text",id)} | ${await note(page)}`); };
await go("h-cap-down","caption Meta+Down",["Meta+ArrowDown"]);
await go("h-cap-up","caption Meta+Up",["Meta+ArrowUp"]);
await go("h-cap-cend","caption Ctrl+End",["Control+End"]);
await go("h-cap-end","caption End",["End"]);
await go("h-cap-down1","caption ArrowDown x2",["ArrowDown","ArrowDown"]);
await go("h-cap-enter","caption End Enter",["End","Enter"]);
await go("h-cap-tab","caption Tab",["Tab"]);
