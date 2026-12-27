import * as L from "./lib.mjs";
const f=process.argv[2],F=`${L.FX}/main/${f}`,mode=process.argv[3];
await L.session(85,async page=>{
await L.open(page,"T2-main",f,{settleMs:4500});await L.max(page);
if(mode==="edit"){
 await L.step(page,F,"Enter at end of Labelhead (2nd)",async()=>{const s=await L.caretAny(page,"Labelhead",-1);await page.keyboard.press("Enter");await L.wait(page,300);return s;},{save:2000,snap:"05-labelhead"});
 await L.step(page,F,"End key + Enter after click mid heading",async()=>{await L.caretAny(page,"Labelhead",3);await page.keyboard.press("End");await page.keyboard.press("Enter");await page.keyboard.type("Q");return L.sel(page);},{save:2000});
 await L.step(page,F,"Double Enter in caption",async()=>{const s=await L.field(page,"Captionword",4);await page.keyboard.press("Enter");await page.keyboard.press("Enter");await page.keyboard.type("Z");await page.keyboard.press("Tab");return s;},{save:3000,snap:"05-caption"});
 await L.step(page,F,"Double Enter in title",async()=>{const s=await L.field(page,"Titleword",4);await page.keyboard.press("Enter");await page.keyboard.press("Enter");return s;},{save:2000});
}
const t0=Date.now();await L.btn(page,"PDF").click();await L.wait(page,1500);
const rb=L.btn(page,"Rebuild PDF");if(await rb.isVisible().catch(()=>false))await rb.click().catch(()=>{});
let txt="";for(let i=0;i<14;i++){await L.wait(page,1500);txt=await page.evaluate(()=>document.body.innerText);if(/error|failed|Problems|built/i.test(txt.replace(/console/gi,""))||i>9)break;}
console.log("build wait ms",Date.now()-t0);await L.wait(page,1500);await L.shot(page,"05-pdf-"+f);
console.log(await L.toasts(page));console.log(txt.split("\n").filter(x=>/error|line|fail|paragraph|undefined|build/i.test(x)).slice(0,15).join("\n"));
});
