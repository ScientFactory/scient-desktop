const b=await page.evaluate(()=>[...document.querySelectorAll("button")].map(e=>e.getAttribute("aria-label")||e.innerText).filter(t=>/build|error|warn/i.test(t))); log(b);
