// paragraph styles, alignment, lists, on separate rows, source written
await esc(page,2); reset("edge/fmt.tex","fmt.tex"); await sleep(700); await saved(page);
const P=async(i,m,g,it)=>{ await clickAt(page,"beta"+i,2); await sub(page,m,g,it); await esc(page,2); };
await P(0,"Text","Paragraph style",/^Section/); await P(2,"Text","Paragraph style",/^Quote/); await P(3,"Text","Paragraph style",/^Long quotation/); await P(4,"Text","Alignment",/^Right/); await P(6,"Text","Direction",/^Right to left/).catch(e=>log("dir",String(e).slice(0,80)));
await saved(page); log("alerts",await alerts(page)); log(disk(FX+"edge/fmt.tex").split("\n").slice(0,34).join("\n")); await pshot(page,"82-styles");
