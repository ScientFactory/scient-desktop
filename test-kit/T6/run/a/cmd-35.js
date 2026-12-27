const D=async(tag)=>log(tag+":", (await dock(page)).replace(/.*?up to 4 MiB per review\. ⏎ /,"").slice(0,900));
const n=await page.getByRole("button",{name:/^Accept/}).count(); log("accept buttons",n, (await page.getByRole("button",{name:/^Accept/}).allInnerTexts()).join("|"));
for (let i=n-1;i>=0;i--) { await page.getByRole("button",{name:/^Accept/}).nth(i).click().catch(e=>log("click fail",String(e).slice(0,80))); await sleep(900); log("accept",i,"|",await alerts(page)); }
await saved(page); log(JSON.stringify(lineDiff(state.list,disk(FX+"edge/list.tex")))); await D("after accepts"); await pshot(page,"35-accepted");
await vis(page,"Apples").click(); await page.keyboard.press("Meta+z"); await sleep(1200); await saved(page); log("after undo", JSON.stringify(lineDiff(state.list,disk(FX+"edge/list.tex")))); await D("after undo"); await pshot(page,"35-undone");
