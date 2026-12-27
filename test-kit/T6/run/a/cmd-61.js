// broken paper in each mode
await setMode(page,"Visual"); await open2(page,"T6-edge","broken.tex"); await settle(page); await pshot(page,"60-broken-visual"); log("visual",await alerts(page));
await setMode(page,"PDF"); await sleep(3500); await pshot(page,"60-broken-pdf"); log("pdf",await alerts(page), (await page.evaluate(()=>document.body.innerText.match(/This document did not build[\s\S]{0,300}/)?.[0]||"")));
await setMode(page,"Split"); await sleep(600); await pshot(page,"60-broken-split"); await setMode(page,"Source"); await sleep(400); await pshot(page,"60-broken-source"); 
