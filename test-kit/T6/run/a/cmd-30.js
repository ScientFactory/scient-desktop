const save=async(t)=>{ await page.getByLabel("Review text").fill(t); await page.getByRole("button",{name:"Save to review"}).click(); await sleep(600); };
const D=async(tag)=>log(tag+":", (await dock(page)).replace(/.*?up to 4 MiB per review\. ⏎ /,""), "| alerts:", await alerts(page));
await save("Is slowly right?"); await D("1 saved, nothing pending"); await pshot(page,"31-comment-saved");
log("storage", JSON.stringify(await page.evaluate(()=>Object.keys(localStorage).filter(k=>/review/i.test(k)).map(k=>[k.replace(/[0-9a-f]{8}-[0-9a-f-]{20,}/g,"<id>"),localStorage[k].length]))), "tex unchanged:", disk(FX+"edge/review.tex")===disk(PR+"review.tex"));
// M2: type, then comment while the autosave lands
await typeAt(page,"Third paragraph"," M2."); await selectPhrase(page,"harbour"); await page.getByRole("button",{name:"Add comment"}).click(); log("status at start", await fileStatus(page)); await sleep(2000); await save("My long comment about the harbour"); await D("2 saved after autosave"); await pshot(page,"32-comment-refused");
await page.getByRole("button",{name:"Cancel",exact:true}).click(); await sleep(300); await D("3 after cancel"); await page.getByRole("button",{name:"Add comment"}).click(); await sleep(300); log("text after cancel+add:", JSON.stringify(await page.getByLabel("Review text").inputValue().catch(()=>"no form"))); await D("4");
