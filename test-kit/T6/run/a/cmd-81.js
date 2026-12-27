await page.getByRole("menuitem",{name:"Hide sidebar"}).click().catch(()=>{}); await sleep(400);
const L=page.locator(".scient-latex-visual-document").getByText("Run-in heading").last(); await L.evaluate(e=>e.scrollIntoView({block:"center"})); await sleep(300); const r=await L.boundingBox(); await page.screenshot({path:SH+"93-runin.png",clip:{x:Math.max(960,r.x-20),y:r.y-30,width:330,height:90}});
const pf=page.getByLabel("Page number"); await pf.click(); await pf.fill("2"); await page.keyboard.press("Enter"); await sleep(700); log("page 2 →",await pf.inputValue()); await pf.fill("99"); await page.keyboard.press("Enter"); await sleep(500); log("99 →",await pf.inputValue()); await pshot(page,"93-page");
// go to reference
await page.locator("[aria-label='Go to Table 1']").first().click().catch(e=>log("no ref")); await sleep(600); log("after ref click", await focus(page), "alerts", await alerts(page)); await pshot(page,"93-ref");
// keyboard tab order from Visual mode button
await page.getByRole("button",{name:"Source",exact:true}).focus(); const o=[]; for(let i=0;i<16;i++){ o.push(await page.evaluate(()=>{const a=document.activeElement; return (a.getAttribute("aria-label")||a.innerText||a.tagName).slice(0,26)})); await page.keyboard.press("Tab"); } log("tab order:",o.join(" → "));
await page.getByRole("button",{name:"PDF",exact:true}).focus(); await page.keyboard.press("Shift+Tab"); await page.screenshot({path:SH+"93-focusring.png",clip:{x:1100,y:85,width:280,height:45}});
