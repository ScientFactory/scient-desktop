import * as L from "./lib.mjs";
L.limit(60);
const {browser,page,errors}=await L.openApp();
try{for(let i=0;i<4;i++){await L.wait(page,3000);console.log(i,await page.evaluate(()=>[...document.querySelectorAll("button")].map(b=>b.getAttribute("aria-label")||b.textContent.trim()).filter(x=>/thread|project|more/i.test(x)).slice(0,60).join(" | ")));}
await L.shot(page,"00a");console.log(L.errs(errors));}finally{await browser.close();}
