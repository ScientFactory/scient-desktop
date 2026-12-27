log(fmt((await controls(page,960)).filter(c=>+c.box.split(",")[1]>85))); const es=page.locator("button").filter({visible:true}); 
const b=page.getByRole("button",{name:/build|error|problem|issue/i}); log((await b.evaluateAll(x=>x.map(e=>e.getAttribute("aria-label")||e.innerText))).join("|"));
await page.getByRole("button",{name:"More Document actions"}).click(); await sleep(400); log(await items(page)); await pshot(page,"52-more-pdf"); await esc(page,1);
