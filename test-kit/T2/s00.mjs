import * as L from "./lib.mjs";
L.limit(90);
if(process.argv[2]==="add"){console.log(L.addProject(L.FX+"/main","T2-main"));console.log(L.addProject(L.FX+"/arxiv","T2-arxiv"));}
const {browser,page,errors}=await L.openApp();
try{
await L.open(page,"T2-main","structure.tex",{settleMs:9000}).catch(async e=>{await L.shot(page,"00-fail");throw e});
await L.shot(page,"00-open");
console.log(await L.buttons(page));
console.log(await L.fileStatus(page));
await page.getByRole("button",{name:"Show Document sidebar"}).click();await L.wait(page,1500);
await page.getByRole("button",{name:"Show formatting tools"}).click().catch(e=>console.log(String(e).slice(0,100)));await L.wait(page,1500);
await L.shot(page,"00-tools");
console.log(await L.buttons(page));
await page.getByRole("button",{name:"Maximize panel"}).click();await L.wait(page,2500);
await L.shot(page,"00-max");
await page.getByRole("button",{name:"More Document actions"}).click();await L.wait(page,1000);
await L.shot(page,"00-more");console.log(await L.buttons(page));
console.log(L.errs(errors));
}finally{await browser.close();}
