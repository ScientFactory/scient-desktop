const run=async(id,label,pre,text,off,key)=>{ await reset(page,state,"text"); await pre(); await wait(page,700); await caret(page,text,off); await wait(page,500); const a=await sel(page); await shot(page,id); if(key.length===1) await type(page,key); else await keys(page,key); await saved(page,"text"); log(`${label}\n   after click: ${brief(a)}${change("text",id)}\n   note ${await note(page)}`); };
const range=()=>dragCells(page,"Bob","2.0");
await run("r-type","cell range -> click Romeo+3 -> type x",range,"Romeo",3,"x");
await run("r-type0","cell range -> click Romeo+0 -> type x",range,"Romeo",0,"x");
await run("r-bs","cell range -> click Romeo+3 -> Backspace",range,"Romeo",3,"Backspace");
await run("r-up","cell range -> click charlie+3 -> type x",range,"charlie",3,"x");
await run("r-one","caret in cell -> click Romeo+3 -> type x",()=>clickCell(page,"Bob"),"Romeo",3,"x");
