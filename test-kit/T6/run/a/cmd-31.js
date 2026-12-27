const D=async(tag)=>log(tag+":", (await dock(page)).replace(/.*?up to 4 MiB per review\. ⏎ /,"").slice(0,700));
const save=async(t)=>{ await page.getByLabel("Review text").fill(t); await page.getByRole("button",{name:"Save to review"}).click(); await sleep(500); };
await page.getByRole("button",{name:"Cancel",exact:true}).click().catch(()=>{}); await saved(page);
// M2 second time
await typeAt(page,"Third paragraph"," x."); await selectPhrase(page,"lanterns"); await page.getByRole("button",{name:"Add comment"}).click(); await sleep(1500); await save("second try"); await D("M2 again"); await page.getByRole("button",{name:"Cancel",exact:true}).click(); await saved(page);
// M3: edit only before, then before+after
const loc=async(t)=>{ await page.getByRole("button",{name:"Locate"}).first().click(); await sleep(400); log(t,"| selection:",await page.evaluate(()=>String(getSelection())),"|",(await dock(page)).match(/(detach\w*|changed|conflict|not found|could not|cannot|reattach\w* )[^⏎]*/gi)); };
await loc("locate with only later text edited");
await typeAt(page,"First paragraph"," Before."); await saved(page); await loc("locate after edits on both sides"); await D("M3"); await pshot(page,"33-comment-detached");
