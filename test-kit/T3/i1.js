const src="Paragraph two has";
await reset(page,state,"text"); await dragSel(page,src,0," here.",6); log("selected",JSON.stringify((await sel(page)).text)); await keys(page,"Meta+c"); log("clip",(await clip(page))["text/plain"]);
await caret(page,"target text.",12); await keys(page,"Meta+v"); await saved(page,"text"); log("round trip at end of p3:",change("text","i-round"));
// Visual -> Source
await reset(page,state,"text"); await dragSel(page,src,0," here.",6); await keys(page,"Meta+c"); await setMode(page,"Source"); await page.locator(".cm-line").filter({hasText:"Hotel india"}).first().click(); await keys(page,"Meta+ArrowRight","Meta+v"); await saved(page,"text"); await shot(page,"i-source"); log("Visual -> Source:",change("text","i-v2s"));
await setMode(page,"Visual"); await ready(page);
// Source -> Visual
await reset(page,state,"text"); await setMode(page,"Source"); await page.locator(".cm-line").filter({hasText:"Paragraph two"}).first().click(); await keys(page,"Meta+ArrowLeft","Meta+Shift+ArrowRight","Meta+c"); log("source clip",(await clip(page))["text/plain"]); await setMode(page,"Visual"); await ready(page); await caret(page,"kilo lima.",10); await keys(page,"Meta+v"); await saved(page,"text"); log("Source -> Visual:",change("text","i-s2v"));
// list copy
await reset(page,state,"text"); await dragSel(page,"First item",0,"Third item text",15); await keys(page,"Meta+c"); log("list clip",JSON.stringify((await clip(page))["text/plain"])); await caret(page,"target text.",12); await keys(page,"Meta+v"); await saved(page,"text"); log("list to paragraph end:",change("text","i-list"),await note(page));
