await pshot(page,"51-um-pdf"); log(await alerts(page), await page.evaluate(()=>document.querySelectorAll(".textLayer").length+" canv "+document.querySelectorAll("canvas").length));
