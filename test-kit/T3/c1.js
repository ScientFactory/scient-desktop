// undo after the replaced equation
await reset(page,state,"structure"); await clickEq(page,2); await keys(page,"Escape"); await type(page,"The"); await saved(page,"structure"); log("typed The:",change("structure","u-the"));
await keys(page,"Meta+z"); await saved(page,"structure"); log("undo 1:",change("structure","u-undo"), brief(await sel(page)));
await keys(page,"Meta+z"); await saved(page,"structure"); log("undo 2:",change("structure","u-undo2"));
// click eq, edit it, Escape, type (an author's full path)
await reset(page,state,"structure"); await clickEq(page,2); await keys(page,"End"); await type(page,"+z"); await keys(page,"Escape"); await type(page,"Then text"); await saved(page,"structure"); log("edit+Esc+type:",change("structure","u-edit"));
await keys(page,"Meta+z"); await saved(page,"structure"); log("undo:",change("structure","u-edit-undo"));
// click away then type
await reset(page,state,"structure"); await clickEq(page,2); await caret(page,"Paragraph after the table",9); await type(page,"Q"); await saved(page,"structure"); log("click away:",change("structure","u-away"));
// cells
log(await reset(page,state,"text")); await dragCells(page,"Ann","1.0"); await shot(page,"t-range"); log(brief(await sel(page))); await keys(page,"Meta+c"); log("clip",await clip(page));
