import * as L from "./lib.mjs";
await L.session(75,async page=>{
await L.open(page,"T2-main","structure.tex",{settleMs:6000});
await L.max(page);await L.wait(page,1500);
await L.shot(page,"01-max");console.log(await L.buttons(page));
await L.btn(page,"Show formatting tools").click();await L.wait(page,1000);
await L.shot(page,"01-tools");console.log("TOOLS",await L.buttons(page));
await L.btn(page,"More Document actions").click();await L.wait(page,800);
await L.shot(page,"01-more");console.log("MORE",await page.evaluate(()=>[...document.querySelectorAll("[role=menu] *")].filter(e=>/menuitem/.test(e.getAttribute("role")||"")).map(e=>e.innerText.replace(/\n/g," / ")+(e.getAttribute("aria-disabled")==="true"?" [dis]":"")).join(" | ")));
await page.keyboard.press("Escape");
});
