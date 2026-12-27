const ph="important role in data science"; await docItem(page,"Local suggestions");
log("sel:", await selectPhrase(page,ph)); await page.getByRole("button",{name:"Use selection"}).click(); await sleep(500); log("after use:", await dock(page)); await pshot(page,"09-sugg-selected");
const sel=page.getByLabel("Suggestion action"); const opts=await sel.locator("option").evaluateAll(o=>o.map(x=>[x.value,x.textContent]));
for (const [v,t] of opts) { await sel.selectOption(v); await sleep(120); const g=page.getByRole("button",{name:"Generate locally"}); const dis=await g.isDisabled(); if(!dis){ await g.click(); await sleep(350);} log(`-- ${t} ${dis?"(disabled)":""}:`, (await dock(page)).slice(150,900)); }
await pshot(page,"09-sugg-last");
