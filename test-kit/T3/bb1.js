const step=async(id,label,f)=>{ await f(); await saved(page,"text"); log(`${label}: ${get("text").length} chars`, (id?change("text",id):"").slice(0,900), "|", await note(page), "|", brief(await sel(page)).slice(0,150)); };
await reset(page,state,"text"); await dragSel(page,"foxtrot golf.",3," inline",3); log("selected",JSON.stringify((await sel(page)).text));
await step("bb-cut","cut",()=>keys(page,"Meta+x")); await shot(page,"bb-cut");
await caret(page,"Romeo sierra",5); log("caret",brief(await sel(page)).slice(0,120)); await step("bb-paste","paste",()=>keys(page,"Meta+v")); await shot(page,"bb-paste");
await step(null,"undo 1",()=>keys(page,"Meta+z")); await step("bb-undo","undo 2",()=>keys(page,"Meta+z"));
